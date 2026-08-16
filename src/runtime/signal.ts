/**
 * Fine-grained reactive core.
 *
 * Push-pull graph: writes push staleness downstream, reads pull recomputation.
 * Computeds are lazy and glitch-free (CHECK state resolves to DIRTY only if a
 * transitive source actually produced a new value). Effects are queued and
 * flushed once per batch.
 */

export type Accessor<T> = () => T;
export interface Signal<T> {
  (): T;
  set(next: T | ((prev: T) => T)): void;
  peek(): T;
}

const CLEAN = 0;
const CHECK = 1;
const DIRTY = 2;
const DISPOSED = 3;

const SOURCE = 0;
const EFFECT = 1;
const COMPUTED = 2;
const OWNER = 3;

const STRUCTURAL = 0;
const INSERTION = 1;
const LAYOUT = 2;
const PASSIVE = 3;
type EffectPhase = typeof STRUCTURAL | typeof INSERTION | typeof LAYOUT | typeof PASSIVE;

const NO_OWNER_SLOT = -2;
const INLINE_OWNER_SLOT = -1;
const INLINE_OBSERVER_SLOT = -1;
// Breadth is legitimate (large tables can wake >100k independent sinks). Only
// bound successive waves appended by effects during the same flush.
const MAX_FLUSH_WAVES = 1_000;

type Comparator<T> = (a: T, b: T) => boolean;
type TransitionThenableTracker = (thenable: PromiseLike<unknown>) => void;
const ALWAYS_UNEQUAL = () => false;

interface SourceNode<T = unknown> {
  kind: typeof SOURCE;
  value: T;
  observer: ComputationNode | null;
  observers: ComputationNode[] | null;
  equals?: Comparator<any>;
}

/** Compiler/runtime ABI: a source record with no callable-method wrapper. */
export type Source<T> = SourceNode<T>;
export type Input<T> = Accessor<T> | Source<T>;

/** Pairs of [source, reciprocal observer slot], kept packed. */
type DependencyArray = Array<ReactiveSource | number>;

interface ComputationBase {
  fn: (() => unknown) | null;
  state: number;
  source: ReactiveSource | null;
  sourceSlot: number;
  sources: DependencyArray | null;
  owner: OwnerNode | null;
  ownerSlot: number;
  depth: number;
  owned: OwnedState | null;
  transition: boolean;
  transitionTrackers: Set<TransitionThenableTracker> | null;
}

interface EffectNode extends ComputationBase {
  kind: typeof EFFECT;
  phase: EffectPhase;
}

interface ComputedNode<T = unknown> extends ComputationBase {
  kind: typeof COMPUTED;
  value: T;
  observer: ComputationNode | null;
  observers: ComputationNode[] | null;
  equals?: Comparator<any>;
}

interface ScopeNode {
  kind: typeof OWNER;
  state: number;
  owner: OwnerNode | null;
  ownerSlot: number;
  depth: number;
  owned: OwnedState | null;
}

type ReactiveSource<T = unknown> = SourceNode<T> | ComputedNode<T>;
type ComputationNode = EffectNode | ComputedNode;
type OwnerNode = ScopeNode | ComputationNode;
type Cleanup = () => void;

/**
 * Owner-only payload. Most sources and DOM sink effects never allocate one.
 * The first child and cleanup stay inline; arrays appear only on promotion.
 */
interface OwnedState {
  child: OwnerNode | null;
  children: Array<OwnerNode | null> | null;
  childHoles: number;
  cleanup: Cleanup | Cleanup[] | null;
  contexts: Map<symbol, unknown> | null;
  catcher: ((value: unknown) => boolean) | null;
}

let listener: ComputationNode | null = null;
let owner: OwnerNode | null = null;
let batchDepth = 0;
let stagedWrites: Map<SourceNode<any>, unknown> | null = null;
let transitionCommitDepth = 0;
let transitionThenableTracker: TransitionThenableTracker | null = null;
const pendingEffects: EffectNode[] = [];
const pendingInsertionEffects: EffectNode[] = [];
const pendingLayoutEffects: EffectNode[] = [];
const pendingPassiveEffects: EffectNode[] = [];
const pendingPassiveDisposals: EffectNode[] = [];
const pendingCommitRefs: Array<{ owner: OwnerNode | null; attach: () => void }> = [];
const pendingAfterFlush: Array<() => void> = [];

