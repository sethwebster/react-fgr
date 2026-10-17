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
const REF = 2;
const LAYOUT = 3;
const PASSIVE = 4;
const PHASE_MASK = 7;
/** Phase bit: a ref/layout Effect disconnected because a Suspense boundary hid its subtree. */
const HIDDEN = 8;
type EffectPhase = typeof STRUCTURAL | typeof INSERTION | typeof REF | typeof LAYOUT | typeof PASSIVE;
/** Scope state while a Suspense boundary hides the subtree it owns. */
const HIDDEN_SCOPE = 4;
/** Scope state for a scope created or living inside a hidden subtree. */
const HIDDEN_CHILD_SCOPE = 5;

const NO_OWNER_SLOT = -2;
const INLINE_OWNER_SLOT = -1;
const DETACHED_OBSERVER_SLOT = -2;
const INLINE_OBSERVER_SLOT = -1;
// Breadth is legitimate (large tables can wake >100k independent sinks). Only
// bound successive waves appended by effects during the same flush.
const MAX_FLUSH_WAVES = 1_000;

type Comparator<T> = (a: T, b: T) => boolean;
type TransitionThenableTracker = (thenable: PromiseLike<unknown>) => void;
const ALWAYS_UNEQUAL = () => false;
type StatName =
  | "computations" | "effects" | "writes" | "ownedLinks" | "edges"
  | "edgeArrays" | "ownerArrays" | "cleanups" | "cleanupArrays"
  | "liveOwners" | "liveComputations";

interface PreparedGraph {
  committed: boolean;
  nodes: ComputationNode[];
  owners: OwnerNode[];
  roots: OwnerNode[];
  sources: SourceNode[];
  stats: Record<StatName, number>;
}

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
  preparation: PreparedGraph | null;
}

interface EffectNode extends ComputationBase {
  kind: typeof EFFECT;
  /** Commit phase in the low bits, plus the HIDDEN flag. */
  phase: number;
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
  preparation: PreparedGraph | null;
}

type ReactiveSource<T = unknown> = SourceNode<T> | ComputedNode<T>;
type ComputationNode = EffectNode | ComputedNode;
type OwnerNode = ScopeNode | ComputationNode;
type Cleanup = () => void;

/** One React render snapshot: fixed reads and staged source replacements. */
interface EventFrame {
  reads: Map<ReactiveSource, unknown>;
  writes: Map<SourceNode<any>, unknown>;
}

/** One urgent transaction shared by synchronous compiled DOM dispatchers. */
interface UrgentEventBatch {
  frame: EventFrame;
  dispatchers: number;
  writeVersion: number;
  scheduled: boolean;
  accepting: boolean;
  committed: boolean;
}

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
  catcher: ((value: unknown, node: unknown) => boolean) | null;
}

let listener: ComputationNode | null = null;
let owner: OwnerNode | null = null;
let activePreparation: PreparedGraph | null = null;
let batchDepth = 0;
let stagedWrites: Map<SourceNode<any>, unknown> | null = null;
let stagedBases: Map<SourceNode<any>, unknown> | null = null;
/**
 * The event frame currently executing. Reads inside a frame resolve once and
 * stay fixed; writes stage until the frame ends, so a handler and every local
 * function it calls share one React render snapshot.
 */
let frame: EventFrame | null = null;
/**
 * A DOM event remains accepting until its first-write checkpoint enters.
 * Synchronous calls and a callback queued before that first write can append to
 * the same replacement queues; callbacks queued after it run after the commit.
 */
let urgentEventBatch: UrgentEventBatch | null = null;
let transitionCommitDepth = 0;
let transitionThenableTracker: TransitionThenableTracker | null = null;
const pendingEffects: EffectNode[] = [];
const pendingInsertionEffects: EffectNode[] = [];
/** Refs and layout Effects share one commit traversal, as in React. */
const pendingLayoutEffects: EffectNode[] = [];
const pendingPassiveEffects: EffectNode[] = [];
let deferredCommitEffects: EffectNode[] | null = null;
const pendingPassiveDisposals: EffectNode[] = [];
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

function adjustStat(node: OwnerNode | null, key: StatName, delta: number): void {
  const preparation = node?.preparation;
  if (preparation && !preparation.committed) preparation.stats[key] += delta;
  else stats[key] += delta;
}

function optionComparator<T>(
  options?: { equals?: false | Comparator<T> },
): Comparator<T> | undefined {
  if (!options || options.equals === undefined) return undefined;
  return options.equals === false ? (ALWAYS_UNEQUAL as Comparator<T>) : options.equals;
}

/**
 * Source records are class instances so a component seam can tell a compact
 * source from a plain prop value (root props, foreign callers) by identity
 * rather than by shape.
 */
class SourceRecord<T> implements SourceNode<T> {
  readonly kind = SOURCE;
  observer: ComputationNode | null = null;
  observers: ComputationNode[] | null = null;
  equals?: Comparator<any>;
  constructor(public value: T) {}
}

function makeSource<T>(
  value: T,
  options?: { equals?: false | Comparator<T> },
): SourceNode<T> {
  const node: SourceNode<T> = new SourceRecord(value);
  const preparation = activePreparation ?? owner?.preparation;
  if (preparation && !preparation.committed) preparation.sources.push(node);
  const equals = optionComparator(options);
  if (equals) node.equals = equals;
  return node;
}

function makeEffect(fn: () => unknown, phase: EffectPhase = STRUCTURAL): EffectNode {
  const preparation = activePreparation ?? owner?.preparation ?? null;
  const node: EffectNode = {
    kind: EFFECT,
    phase: ownerHidden(owner) ? phase | HIDDEN : phase,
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
    preparation,
  };
  preparation?.nodes.push(node);
  preparation?.owners.push(node);
  adjustStat(node, "liveOwners", 1);
  adjustStat(node, "liveComputations", 1);
  return node;
}

function makeComputed<T>(
  fn: () => T,
  options?: { equals?: false | Comparator<T> },
): ComputedNode<T> {
  const preparation = activePreparation ?? owner?.preparation ?? null;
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
    preparation,
  };
  const equals = optionComparator(options);
  if (equals) node.equals = equals;
  preparation?.nodes.push(node);
  preparation?.owners.push(node);
  adjustStat(node, "liveOwners", 1);
  adjustStat(node, "liveComputations", 1);
  return node;
}