/** Execution counts and deterministic live-graph census used by tests/benchmarks. */
export const stats = {
  computations: 0,
  effects: 0,
  writes: 0,
  ownedLinks: 0,
  edges: 0,
  edgeArrays: 0,
  ownerArrays: 0,
  cleanups: 0,
  cleanupArrays: 0,
  liveOwners: 0,
  liveComputations: 0,
};

function optionComparator<T>(
  options?: { equals?: false | Comparator<T> },
): Comparator<T> | undefined {
  if (!options || options.equals === undefined) return undefined;
  return options.equals === false ? (ALWAYS_UNEQUAL as Comparator<T>) : options.equals;
}

function makeSource<T>(
  value: T,
  options?: { equals?: false | Comparator<T> },
): SourceNode<T> {
  const node: SourceNode<T> = {
    kind: SOURCE,
    value,
    observer: null,
    observers: null,
  };
  const equals = optionComparator(options);
  if (equals) node.equals = equals;
  return node;
}

function makeEffect(fn: () => unknown, phase: EffectPhase = STRUCTURAL): EffectNode {
  stats.liveOwners++;
  stats.liveComputations++;
  return {
    kind: EFFECT,
    phase,
    fn,
    state: DIRTY,
    source: null,
    sourceSlot: INLINE_OBSERVER_SLOT,
    sources: null,
    owner,
    ownerSlot: NO_OWNER_SLOT,
    depth: owner ? owner.depth + 1 : 0,
    owned: null,
    transition: transitionCommitDepth > 0,
    transitionTrackers: transitionThenableTracker ? new Set([transitionThenableTracker]) : null,
  };
}

function makeComputed<T>(
  fn: () => T,
  options?: { equals?: false | Comparator<T> },
): ComputedNode<T> {
  stats.liveOwners++;
  stats.liveComputations++;
  const node: ComputedNode<T> = {
    kind: COMPUTED,
    value: undefined as T,
    fn,
    state: DIRTY,
    source: null,
    sourceSlot: INLINE_OBSERVER_SLOT,
    sources: null,
    observer: null,
    observers: null,
    owner,
    ownerSlot: NO_OWNER_SLOT,
    depth: owner ? owner.depth + 1 : 0,
    owned: null,
    transition: false,
    transitionTrackers: null,
  };
  const equals = optionComparator(options);
  if (equals) node.equals = equals;
  return node;
}

function makeScope(): ScopeNode {
  stats.liveOwners++;
  return {
    kind: OWNER,
    state: CLEAN,
    owner,
    ownerSlot: NO_OWNER_SLOT,
    depth: owner ? owner.depth + 1 : 0,
    owned: null,
  };
}

function ensureOwned(node: OwnerNode): OwnedState {
  return (node.owned ||= {
    child: null,
    children: null,
    childHoles: 0,
    cleanup: null,
    contexts: null,
    catcher: null,
  });
}

function maybeReleaseOwned(node: OwnerNode): void {
  const state = node.owned;
  if (
    state &&
    !state.child &&
    !state.children &&
    !state.cleanup &&
    !state.contexts &&
    !state.catcher
  ) {
    node.owned = null;
  }
}

function adopt(node: OwnerNode): void {
  const parent = node.owner;
  if (!parent) return;
  const state = ensureOwned(parent);
  if (state.children) {
    node.ownerSlot = state.children.length;
    state.children.push(node);
  } else if (state.child) {
    const first = state.child;
    state.child = null;
    state.children = [first, node];
    first.ownerSlot = 0;
    node.ownerSlot = 1;
    stats.ownerArrays++;
  } else {
    state.child = node;
    node.ownerSlot = INLINE_OWNER_SLOT;
  }
  stats.ownedLinks++;
}

/** Removes one ownership edge while preserving eventual sibling cleanup order. */
function unlinkOwner(node: OwnerNode): void {
  const parent = node.owner;
  if (!parent) return;
  node.owner = null;
  const slot = node.ownerSlot;
  node.ownerSlot = NO_OWNER_SLOT;
  const state = parent.owned;
  if (!state) return;

  if (slot === INLINE_OWNER_SLOT) {
    if (state.child !== node) return;
    state.child = null;
    stats.ownedLinks--;
    maybeReleaseOwned(parent);
    return;
  }

  const children = state.children;
  if (slot < 0 || !children || children[slot] !== node) return;
  children[slot] = null;
  state.childHoles++;
  stats.ownedLinks--;

  const live = children.length - state.childHoles;
  if (live === 0) {
    state.children = null;
    state.childHoles = 0;
    stats.ownerArrays--;
    maybeReleaseOwned(parent);
    return;
  }
  if (live === 1) {
    const remaining = children.find((child): child is OwnerNode => child !== null)!;
    state.child = remaining;
    state.children = null;
    state.childHoles = 0;
    remaining.ownerSlot = INLINE_OWNER_SLOT;
    stats.ownerArrays--;
    return;
  }
  if (state.childHoles * 2 >= children.length) {
    const compact: OwnerNode[] = [];
    for (const child of children) {
      if (!child) continue;
      child.ownerSlot = compact.length;
      compact.push(child);
    }
    state.children = compact;
    state.childHoles = 0;
  }
}

function addCleanup(node: OwnerNode, cleanup: Cleanup): void {
  const state = ensureOwned(node);
  const current = state.cleanup;
  if (!current) {
    state.cleanup = cleanup;
  } else if (typeof current === "function") {
    state.cleanup = [current, cleanup];
    stats.cleanupArrays++;
  } else {
    current.push(cleanup);
  }
  stats.cleanups++;
}

/* ------------------------------------------------------------------ */
/* Primitives                                                          */
/* ------------------------------------------------------------------ */

export function signal<T>(
  initial: T,
  options?: { equals?: false | Comparator<T> },
): Signal<T> {
  const node = source(initial, options);
  const read = (() => readNode(node)) as Signal<T>;
  read.set = (next) => writeSource(node, next);
  read.peek = () => node.value;
  return read;
}

/** Creates the compact source record used by generated code and runtime internals. */
export function source<T>(
  initial: T,
  options?: { equals?: false | Comparator<T> },
): Source<T> {
  return makeSource(initial, options);
}

/** Tracks and reads a compact source. */
export function readSource<T>(node: Source<T>): T {
  return readNode(node);
}

/** Reads either a public accessor or a compact source at a component seam. */
export function readInput<T>(input: Input<T>): T {
  return typeof input === "function" ? input() : readNode(input);
}

/** React useState-compatible write, including functional updates. */
export function writeSource<T>(node: Source<T>, next: T | ((previous: T) => T)): void {
  const previous = stagedWrites?.has(node) ? (stagedWrites.get(node) as T) : node.value;
  const value = typeof next === "function" ? (next as (previous: T) => T)(previous) : next;
  writeNode(node, value);
}

/** Raw write for function-valued internal items where updater syntax is not intended. */
export function writeSourceValue<T>(node: Source<T>, value: T): void {
  writeNode(node, value);
}

/**
 * Runs a Transition Action immediately while staging its synchronous source
 * writes for a later commit. Reads keep the current render snapshot; functional
 * setters still compose against earlier writes in the same Action.
 */
export function stageWrites<T>(
  fn: () => T,
): { result: T; commit: (trackThenable?: TransitionThenableTracker) => boolean } {
  if (stagedWrites) return { result: fn(), commit: () => true };
  const writes = new Map<SourceNode<any>, unknown>();
  stagedWrites = writes;
  let result: T;
  try {
    result = fn();
  } finally {
    stagedWrites = null;
  }
  let committed = false;
  return {
    result,
    commit: (trackThenable) => {
      if (committed) return !hasPendingWork();
      committed = true;
      const previousTracker = transitionThenableTracker;
      transitionCommitDepth++;
      transitionThenableTracker = trackThenable ?? previousTracker;
      try {
        batch(() => {
          for (const [node, value] of writes) writeNode(node, value);
        });
      } finally {
        transitionThenableTracker = previousTracker;
        transitionCommitDepth--;
      }
      return !hasPendingWork();
    },
  };
}

/** True while a staged Transition is committing and its reactive work flushes. */
export function isTransitionCommit(): boolean {
  return transitionCommitDepth > 0;
}

/** Registers render-time suspension with the Transition currently committing. */
export function trackTransitionThenable(thenable: PromiseLike<unknown>): boolean {
  if (!transitionThenableTracker) return false;
  transitionThenableTracker(thenable);
  return true;
}

/** Runs once the currently deferred renderer flush has committed its work. */
export function afterFlush(fn: () => void): void {
  pendingAfterFlush.push(fn);
}

export function computed<T>(
  fn: () => T,
  options?: { equals?: false | Comparator<T> },
): Accessor<T> {
  const node = makeComputed(fn, options);
  adopt(node);
  return () => readNode(node);
}

export function effect(fn: () => unknown): () => void {
  const node = startEffect(fn);
  return () => disposeNode(node, true);
}