function makeScope(): ScopeNode {
  const preparation = activePreparation ?? owner?.preparation ?? null;
  const node: ScopeNode = {
    kind: OWNER,
    state: ownerHidden(owner) ? HIDDEN_CHILD_SCOPE : CLEAN,
    owner,
    ownerSlot: NO_OWNER_SLOT,
    depth: owner ? owner.depth + 1 : 0,
    owned: null,
    preparation,
  };
  preparation?.owners.push(node);
  adjustStat(node, "liveOwners", 1);
  return node;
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
  const preparation = node.preparation;
  if (preparation && !preparation.committed && parent.preparation !== preparation) {
    preparation.roots.push(node);
    return;
  }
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
    adjustStat(node, "ownerArrays", 1);
  } else {
    state.child = node;
    node.ownerSlot = INLINE_OWNER_SLOT;
  }
  adjustStat(node, "ownedLinks", 1);
}

/** Removes one ownership edge while preserving eventual sibling cleanup order. */
/**
 * Removes `node` from its parent's owned list. The upward `owner` pointer is
 * kept: teardown and deferred passive cleanup still route failures to the
 * nearest live boundary above the deleted subtree, as React does.
 */
function unlinkOwner(node: OwnerNode): void {
  const parent = node.owner;
  if (!parent || node.ownerSlot === NO_OWNER_SLOT) return;
  const slot = node.ownerSlot;
  node.ownerSlot = NO_OWNER_SLOT;
  const state = parent.owned;
  if (!state) return;

  if (slot === INLINE_OWNER_SLOT) {
    if (state.child !== node) return;
    state.child = null;
    adjustStat(node, "ownedLinks", -1);
    maybeReleaseOwned(parent);
    return;
  }

  const children = state.children;
  if (slot < 0 || !children || children[slot] !== node) return;
  children[slot] = null;
  state.childHoles++;
  adjustStat(node, "ownedLinks", -1);

  const live = children.length - state.childHoles;
  if (live === 0) {
    state.children = null;
    state.childHoles = 0;
    adjustStat(node, "ownerArrays", -1);
    maybeReleaseOwned(parent);
    return;
  }
  if (live === 1) {
    const remaining = children.find((child): child is OwnerNode => child !== null)!;
    state.child = remaining;
    state.children = null;
    state.childHoles = 0;
    remaining.ownerSlot = INLINE_OWNER_SLOT;
    adjustStat(node, "ownerArrays", -1);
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
    adjustStat(node, "cleanupArrays", 1);
  } else {
    current.push(cleanup);
  }
  adjustStat(node, "cleanups", 1);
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

interface SnapshotComputed {
  value: unknown;
  dependencies: Set<ReactiveSource>;
  recomputed: boolean;
}
interface SourceSnapshotState {
  values: Map<Source<any>, unknown>;
  computed: Map<ComputedNode, SnapshotComputed>;
  reads: Map<ReactiveSource, unknown>;
  dependencies: Set<ReactiveSource> | null;
}
let sourceSnapshot: SourceSnapshotState | null = null;

/** A render's values and computed identities stay private until its commit. */
export function prepareSourceSnapshot(values = new Map<Source<any>, unknown>()) {
  const snapshot: SourceSnapshotState = { values, computed: new Map(), reads: new Map(), dependencies: null };
  return {
    set(node: Source<any>, value: unknown) {
      values.set(node, value);
      const invalid = new Set<ReactiveSource>([node]);
      for (const [computed, entry] of snapshot.computed) {
        if ([...entry.dependencies].some((dependency) => invalid.has(dependency))) {
          invalid.add(computed);
          snapshot.computed.delete(computed);
        }
      }
    },
    run<T>(run: () => T): T {
      const previous = sourceSnapshot;
      sourceSnapshot = snapshot;
      try { return run(); }
      finally { sourceSnapshot = previous; }
    },
    track(): boolean {
      let changed = false;
      for (const [node, expected] of snapshot.reads) {
        if (!Object.is(readNode(node), expected)) changed = true;
      }
      return changed;
    },
    commit() {
      batch(() => {
        for (const [node, value] of values) writeNode(node, value);
        // Children enter the cache before their consumers. Publish values and
        // dependency edges together, so commit never evaluates a memo twice.
        for (const [node, entry] of snapshot.computed) {
          if (!entry.recomputed || node.state === DISPOSED) continue;
          clearSources(node, false);
          for (const dependency of entry.dependencies) trackSource(node, dependency);
          node.state = CLEAN;
          writeNode(node, entry.value);
        }
      });
    },
  };
}

function readSnapshotNode<T>(node: ReactiveSource<T>): T {
  const snapshot = sourceSnapshot!;
  snapshot.dependencies?.add(node);
  if (node.kind === SOURCE) {
    const value = snapshot.values.has(node) ? snapshot.values.get(node) as T : node.value;
    snapshot.reads.set(node, value);
    return value;
  }
  const cached = snapshot.computed.get(node);
  if (cached) { snapshot.reads.set(node, cached.value); return cached.value as T; }
  const previous = snapshot.dependencies;
  const dependencies = snapshot.dependencies = new Set<ReactiveSource>();
  try {
    let recomputed = node.state !== CLEAN;
    if (!recomputed) forEachSource(node, (dependency) => {
      const value = readSnapshotNode(dependency);
      if (!isEqual(dependency, dependency.value, value)) recomputed = true;
    });
    let value = node.value;
    if (recomputed && node.fn) {
      dependencies.clear();
      value = untrack(node.fn) as T;
    }
    snapshot.computed.set(node, { value, dependencies, recomputed });
    snapshot.reads.set(node, value);
    return value;
  } finally { snapshot.dependencies = previous; }
}

/** Tracks and reads a compact source. */
export function readSource<T>(node: Source<T>): T {
  return readNode(node);
}

/**
 * Reads a prop at a component seam: a public accessor, a compact source, or —
 * at a root or a foreign caller — a plain value.
 *
 * The accessor layer and the node layer unwrap independently, because they can
 * stack: forwarding a whole props object into a hook makes the compiler emit
 * `() => readInput(options)?.x`, and when the props come from a bridge, `.x`
 * is a compact source — a function *returning* a node. Unwrapping only one
 * layer handed that node to `useState` in the first real app. One function
 * call at most (a user callback must never be invoked twice), then the node —
 * which is safe unconditionally, because `SourceRecord` is internal by
 * construction and no user value can be one.
 */
export function readInput<T>(input: Input<T> | T): T {
  if (typeof input === "function") input = (input as Accessor<T>)();
  return input instanceof SourceRecord ? readNode(input as SourceNode<T>) : (input as T);
}

/**
 * True for the runtime's internal compact source record. Seam guards use it to
 * fail loudly the moment an internal representation escapes toward user code,
 * instead of letting `.map is not a function` surface two frames later.
 */
export function isCompactSource(value: unknown): boolean {
  return value instanceof SourceRecord;
}

/** React useState-compatible write, including functional updates. */
export function writeSource<T>(node: Source<T>, next: T | ((previous: T) => T)): void {
  const value = typeof next === "function" ? (next as (previous: T) => T)(pendingValue(node)) : next;
  writeNode(node, value);
}

/** The value a functional setter composes against: staged writes first, then the committed value. */
function pendingValue<T>(node: SourceNode<T>): T {
  if (stagedWrites !== null && stagedWrites.has(node)) return stagedWrites.get(node) as T;
  if (frame !== null && frame.writes.has(node)) return frame.writes.get(node) as T;
  return node.value;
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
  // Committed values at staging time: a source written by later, more urgent
  // work before this commit keeps that newer value (React applies queued
  // updates in order; the staged one is older).
  const bases = new Map<SourceNode<any>, unknown>();
  stagedWrites = writes;
  stagedBases = bases;
  let result: T;
  try {
    result = fn();
  } finally {
    stagedWrites = null;
    stagedBases = null;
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
          for (const [node, value] of writes) {
            if (isEqual(node, node.value, bases.get(node))) writeNode(node, value);
          }
        });
      } finally {
        transitionThenableTracker = previousTracker;
        transitionCommitDepth--;
      }
      return !hasPendingWork();
    },
  };
}