function startEffect(fn: () => unknown): EffectNode {
  const node = makeEffect(fn, STRUCTURAL);
  adopt(node);
  updateIfNecessary(node);
  return node;
}

/** Owner-disposed effect for generated/internal call sites that ignore a disposer. */
export function effectOwned(fn: () => unknown): void {
  startEffect(fn);
}

function enqueueEffect(node: EffectNode): void {
  if (node.phase === STRUCTURAL) pendingEffects.push(node);
  else if (node.phase === INSERTION) pendingInsertionEffects.push(node);
  else if (node.phase === LAYOUT) pendingLayoutEffects.push(node);
  else pendingPassiveEffects.push(node);
}

function commitEffect(fn: () => unknown, phase: EffectPhase, tracked: boolean): void {
  const node = makeEffect(tracked ? fn : () => untrack(fn), phase);
  adopt(node);
  enqueueEffect(node);
}

/** React commit-phase Effects emitted by the compiler. */
export function insertionEffect(fn: () => unknown, tracked = true): void {
  commitEffect(fn, INSERTION, tracked);
}

export function layoutEffect(fn: () => unknown, tracked = true): void {
  commitEffect(fn, LAYOUT, tracked);
}

export function passiveEffect(fn: () => unknown, tracked = true): void {
  commitEffect(fn, PASSIVE, tracked);
}

/** Defers ref attachment until insertion Effects finish and before layout Effects. */
export function commitRef(attach: () => void): void {
  pendingCommitRefs.push({ owner, attach });
}

export function batch<T>(fn: () => T): T {
  if (batchDepth > 0) return fn();
  batchDepth++;
  try {
    return fn();
  } finally {
    batchDepth--;
    flush();
  }
}

export function untrack<T>(fn: () => T): T {
  const previous = listener;
  listener = null;
  try {
    return fn();
  } finally {
    listener = previous;
  }
}

export function onCleanup(fn: Cleanup): void {
  if (owner) addCleanup(owner, fn);
}

export function createRoot<T>(fn: (dispose: () => void) => T): T {
  const node = makeScope();
  adopt(node);
  const previousOwner = owner;
  const previousListener = listener;
  owner = node;
  listener = null;
  try {
    return fn(() => disposeNode(node, true));
  } finally {
    owner = previousOwner;
    listener = previousListener;
  }
}

export function getOwner(): unknown {
  return owner;
}

/**
 * Runs fn under a fresh owner node parented to the current owner. The node is
 * disposed with its parent and carries dynamic context/catcher state.
 */
export function scope<T>(fn: () => T): T {
  const node = makeScope();
  adopt(node);
  const previousOwner = owner;
  owner = node;
  try {
    return fn();
  } finally {
    owner = previousOwner;
  }
}

/** Sets a context entry on the current owner; visible to the subtree. */
export function setContext(key: symbol, value: unknown): void {
  if (!owner) return;
  (ensureOwned(owner).contexts ||= new Map()).set(key, value);
}

/** Reads the nearest context entry up the owner chain. */
export function getContext(key: symbol): unknown {
  for (let node = owner; node; node = node.owner) {
    const contexts = node.owned?.contexts;
    if (contexts?.has(key)) return contexts.get(key);
  }
  return undefined;
}

/** Registers a thrown-value boundary on the current owner. */
export function setCatcher(fn: (value: unknown) => boolean): void {
  if (owner) ensureOwned(owner).catcher = fn;
}

function routeCaught(node: OwnerNode, value: unknown): boolean {
  for (let current: OwnerNode | null = node; current; current = current.owner) {
    const catcher = current.owned?.catcher;
    if (catcher && catcher(value)) return true;
  }
  return false;
}

export function runWithOwner<T>(target: unknown, fn: () => T): T {
  const previousOwner = owner;
  const previousListener = listener;
  owner = target as OwnerNode | null;
  listener = null;
  try {
    return fn();
  } finally {
    owner = previousOwner;
    listener = previousListener;
  }
}

/* ------------------------------------------------------------------ */
/* Compact graph edges                                                 */
/* ------------------------------------------------------------------ */

function updateDependencySlot(
  observer: ComputationNode,
  source: ReactiveSource,
  slot: number,
): void {
  if (observer.source === source) {
    observer.sourceSlot = slot;
    return;
  }
  const dependencies = observer.sources;
  if (!dependencies) return;
  for (let index = 0; index < dependencies.length; index += 2) {
    if (dependencies[index] === source) {
      dependencies[index + 1] = slot;
      return;
    }
  }
}

function attachObserver(source: ReactiveSource, observer: ComputationNode): number {
  const observers = source.observers;
  if (observers) {
    const slot = observers.length;
    observers.push(observer);
    return slot;
  }
  if (!source.observer) {
    source.observer = observer;
    return INLINE_OBSERVER_SLOT;
  }

  const first = source.observer;
  source.observer = null;
  source.observers = [first, observer];
  stats.edgeArrays++;
  updateDependencySlot(first, source, 0);
  return 1;
}

function detachObserver(
  source: ReactiveSource,
  observer: ComputationNode,
  requestedSlot: number,
): boolean {
  if (requestedSlot === INLINE_OBSERVER_SLOT) {
    if (source.observer !== observer) return false;
    source.observer = null;
    stats.edges--;
    return true;
  }

  const observers = source.observers;
  if (!observers) return false;
  let slot = requestedSlot;
  if (observers[slot] !== observer) slot = observers.indexOf(observer);
  if (slot < 0) return false;

  const moved = observers.pop()!;
  if (slot < observers.length) {
    observers[slot] = moved;
    updateDependencySlot(moved, source, slot);
  }
  if (observers.length === 1) {
    const remaining = observers[0];
    source.observer = remaining;
    source.observers = null;
    updateDependencySlot(remaining, source, INLINE_OBSERVER_SLOT);
    stats.edgeArrays--;
  } else if (observers.length === 0) {
    source.observers = null;
    stats.edgeArrays--;
  }
  stats.edges--;
  return true;
}

function hasDependency(observer: ComputationNode, source: ReactiveSource): boolean {
  if (observer.source === source) return true;
  const dependencies = observer.sources;
  if (!dependencies) return false;
  for (let index = 0; index < dependencies.length; index += 2) {
    if (dependencies[index] === source) return true;
  }
  return false;
}

function trackSource(observer: ComputationNode, source: ReactiveSource): void {
  if (hasDependency(observer, source)) return;
  const slot = attachObserver(source, observer);
  const dependencies = observer.sources;
  if (dependencies) {
    dependencies.push(source, slot);
  } else if (!observer.source) {
    observer.source = source;
    observer.sourceSlot = slot;
  } else {
    observer.sources = [observer.source, observer.sourceSlot, source, slot];
    observer.source = null;
    observer.sourceSlot = INLINE_OBSERVER_SLOT;
    stats.edgeArrays++;
  }
  stats.edges++;
}

/**
 * Disconnects all current inputs. A promoted dependency array is retained
 * across a multi-source rerun and filled again, avoiding update-time churn.
 */
function clearSources(node: ComputationNode, final: boolean): void {
  const dependencies = node.sources;
  if (dependencies) {
    for (let index = 0; index < dependencies.length; index += 2) {
      detachObserver(
        dependencies[index] as ReactiveSource,
        node,
        dependencies[index + 1] as number,
      );
    }
    if (final) {
      node.sources = null;
      stats.edgeArrays--;
    } else {
      dependencies.length = 0;
    }
    return;
  }
  if (node.source) {
    detachObserver(node.source, node, node.sourceSlot);
    node.source = null;
    node.sourceSlot = INLINE_OBSERVER_SLOT;
  }
}

/** Demotes a rerun that settled at zero/one input and releases high-water storage. */
function normalizeSources(node: ComputationNode): void {
  const dependencies = node.sources;
  if (!dependencies) return;
  if (dependencies.length === 2) {
    node.source = dependencies[0] as ReactiveSource;
    node.sourceSlot = dependencies[1] as number;
    node.sources = null;
    stats.edgeArrays--;
  } else if (dependencies.length === 0) {
    node.sources = null;
    stats.edgeArrays--;
  }
}

/** Removes a finalized computed source from one observer without touching the source again. */
function removeDependencyOnly(observer: ComputationNode, source: ReactiveSource): boolean {
  if (observer.source === source) {
    observer.source = null;
    observer.sourceSlot = INLINE_OBSERVER_SLOT;
    return true;
  }
  const dependencies = observer.sources;
  if (!dependencies) return false;
  for (let index = 0; index < dependencies.length; index += 2) {
    if (dependencies[index] !== source) continue;
    const last = dependencies.length - 2;
    if (index !== last) {
      dependencies[index] = dependencies[last];
      dependencies[index + 1] = dependencies[last + 1];
    }
    dependencies.length = last;
    if (dependencies.length === 2) {
      observer.source = dependencies[0] as ReactiveSource;
      observer.sourceSlot = dependencies[1] as number;
      observer.sources = null;
      stats.edgeArrays--;
    } else if (dependencies.length === 0) {
      observer.sources = null;
      stats.edgeArrays--;
    }
    return true;
  }
  return false;
}