/**
 * Runs an event handler as one React render snapshot: reads resolve once per
 * frame. A delegated urgent DOM event contributes to its pending microtask
 * checkpoint; a direct call with no active urgent batch commits when the
 * handler returns. Nested inside an active frame or a Transition Action it is
 * a passthrough.
 */
export function runEvent<T>(fn: () => T): T {
  if (frame !== null || stagedWrites !== null) return fn();
  const urgent = urgentEventBatch;
  if (urgent?.accepting) return runInFrame(urgent.frame, fn);
  return openFrame(new Map(), fn);
}

/**
 * Opens one delegated-listener frame. Capture and bubble callbacks join the
 * same urgent transaction only when the browser runs them in one synchronous
 * stack; a trusted inter-listener checkpoint seals capture before bubble.
 */
export function beginEventDispatch(): () => void {
  let urgent = urgentEventBatch;
  if (!urgent?.accepting) {
    const created: UrgentEventBatch = {
      frame: { reads: new Map(), writes: new Map() },
      dispatchers: 0,
      writeVersion: 0,
      scheduled: false,
      accepting: true,
      committed: false,
    };
    urgent = created;
    urgentEventBatch = urgent;
  }
  urgent.dispatchers++;
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    urgent.dispatchers--;
    if (urgent.dispatchers === 0 && !urgent.scheduled && urgentEventBatch === urgent) {
      sealUrgentBatch(urgent);
    }
  };
}

function sealUrgentBatch(urgent: UrgentEventBatch): void {
  if (!urgent.accepting) return;
  urgent.accepting = false;
  if (urgentEventBatch === urgent) urgentEventBatch = null;
}

function scheduleUrgentCheckpoint(urgent: UrgentEventBatch): void {
  if (urgent.scheduled) return;
  urgent.scheduled = true;
  queueMicrotask(() => commitUrgentCheckpoint(urgent));
}

function commitUrgentCheckpoint(urgent: UrgentEventBatch): void {
  if (urgent.committed) return;
  urgent.committed = true;
  sealUrgentBatch(urgent);
  const writes = [...urgent.frame.writes];
  urgent.frame.writes.clear();
  batch(() => {
    for (const [node, value] of writes) writeNode(node, value);
  });
}

/** Flushes the accepting batch only when this controlled event appended work. */
export function captureControlledEventCheckpoint(): (
  flushPending?: boolean,
  flushWrites?: boolean,
) => boolean {
  const urgent = urgentEventBatch;
  const writeVersion = urgent?.writeVersion;
  return (flushPending = true, flushWrites = true) => {
    if (!urgent) return false;
    const wrote = urgent.writeVersion !== writeVersion;
    if (!urgent.committed && urgent.scheduled) {
      if (flushPending || (flushWrites && wrote)) commitUrgentCheckpoint(urgent);
    }
    return wrote;
  };
}

/** Synchronous legacy-harness drain; generated and production code never calls this. */
export function __flushEventCheckpointForTests(): void {
  const urgent = urgentEventBatch;
  if (urgent?.scheduled) commitUrgentCheckpoint(urgent);
}

function runInFrame<T>(active: EventFrame, fn: () => T): T {
  const previous = frame;
  frame = active;
  try {
    return fn();
  } finally {
    frame = previous;
  }
}

/**
 * Binds a callback scheduled from a frame (`setTimeout`, `.then`) to that
 * frame's reads, so it later sees the values its React closure would have
 * captured. Its own writes form a new frame. Outside a frame the callback is
 * returned as is.
 */
export function bindFrame<T>(fn: T): T {
  const captured = frame;
  if (captured === null || typeof fn !== "function") return fn;
  const reads = captured.reads;
  const target = fn as unknown as (...args: unknown[]) => unknown;
  return function (this: unknown, ...args: unknown[]) {
    if (frame !== null || stagedWrites !== null) return target.apply(this, args);
    const urgent = urgentEventBatch;
    if (urgent?.accepting) {
      return runInFrame({ reads, writes: urgent.frame.writes }, () => target.apply(this, args));
    }
    return openFrame(reads, () => target.apply(this, args));
  } as T;
}