function clearObservers(source: ReactiveSource): void {
  const single = source.observer;
  const observers = source.observers;
  source.observer = null;
  source.observers = null;
  if (observers) stats.edgeArrays--;

  if (single) {
    if (removeDependencyOnly(single, source)) stats.edges--;
    return;
  }
  if (!observers) return;
  for (const observer of observers) {
    if (removeDependencyOnly(observer, source)) stats.edges--;
  }
}

function forEachSource(node: ComputationNode, visit: (source: ReactiveSource) => void): void {
  if (node.source) {
    visit(node.source);
    return;
  }
  const dependencies = node.sources;
  if (!dependencies) return;
  for (let index = 0; index < dependencies.length; index += 2) {
    visit(dependencies[index] as ReactiveSource);
  }
}

function forEachObserver(source: ReactiveSource, visit: (observer: ComputationNode) => void): void {
  if (source.observer) {
    visit(source.observer);
    return;
  }
  const observers = source.observers;
  if (!observers) return;
  for (let index = 0; index < observers.length; index++) visit(observers[index]);
}

/* ------------------------------------------------------------------ */
/* Graph mechanics                                                     */
/* ------------------------------------------------------------------ */

function isEqual<T>(node: ReactiveSource<T>, previous: T, next: T): boolean {
  return node.equals ? node.equals(previous, next) : Object.is(previous, next);
}

function readNode<T>(node: ReactiveSource<T>): T {
  if (node.kind === COMPUTED) {
    if (node.state === DISPOSED) return node.value;
    updateIfNecessary(node);
  }
  if (listener) trackSource(listener, node);
  return node.value;
}

function writeNode<T>(node: ReactiveSource<T>, value: T): void {
  if (stagedWrites && node.kind === SOURCE) {
    const previous = stagedWrites.has(node) ? (stagedWrites.get(node) as T) : node.value;
    if (!isEqual(node, previous, value)) stagedWrites.set(node, value);
    return;
  }
  if (isEqual(node, node.value, value)) return;
  stats.writes++;
  node.value = value;
  if (node.observer || node.observers) {
    batchDepth++;
    try {
      forEachObserver(node, (observer) => markStale(observer, DIRTY));
    } finally {
      batchDepth--;
    }
    flush();
  }
}

interface TransitionContext {
  active: boolean;
  trackers: Set<TransitionThenableTracker> | null;
}

function captureTransition(node: ComputationNode): TransitionContext {
  const context = { active: node.transition, trackers: node.transitionTrackers };
  node.transition = false;
  node.transitionTrackers = null;
  return context;
}

function runInTransition<T>(context: TransitionContext, fn: () => T): T {
  if (!context.active) return fn();
  const previousTracker = transitionThenableTracker;
  const trackers = context.trackers ? new Set(context.trackers) : new Set<TransitionThenableTracker>();
  if (previousTracker) trackers.add(previousTracker);
  const currentTracker =
    trackers.size === 0
      ? null
      : trackers.size === 1
        ? trackers.values().next().value!
        : (thenable: PromiseLike<unknown>) => {
            for (const tracker of trackers) tracker(thenable);
          };
  transitionCommitDepth++;
  transitionThenableTracker = currentTracker;
  try {
    return fn();
  } finally {
    transitionThenableTracker = previousTracker;
    transitionCommitDepth--;
  }
}

function mergeEffectTransition(node: EffectNode): void {
  const transition = transitionCommitDepth > 0;
  if (!transition) {
    node.transition = false;
    node.transitionTrackers = null;
    return;
  }
  if (node.state === CLEAN) {
    node.transition = true;
    node.transitionTrackers = null;
  } else if (!node.transition) {
    // Urgent work already dirtied this node; urgency wins the merged update.
    return;
  }
  if (transitionThenableTracker) {
    (node.transitionTrackers ||= new Set()).add(transitionThenableTracker);
  }
}

function propagateTransitionPriority(
  node: ComputedNode,
  visited = new Set<ComputationNode>(),
): void {
  if (visited.has(node)) return;
  visited.add(node);
  forEachObserver(node, (observer) => {
    if (visited.has(observer)) return;
    if (observer.kind === EFFECT) {
      visited.add(observer);
      mergeEffectTransition(observer);
    } else {
      propagateTransitionPriority(observer, visited);
    }
  });
}

function markStale(node: ComputationNode, state: number): void {
  if (node.state === DISPOSED) return;
  if (node.kind === EFFECT) mergeEffectTransition(node);
  if (node.state >= state) {
    if (node.kind === COMPUTED) propagateTransitionPriority(node);
    return;
  }
  const wasClean = node.state === CLEAN;
  node.state = state;
  if (node.kind === EFFECT) {
    if (wasClean) enqueueEffect(node);
    return;
  }
  if (wasClean && (node.observer || node.observers)) {
    forEachObserver(node, (observer) => markStale(observer, CHECK));
  } else if (!wasClean) {
    propagateTransitionPriority(node);
  }
}

function updateIfNecessary(node: ComputationNode): void {
  const transition = captureTransition(node);
  runInTransition(transition, () => {
    try {
      if (needsUpdate(node)) updateNode(node);
    } catch (thrown) {
      if (node.kind !== EFFECT || !routeCaught(node, thrown)) throw thrown;
    }
  });
}

function needsUpdate(node: ComputationNode): boolean {
  if (node.state === CLEAN || node.state === DISPOSED) return false;
  if (node.state === CHECK) {
    forEachSource(node, (source) => {
      if (node.state === DIRTY) return;
      if (source.kind === COMPUTED) updateIfNecessary(source);
    });
  }
  if (node.state === DIRTY) return true;
  node.state = CLEAN;
  return false;
}

function updateNode(node: ComputationNode, prepared = false): void {
  if (node.state === DISPOSED) return;
  if (!prepared) disposeNode(node, false);

  const previousListener = listener;
  const previousOwner = owner;
  listener = node;
  owner = node;
  node.state = CLEAN;

  try {
    if (node.kind === EFFECT) stats.effects++;
    else stats.computations++;
    const next = node.fn!();
    if (node.kind === EFFECT) {
      if (typeof next === "function") addCleanup(node, next as Cleanup);
    } else if (!isEqual(node, node.value, next)) {
      node.value = next;
      if (node.observer || node.observers) {
        forEachObserver(node, (observer) => markStale(observer, DIRTY));
      }
    }
  } catch (thrown) {
    // Effects are execution roots: values thrown by computeds propagate to the
    // reader, while effect failures are offered to the nearest boundary.
    if (node.kind !== EFFECT || !routeCaught(node, thrown)) throw thrown;
  } finally {
    normalizeSources(node);
    listener = previousListener;
    owner = previousOwner;
  }
}

function disposeOwned(node: OwnerNode, final: boolean): void {
  const state = node.owned;
  if (!state) return;

  const child = state.child;
  const children = state.children;
  state.child = null;
  state.children = null;
  state.childHoles = 0;
  if (children) stats.ownerArrays--;

  const disposeChild = (owned: OwnerNode) => {
    owned.owner = null;
    owned.ownerSlot = NO_OWNER_SLOT;
    stats.ownedLinks--;
    disposeNode(owned, true);
  };
  if (child) disposeChild(child);
  else if (children) {
    for (const owned of children) if (owned) disposeChild(owned);
  }

  const cleanup = state.cleanup;
  state.cleanup = null;
  if (cleanup) {
    if (typeof cleanup === "function") {
      stats.cleanups--;
      cleanup();
    } else {
      stats.cleanups -= cleanup.length;
      stats.cleanupArrays--;
      for (let index = cleanup.length - 1; index >= 0; index--) cleanup[index]();
    }
  }

  if (final) {
    state.contexts = null;
    state.catcher = null;
    node.owned = null;
  } else {
    maybeReleaseOwned(node);
  }
}

/** Tears down owned work and graph edges. Final disposal also unlinks observers. */
function disposeNode(node: OwnerNode, final: boolean): void {
  if (final && node.state === DISPOSED) return;
  if (final) unlinkOwner(node);
  const deferPassiveCleanup =
    final && node.kind === EFFECT && node.phase === PASSIVE && node.owned !== null;
  if (deferPassiveCleanup) pendingPassiveDisposals.push(node);
  else disposeOwned(node, final);

  if (node.kind === EFFECT || node.kind === COMPUTED) {
    clearSources(node, final);
    if (final && node.kind === COMPUTED) clearObservers(node);
    if (final) {
      node.state = DISPOSED;
      node.fn = null;
      stats.liveComputations--;
      stats.liveOwners--;
    }
    return;
  }

  if (final) {
    node.state = DISPOSED;
    stats.liveOwners--;
  }
}