function openFrame<T>(reads: Map<ReactiveSource, unknown>, fn: () => T): T {
  const writes = new Map<SourceNode<any>, unknown>();
  const active = { reads, writes };
  try {
    return runInFrame(active, fn);
  } finally {
    if (writes.size) {
      batch(() => {
        for (const [node, value] of writes) writeNode(node, value);
      });
    }
  }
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
  const phase = node.phase;
  // A hidden ref/layout Effect stays DIRTY until its boundary reveals it.
  if (phase & HIDDEN) return;
  if (phase === STRUCTURAL) pendingEffects.push(node);
  else if (phase === INSERTION) pendingInsertionEffects.push(node);
  else if (phase === REF || phase === LAYOUT) pendingLayoutEffects.push(node);
  else pendingPassiveEffects.push(node);
}

function isVisibilityPhase(phase: number): boolean {
  const base = phase & PHASE_MASK;
  return base === REF || base === LAYOUT;
}

/**
 * O(1) "is this owner inside a hidden Suspense subtree": scopes and Effects
 * inherit the flag at creation and the hide/reveal walks maintain it.
 */
function ownerHidden(node: OwnerNode | null): boolean {
  if (!node) return false;
  if (node.kind === OWNER) return node.state === HIDDEN_SCOPE || node.state === HIDDEN_CHILD_SCOPE;
  if (node.kind === EFFECT) return (node.phase & HIDDEN) !== 0;
  return ownerHidden(node.owner);
}

function isHiddenOwner(node: OwnerNode | null): boolean {
  for (let current = node; current; current = current.owner) {
    if (current.kind === OWNER && current.state === HIDDEN_SCOPE) return true;
  }
  return false;
}

/**
 * Server rendering builds the tree and stops: React's server renderer runs no
 * Effects and attaches no refs, and neither does this one. Structural work
 * (the computations that produce the markup) still runs.
 */
let serverRendering = false;

/**
 * Thenables a server render is waiting on.
 *
 * A Suspense boundary on the server shows its fallback and, without this, the
 * content it was waiting for had nowhere to go: the render is one synchronous
 * pass and there is no second one. Collecting what it waited on lets the caller
 * render again once those settle, which is what lets React stream the result in
 * behind its own boundary.
 */
let serverPending: Set<PromiseLike<unknown>> | null = null;

/** Runs `fn` as a server render, reporting everything it suspended on. */
export function collectServerPending<T>(fn: () => T): { result: T; pending: PromiseLike<unknown>[] } {
  const outer = serverPending;
  const found = new Set<PromiseLike<unknown>>();
  serverPending = found;
  try {
    return { result: fn(), pending: [...found] };
  } finally {
    serverPending = outer;
  }
}

/** Reported by a boundary that showed its fallback rather than its content. */
export function reportServerPending(thenable: PromiseLike<unknown>): void {
  serverPending?.add(thenable);
}

/**
 * Whether the server render in progress rendered a function Action.
 *
 * Only such a page needs the replay script, and a page without one should not
 * pay a byte for it.
 */
let serverFormAction = false;

/** Runs `fn` as a server render, reporting whether it rendered a function Action. */
export function collectServerFormAction<T>(fn: () => T): { result: T; sawAction: boolean } {
  const outer = serverFormAction;
  serverFormAction = false;
  try {
    return { result: fn(), sawAction: serverFormAction };
  } finally {
    serverFormAction = outer;
  }
}

/** Reported by a form or submitter whose Action turned out to be a function. */
export function reportServerFormAction(): void {
  if (serverRendering) serverFormAction = true;
}

export function setServerRendering(on: boolean): void {
  serverRendering = on;
}

export function isServerRendering(): boolean {
  return serverRendering;
}

type EffectPreparation = (fn: () => unknown, phase: "insertion" | "layout" | "passive", tracked: boolean, dependencies?: Array<() => unknown>) => void;
let effectPreparation: EffectPreparation | null = null;

/** A host renderer can prepare effects in the same order as opaque hook calls. */
export function withEffectPreparation<T>(prepare: EffectPreparation, run: () => T): T {
  const previous = effectPreparation;
  effectPreparation = prepare;
  try { return run(); }
  finally { effectPreparation = previous; }
}

function commitEffect(
  fn: () => unknown,
  phase: EffectPhase,
  tracked: boolean,
  dependencyReaders?: Array<() => unknown>,
): void {
  if (serverRendering && deferredCommitEffects === null) return;
  if (effectPreparation && phase !== REF && phase !== STRUCTURAL) {
    effectPreparation(fn, phase === INSERTION ? "insertion" : phase === LAYOUT ? "layout" : "passive", tracked, dependencyReaders);
    return;
  }
  const dependencies = dependencyReaders?.map((read) => computed(read));
  const body = tracked ? fn : () => untrack(fn);
  const run = dependencies?.length
    ? () => {
        for (const read of dependencies) read();
        return body();
      }
    : body;
  const node = makeEffect(run, phase);
  adopt(node);
  // Created inside a hidden subtree: connects when the boundary reveals.
  if (deferredCommitEffects) deferredCommitEffects.push(node);
  else enqueueEffect(node);
}

/** Prepares commit-phase Effects without exposing them before their host tree commits. */
export function prepareCommitEffects<T>(run: () => T): { result: T; commit: () => void; committed: () => boolean } {
  const outerEffects = deferredCommitEffects;
  const outerPreparation = activePreparation;
  const prepared: EffectNode[] = [];
  const statKeys = Object.keys(stats) as StatName[];
  const preparation: PreparedGraph = {
    committed: false,
    nodes: [],
    owners: [],
    roots: [],
    sources: [],
    stats: Object.fromEntries(statKeys.map((key) => [key, 0])) as Record<StatName, number>,
  };
  deferredCommitEffects = prepared;
  activePreparation = preparation;
  let result: T;
  try {
    result = run();
  } finally {
    deferredCommitEffects = outerEffects;
    activePreparation = outerPreparation;
  }
  return {
    result,
    committed: () => preparation.committed,
    commit() {
      if (preparation.committed) return;
      preparation.committed = true;
      if (!preparation.owners.some((node) => node.state !== DISPOSED)) return;
      for (const key of statKeys) stats[key] += preparation.stats[key];
      for (const root of preparation.roots) if (root.state !== DISPOSED) adopt(root);
      for (const node of preparation.nodes) if (node.state !== DISPOSED) attachPreparedSources(node);
      for (const node of prepared) if (node.state !== DISPOSED) enqueueEffect(node);
      commitEffects();
    },
  };
}