/**
 * Runs before each effect flush. The React compatibility layer registers one
 * that lets React commit pending synchronous work before native consumers run.
 */
let beforeFlush: (() => void) | null = null;
let flushing = false;

export function setBeforeFlush(fn: (() => void) | null): void {
  beforeFlush = fn;
}

let holds = 0;

/** True while an external renderer holds effect flushing (mid-commit). */
export function isFlushHeld(): boolean {
  return holds > 0;
}

export function holdFlush(): () => void {
  holds++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds--;
    if (holds === 0) flush();
  };
}

function flush(): void {
  if (batchDepth > 0 || flushing || holds > 0 || !hasPendingWork()) return;
  flushing = true;
  let completed = false;
  try {
    if (beforeFlush) beforeFlush();
    batchDepth++;
    try {
      let commits = 0;
      while (hasPendingWork()) {
        if (++commits > MAX_FLUSH_WAVES) {
          throw new Error("react-fgr: effect flush did not converge (cyclic write?)");
        }
        drainStructuralEffects();
        drainCommitPhase(pendingInsertionEffects);
        drainCommitRefs();
        drainStructuralEffects();
        drainCommitPhase(pendingLayoutEffects);
        drainStructuralEffects();
        drainPassiveDisposals();
        drainCommitPhase(pendingPassiveEffects);
      }
      completed = true;
    } finally {
      batchDepth--;
    }
  } finally {
    flushing = false;
  }
  if (completed && pendingAfterFlush.length) {
    const callbacks = pendingAfterFlush.splice(0);
    batchDepth++;
    try {
      for (const callback of callbacks) callback();
    } finally {
      batchDepth--;
      flush();
    }
  }
}

function hasPendingWork(): boolean {
  return !!(
    pendingEffects.length ||
    pendingInsertionEffects.length ||
    pendingLayoutEffects.length ||
    pendingPassiveEffects.length ||
    pendingPassiveDisposals.length ||
    pendingCommitRefs.length
  );
}

function drainStructuralEffects(): void {
  let index = 0;
  let wave = 1;
  let waveEnd = pendingEffects.length;
  pendingEffects.sort((left, right) => left.depth - right.depth);
  try {
    while (index < pendingEffects.length) {
      if (index === waveEnd) {
        wave++;
        if (wave > MAX_FLUSH_WAVES) {
          throw new Error("react-fgr: effect flush did not converge (cyclic write?)");
        }
        waveEnd = pendingEffects.length;
        const ordered = pendingEffects.slice(index, waveEnd).sort((left, right) => left.depth - right.depth);
        for (let offset = 0; offset < ordered.length; offset++) pendingEffects[index + offset] = ordered[offset];
      }
      const node = pendingEffects[index++];
      if (node.state !== DISPOSED) updateIfNecessary(node);
    }
  } finally {
    pendingEffects.length = 0;
  }
}

function drainCommitPhase(queue: EffectNode[]): void {
  if (!queue.length) return;
  const current = queue.splice(0).sort((left, right) => right.depth - left.depth);
  const prepared: Array<{ node: EffectNode; transition: TransitionContext }> = [];
  for (const node of current) {
    const transition = captureTransition(node);
    runInTransition(transition, () => {
      let update = false;
      try {
        update = needsUpdate(node);
      } catch (thrown) {
        if (!routeCaught(node, thrown)) throw thrown;
      }
      if (!update) return;
      disposeNode(node, false);
      prepared.push({ node, transition });
    });
  }
  for (const { node, transition } of prepared) {
    if (node.state !== DISPOSED) runInTransition(transition, () => updateNode(node, true));
  }
}

function drainCommitRefs(): void {
  if (!pendingCommitRefs.length) return;
  const current = pendingCommitRefs.splice(0);
  for (const entry of current) {
    if (entry.owner?.state === DISPOSED) continue;
    runWithOwner(entry.owner, entry.attach);
  }
}

function drainPassiveDisposals(): void {
  while (pendingPassiveDisposals.length) {
    const current = pendingPassiveDisposals.splice(0);
    for (const node of current) disposeOwned(node, true);
  }
}

/** Flushes commit-phase Effects after a renderer has attached the produced DOM. */
export function commitEffects(): void {
  flush();
}