/** Subscribe to an instance's state without evaluating its view a second time. */
export function trackPreparedSources(): void {
  const preparation = owner?.preparation;
  if (preparation) for (const source of preparation.sources) readSource(source);
}

/** React commit-phase Effects emitted by the compiler. */
export function insertionEffect(fn: () => unknown, tracked = true, dependencies?: Array<() => unknown>): void {
  commitEffect(fn, INSERTION, tracked, dependencies);
}

export function layoutEffect(fn: () => unknown, tracked = true, dependencies?: Array<() => unknown>): void {
  commitEffect(fn, LAYOUT, tracked, dependencies);
}

export function passiveEffect(fn: () => unknown, tracked = true, dependencies?: Array<() => unknown>): void {
  commitEffect(fn, PASSIVE, tracked, dependencies);
}

/** Defers ref attachment until insertion Effects finish and before layout Effects. */
export function commitRef(attach: () => void): void {
  commitEffect(attach, REF, false);
}

/**
 * Suspense hid the subtree owned by `root`, as React's hidden Offscreen tree:
 * layout Effects and refs are cleaned up parent-first and stay disconnected;
 * structural sinks stop updating (their work is deferred to reveal); state,
 * computeds, and already-connected passive Effects remain live. Nested
 * boundaries that are already hidden are left alone.
 */
export function hideOwner(root: unknown): void {
  const node = root as OwnerNode;
  if (node.kind !== OWNER || node.state !== CLEAN) return;
  node.state = HIDDEN_SCOPE;
  forEachOwnedVisible(node, (owned) => {
    if (owned.kind === OWNER) {
      if (owned.state === CLEAN) owned.state = HIDDEN_CHILD_SCOPE;
      return;
    }
    if (owned.kind !== EFFECT || owned.phase & HIDDEN) return;
    const base = owned.phase & PHASE_MASK;
    // Connected passive/insertion Effects keep running while hidden.
    if (base === PASSIVE || base === INSERTION) return;
    owned.phase |= HIDDEN;
    if (base !== STRUCTURAL) disposeNode(owned, false);
  });
}

/**
 * Suspense revealed the subtree owned by `root`: hidden layout Effects and refs
 * are re-enqueued (child-first in the commit phase), and structural or newly
 * created work that went dirty while hidden runs now. If an ancestor boundary
 * is still hidden, everything stays disconnected until that boundary reveals.
 */
export function revealOwner(root: unknown): void {
  const node = root as OwnerNode;
  if (node.kind !== OWNER || node.state !== HIDDEN_SCOPE) return;
  node.state = CLEAN;
  if (isHiddenOwner(node.owner)) return;
  forEachOwnedVisible(node, (owned) => {
    if (owned.kind === OWNER) {
      if (owned.state === HIDDEN_CHILD_SCOPE) owned.state = CLEAN;
      return;
    }
    if (owned.kind !== EFFECT || !(owned.phase & HIDDEN)) return;
    owned.phase &= PHASE_MASK;
    if (isVisibilityPhase(owned.phase)) owned.state = DIRTY;
    if (owned.state !== CLEAN) enqueueEffect(owned);
  });
}

/** Pre-order walk of the owned tree, skipping subtrees hidden by a nested boundary. */
function forEachOwnedVisible(node: OwnerNode, visit: (owned: OwnerNode) => void): void {
  const state = node.owned;
  if (!state) return;
  const step = (owned: OwnerNode) => {
    if (owned.state === DISPOSED) return;
    if (owned.kind === OWNER && owned.state === HIDDEN_SCOPE) return;
    visit(owned);
    forEachOwnedVisible(owned, visit);
  };
  if (state.child) step(state.child);
  else if (state.children) for (const owned of state.children) if (owned) step(owned);
}

/** Opaque priority of the work currently running, for `retryNode`. */
export function captureTransitionState(): unknown {
  return transitionCommitDepth > 0 ? { tracker: transitionThenableTracker } : null;
}

/**
 * Re-runs the Effect that suspended once its thenable settles, in the priority
 * that originally produced it. A node that stays hidden or was disposed is a
 * no-op; a hidden node runs when its boundary reveals it.
 */
export function retryNode(target: unknown, transition: unknown): void {
  const node = target as OwnerNode;
  if (node.kind !== EFFECT || node.state === DISPOSED) return;
  const context = transition as { tracker: TransitionThenableTracker | null } | null;
  if (context) {
    node.transition = true;
    if (context.tracker) (node.transitionTrackers ||= new Set()).add(context.tracker);
  } else {
    node.transition = false;
    node.transitionTrackers = null;
  }
  // A retry makes progress even while its boundary is hidden (React retries
  // at the original lane behind the fallback).
  node.phase &= PHASE_MASK;
  const wasClean = node.state === CLEAN;
  node.state = DIRTY;
  if (wasClean) enqueueEffect(node);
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

/** A host lifecycle owns this scope; retain context without duplicate teardown. */
export function detachOwner(target: unknown): void {
  unlinkOwner(target as OwnerNode);
}

/** A retained renderer instance follows its committed parent's replacement. */
export function reparentOwner(target: unknown, parent: unknown): void {
  const node = target as OwnerNode;
  if (node.owner === parent) return;
  unlinkOwner(node);
  node.owner = parent as OwnerNode | null;
  const delta = (node.owner ? node.owner.depth + 1 : 0) - node.depth;
  const updateDepth = (owned: OwnerNode): void => {
    owned.depth += delta;
    if (owned.owned?.child) updateDepth(owned.owned.child);
    else owned.owned?.children?.forEach((child) => { if (child) updateDepth(child); });
  };
  updateDepth(node);
  adopt(node);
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

/**
 * The current owner's position in the owner tree, root first. Two runs that
 * build the same tree produce the same path however the rest of the app
 * mounted, which is what stable ids (and, later, hydration) need — a global
 * counter shifts as soon as an unrelated subtree mounts first.
 */
export function ownerPath(): string {
  const parts: string[] = [];
  for (let node = owner; node; node = node.owner) {
    if (node.ownerSlot === NO_OWNER_SLOT) continue;
    parts.push((node.ownerSlot === INLINE_OWNER_SLOT ? 0 : node.ownerSlot).toString(36));
  }
  return parts.reverse().join("-");
}

/**
 * The prefix `useId` weaves into every id a root generates.
 *
 * It cannot be inferred. `useId` is a position in the owner tree, and nothing
 * sits above a root to tell two of them apart — so two roots rendering the same
 * component at the same position produce the same id, and a label ends up
 * pointing at another root's input. A counter per `render()` would fix that on
 * the client and break hydration, because the server and the client must agree
 * on an id and nothing makes them mount their roots in the same order. React
 * takes an explicit `identifierPrefix` for the same reason.
 */
let identifierPrefix = "";

export function currentIdentifierPrefix(): string {
  return identifierPrefix;
}

/** Runs `fn` with `prefix` in force, restoring whatever a caller had set. */
export function withIdentifierPrefix<T>(prefix: string, fn: () => T): T {
  const previous = identifierPrefix;
  identifierPrefix = prefix;
  try {
    return fn();
  } finally {
    identifierPrefix = previous;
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

/**
 * The nearest entry for any of `keys`, and which key matched — one walk, so a
 * caller can ask which of two things is closer rather than which exists. A
 * context consumer uses it to decide between a compiled provider above it and
 * the React seam above it: whichever is nearer owns the value.
 */
export function nearestContext(keys: readonly symbol[]): { key: symbol; value: unknown } | undefined {
  for (let node = owner; node; node = node.owner) {
    const contexts = node.owned?.contexts;
    if (!contexts) continue;
    for (const key of keys) if (contexts.has(key)) return { key, value: contexts.get(key) };
  }
  return undefined;
}

/**
 * Every context entry visible from the current owner, the nearest of each key
 * winning. The walk stops at the first owner carrying `stopAt`, which is how a
 * caller asks for "everything provided below that marker" rather than
 * everything: past such a boundary the entries are already accounted for on the
 * other side, and re-applying them would shadow whatever the other side has
 * that is nearer.
 */
export function visibleContexts(stopAt?: symbol): unknown[] {
  const seen = new Set<symbol>();
  const values: unknown[] = [];
  for (let node = owner; node; node = node.owner) {
    const contexts = node.owned?.contexts;
    if (!contexts) continue;
    for (const [key, value] of contexts) {
      if (seen.has(key)) continue;
      seen.add(key);
      values.push(value);
    }
    if (stopAt !== undefined && contexts.has(stopAt)) break;
  }
  return values;
}

/** Registers a thrown-value boundary on the current owner. */
export function setCatcher(fn: (value: unknown, node: unknown) => boolean): void {
  if (owner) ensureOwned(owner).catcher = fn;
}

function routeCaught(node: OwnerNode, value: unknown): boolean {
  for (let current: OwnerNode | null = node; current; current = current.owner) {
    const catcher = current.owned?.catcher;
    if (catcher && catcher(value, node)) return true;
  }
  return false;
}

/**
 * Offers an error raised on behalf of `target` (an Action, a callback) to the
 * nearest boundary up its owner chain. Returns false if nothing handled it.
 */
export function routeError(target: unknown, error: unknown): boolean {
  return !!target && routeCaught(target as OwnerNode, error);
}

/** Final disposal of an owner obtained through `getOwner()`. */
export function disposeOwner(target: unknown): void {
  if (target) disposeNode(target as OwnerNode, true);
}

export function isDisposed(target: unknown): boolean {
  return !target || (target as OwnerNode).state === DISPOSED;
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

/**
 * Runs tracked work in a disposable scope parented to `target`.
 *
 * Unlike `runWithOwner`, this deliberately keeps the current listener: a DOM
 * slot still owns the reactive dependency edge. The temporary scope gives
 * components and context reads the child value's dynamic owner, and its
 * disposer is attached to the slot effect so an owner change cannot leak the
 * old subtree.
 */
export function runTrackedWithOwner<T>(target: unknown, fn: () => T): T {
  const cleanupOwner = owner;
  const previousOwner = owner;
  owner = target as OwnerNode | null;
  const node = makeScope();
  adopt(node);
  owner = node;
  try {
    const value = fn();
    if (cleanupOwner) addCleanup(cleanupOwner, () => disposeNode(node, true));
    return value;
  } catch (error) {
    disposeNode(node, true);
    throw error;
  } finally {
    owner = previousOwner;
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
  adjustStat(observer, "edgeArrays", 1);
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
    adjustStat(observer, "edges", -1);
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
    adjustStat(observer, "edgeArrays", -1);
  } else if (observers.length === 0) {
    source.observers = null;
    adjustStat(observer, "edgeArrays", -1);
  }
  adjustStat(observer, "edges", -1);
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
  const detached = !!observer.preparation && !observer.preparation.committed;
  const slot = detached ? DETACHED_OBSERVER_SLOT : attachObserver(source, observer);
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
    adjustStat(observer, "edgeArrays", 1);
  }
  adjustStat(observer, "edges", 1);
}

/** Publishes dependency edges recorded while a detached graph was prepared. */
function attachPreparedSources(node: ComputationNode): void {
  if (node.source) {
    node.sourceSlot = attachObserver(node.source, node);
    return;
  }
  const dependencies = node.sources;
  if (!dependencies) return;
  for (let index = 0; index < dependencies.length; index += 2) {
    const source = dependencies[index] as ReactiveSource;
    dependencies[index + 1] = attachObserver(source, node);
  }
}

/**
 * Disconnects all current inputs. A promoted dependency array is retained
 * across a multi-source rerun and filled again, avoiding update-time churn.
 */
function clearSources(node: ComputationNode, final: boolean): void {
  const detached = !!node.preparation && !node.preparation.committed;
  const dependencies = node.sources;
  if (dependencies) {
    for (let index = 0; index < dependencies.length; index += 2) {
      if (detached) adjustStat(node, "edges", -1);
      else {
        detachObserver(
          dependencies[index] as ReactiveSource,
          node,
          dependencies[index + 1] as number,
        );
      }
    }
    if (final) {
      node.sources = null;
      adjustStat(node, "edgeArrays", -1);
    } else {
      dependencies.length = 0;
    }
    return;
  }
  if (node.source) {
    if (detached) adjustStat(node, "edges", -1);
    else detachObserver(node.source, node, node.sourceSlot);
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
    adjustStat(node, "edgeArrays", -1);
  } else if (dependencies.length === 0) {
    node.sources = null;
    adjustStat(node, "edgeArrays", -1);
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
      adjustStat(observer, "edgeArrays", -1);
    } else if (dependencies.length === 0) {
      observer.sources = null;
      adjustStat(observer, "edgeArrays", -1);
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
  const accounting = source.kind === COMPUTED ? source : (single ?? observers?.[0] ?? null);
  if (observers) adjustStat(accounting, "edgeArrays", -1);

  if (single) {
    if (removeDependencyOnly(single, source)) adjustStat(single, "edges", -1);
    return;
  }
  if (!observers) return;
  for (const observer of observers) {
    if (removeDependencyOnly(observer, source)) adjustStat(observer, "edges", -1);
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
  if (sourceSnapshot) return readSnapshotNode(node);
  if (frame !== null) return readFramed(node);
  if (node.kind === COMPUTED) {
    if (node.state === DISPOSED) return node.value;
    updateIfNecessary(node);
  }
  if (listener) trackSource(listener, node);
  return node.value;
}

/**
 * A read inside an event frame: the first read of a node fixes its value for
 * the frame and for every callback bound to it. Reads made while a computation
 * is running (listener set) stay live so the graph never caches a stale value.
 */
function readFramed<T>(node: ReactiveSource<T>): T {
  const reads = frame!.reads;
  if (listener === null && reads.has(node)) return reads.get(node) as T;
  const active = frame;
  frame = null;
  let value: T;
  try {
    value = readNode(node);
  } finally {
    frame = active;
  }
  if (listener === null) reads.set(node, value);
  return value;
}

function writeNode<T>(node: ReactiveSource<T>, value: T): void {
  if (node.kind === SOURCE) {
    const staged = stagedWrites !== null ? stagedWrites : frame !== null ? frame.writes : null;
    if (staged !== null) {
      if (stagedBases !== null && staged === stagedWrites && !stagedBases.has(node)) stagedBases.set(node, node.value);
      if (!isEqual(node, pendingValue(node), value)) {
        staged.set(node, value);
        const urgent = urgentEventBatch;
        if (urgent?.accepting && staged === urgent.frame.writes) {
          urgent.writeVersion++;
          scheduleUrgentCheckpoint(urgent);
        }
      }
      return;
    }
  }
  if (isEqual(node, node.value, value)) return;
  adjustStat(owner, "writes", 1);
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
      if (node.kind !== EFFECT) throw thrown;
      // A failure while pulling sources leaves the effect settled, so later
      // writes (or a Suspense retry) can enqueue it again.
      if (node.state !== DISPOSED) node.state = CLEAN;
      if (!routeCaught(node, thrown)) throw thrown;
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
    if (node.kind === EFFECT) adjustStat(node, "effects", 1);
    else adjustStat(node, "computations", 1);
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
    // reader, while effect failures are offered to the nearest boundary. A
    // computed that threw holds no valid value, so the next read recomputes.
    if (node.kind === COMPUTED) node.state = DIRTY;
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
  if (children) adjustStat(node, "ownerArrays", -1);

  // Every owned child and cleanup runs even if an earlier one throws; the
  // first failure is rethrown once teardown is complete.
  let failed = false;
  let failure: unknown;
  const fail = (thrown: unknown) => {
    if (failed) return;
    failed = true;
    failure = thrown;
  };
  const disposeChild = (owned: OwnerNode) => {
    owned.ownerSlot = NO_OWNER_SLOT;
    adjustStat(owned, "ownedLinks", -1);
    try {
      disposeNode(owned, true);
    } catch (thrown) {
      fail(thrown);
    }
  };
  if (child) disposeChild(child);
  else if (children) {
    for (const owned of children) if (owned) disposeChild(owned);
  }

  const cleanup = state.cleanup;
  state.cleanup = null;
  if (cleanup) {
    if (typeof cleanup === "function") {
      adjustStat(node, "cleanups", -1);
      try {
        cleanup();
      } catch (thrown) {
        fail(thrown);
      }
    } else {
      adjustStat(node, "cleanups", -cleanup.length);
      adjustStat(node, "cleanupArrays", -1);
      for (let index = cleanup.length - 1; index >= 0; index--) {
        try {
          cleanup[index]();
        } catch (thrown) {
          fail(thrown);
        }
      }
    }
  }

  if (final) {
    state.contexts = null;
    state.catcher = null;
    node.owned = null;
  } else {
    maybeReleaseOwned(node);
  }
  if (failed) throw failure;
}

/** Tears down owned work and graph edges. Final disposal also unlinks observers. */
function disposeNode(node: OwnerNode, final: boolean): void {
  if (!final) {
    disposeNodeNow(node, false);
    return;
  }
  if (node.state === DISPOSED) return;
  // Deletion is one batch: a cleanup that ends a nested batch (a compiled
  // callback ref, a handler) must not flush deferred passive cleanup or other
  // queued work in the middle of the teardown walk.
  const outermost = disposeDepth === 0;
  disposeDepth++;
  batchDepth++;
  try {
    disposeNodeNow(node, true);
  } catch (thrown) {
    // A failure inside a deleted subtree is offered to the nearest boundary
    // above the deletion root, never to a boundary that is itself going away.
    if (!outermost || !node.owner || !routeCaught(node.owner, thrown)) throw thrown;
  } finally {
    disposeDepth--;
    batchDepth--;
  }
  flush();
}

let disposeDepth = 0;

function disposeNodeNow(node: OwnerNode, final: boolean): void {
  if (final) unlinkOwner(node);
  const deferPassiveCleanup =
    final && node.kind === EFFECT && (node.phase & PHASE_MASK) === PASSIVE && node.owned !== null;
  if (deferPassiveCleanup) pendingPassiveDisposals.push(node);
  else disposeOwned(node, final);

  if (node.kind === EFFECT || node.kind === COMPUTED) {
    clearSources(node, final);
    if (final && node.kind === COMPUTED) clearObservers(node);
    if (final) {
      node.state = DISPOSED;
      node.fn = null;
      adjustStat(node, "liveComputations", -1);
      adjustStat(node, "liveOwners", -1);
    }
    return;
  }

  if (final) {
    node.state = DISPOSED;
    adjustStat(node, "liveOwners", -1);
  }
}

/**
 * Runs before each effect flush. The React compatibility layer registers one
 * that lets React commit pending synchronous work before native consumers run.
 */
let beforeFlush: (() => void) | null = null;
let flushing = false;
/**
 * Uncaught failures raised by queued work during the current flush. Each queue
 * keeps draining so no dirty live node is left unreachable (RFX-COR-014); the
 * failures surface once the flush has completed.
 */
let flushFailures: unknown[] | null = null;

function recordFlushFailure(thrown: unknown): void {
  (flushFailures ||= []).push(thrown);
}

function throwFlushFailures(): void {
  const failures = flushFailures;
  if (!failures) return;
  flushFailures = null;
  if (failures.length === 1) throw failures[0];
  // The first failure rides in the message: browsers print an AggregateError's
  // message and hide `.errors`, and a consumer's console showed nothing but
  // this line while the real error was `slug is not a function` underneath.
  const first = failures[0] instanceof Error ? (failures[0] as Error).message : String(failures[0]);
  throw new AggregateError(
    failures,
    `react-fgr: ${failures.length} effects failed during one flush; first: ${first}`,
  );
}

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
        // A write from a layout Effect re-renders synchronously in React; the
        // layout phase for the new state precedes any passive Effect.
        do {
          drainStructuralEffects();
          drainCommitPhase(pendingInsertionEffects);
          drainStructuralEffects();
          drainCommitPhase(pendingLayoutEffects);
        } while (pendingEffects.length || pendingInsertionEffects.length || pendingLayoutEffects.length);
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
      for (const callback of callbacks) {
        try {
          callback();
        } catch (thrown) {
          recordFlushFailure(thrown);
        }
      }
    } finally {
      batchDepth--;
    }
    // Callbacks may have queued more work; surface earlier failures first so a
    // nested flush's own outcome cannot mask them.
    if (flushFailures) throwFlushFailures();
    flush();
  }
  throwFlushFailures();
}

function hasPendingWork(): boolean {
  return !!(
    pendingEffects.length ||
    pendingInsertionEffects.length ||
    pendingLayoutEffects.length ||
    pendingPassiveEffects.length ||
    pendingPassiveDisposals.length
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
      // Hidden after it was queued: it stays dirty until its boundary reveals.
      if (node.state === DISPOSED || node.phase & HIDDEN) continue;
      try {
        updateIfNecessary(node);
      } catch (thrown) {
        recordFlushFailure(thrown);
      }
    }
  } finally {
    // A non-converging wave aborts here; unprocessed dirty nodes stay queued so
    // the next flush can still reach them.
    pendingEffects.splice(0, index);
  }
}

/**
 * Orders queued commit-phase Effects the way React's commit traversal visits
 * them: post-order over the owner tree, and within one owner its refs and
 * nested subtrees before its own Effects (a component's children complete
 * before the component's hooks). Only ancestors of queued nodes are walked.
 */
function commitOrder(queued: EffectNode[]): EffectNode[] {
  const pending = new Set<EffectNode>(queued);
  const marked = new Set<OwnerNode>();
  const roots: OwnerNode[] = [];
  for (const node of queued) {
    for (let current: OwnerNode | null = node; current && !marked.has(current); current = current.owner) {
      marked.add(current);
      // A React child may commit while its prepared parent's root is detached.
      if (!current.owner || current.ownerSlot === NO_OWNER_SLOT) {
        roots.push(current);
        break;
      }
    }
  }
  const ordered: EffectNode[] = [];
  const isOwnEffect = (node: OwnerNode) =>
    node.kind === EFFECT && (node.phase & PHASE_MASK) !== STRUCTURAL && (node.phase & PHASE_MASK) !== REF;
  const walk = (node: OwnerNode) => {
    const state = node.owned;
    if (state) {
      const own: OwnerNode[] = [];
      const step = (child: OwnerNode) => {
        if (!marked.has(child)) return;
        if (isOwnEffect(child)) own.push(child);
        else walk(child);
      };
      if (state.child) step(state.child);
      else if (state.children) for (const child of state.children) if (child) step(child);
      for (const child of own) walk(child);
    }
    if (node.kind === EFFECT && pending.has(node)) ordered.push(node);
  };
  for (const root of roots) walk(root);
  return ordered;
}

function drainCommitPhase(queue: EffectNode[]): void {
  if (!queue.length) return;
  const current = commitOrder(queue.splice(0));
  const prepared: Array<{ node: EffectNode; transition: TransitionContext }> = [];
  for (const node of current) {
    // Hidden by a boundary after it was queued: it stays DIRTY until revealed.
    if (node.phase & HIDDEN) continue;
    const transition = captureTransition(node);
    runInTransition(transition, () => {
      let update = false;
      try {
        update = needsUpdate(node);
      } catch (thrown) {
        if (node.state !== DISPOSED) node.state = CLEAN;
        if (!routeCaught(node, thrown)) recordFlushFailure(thrown);
      }
      if (!update) return;
      try {
        disposeNode(node, false);
      } catch (thrown) {
        if (!routeCaught(node, thrown)) recordFlushFailure(thrown);
      }
      prepared.push({ node, transition });
    });
  }
  for (const { node, transition } of prepared) {
    if (node.state === DISPOSED) continue;
    try {
      runInTransition(transition, () => updateNode(node, true));
    } catch (thrown) {
      recordFlushFailure(thrown);
    }
  }
}

function drainPassiveDisposals(): void {
  while (pendingPassiveDisposals.length) {
    const current = pendingPassiveDisposals.splice(0);
    for (const node of current) {
      try {
        disposeOwned(node, true);
      } catch (thrown) {
        if (!node.owner || !routeCaught(node.owner, thrown)) recordFlushFailure(thrown);
      }
    }
  }
}

/** Flushes commit-phase Effects after a renderer has attached the produced DOM. */
export function commitEffects(): void {
  flush();
}
