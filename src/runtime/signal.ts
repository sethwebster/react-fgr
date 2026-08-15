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

interface Node<T = unknown> {
  value: T;
  fn: (() => T) | null;
  state: number;
  isEffect: boolean;
  sources: Set<Node> | null;
  observers: Set<Node> | null;
  cleanups: Array<() => void> | null;
  owner: Node | null;
  children: Node[] | null;
  equals: (a: any, b: any) => boolean;
  /** Dynamic scope entries (context) visible to this node's subtree. */
  contexts: Map<symbol, unknown> | null;
  /** Boundary handler for values thrown by effects in this subtree. */
  catcher: ((value: unknown) => boolean) | null;
  name?: string;
}

let listener: Node | null = null;
let owner: Node | null = null;
let batchDepth = 0;
let pendingEffects: Node[] = [];

/** Instrumentation: counts every computed/effect body execution. Tests use this. */
export const stats = { computations: 0, effects: 0, writes: 0 };

function makeNode<T>(value: T, fn: (() => T) | null, isEffect: boolean): Node<T> {
  return {
    value,
    fn,
    state: fn ? DIRTY : CLEAN,
    isEffect,
    sources: null,
    observers: null,
    cleanups: null,
    owner,
    children: null,
    equals: Object.is,
    contexts: null,
    catcher: null,
  };
}

function adopt(node: Node) {
  if (!node.owner) return;
  (node.owner.children ||= []).push(node);
}

/* ------------------------------------------------------------------ */
/* Primitives                                                          */
/* ------------------------------------------------------------------ */

export function signal<T>(initial: T, options?: { equals?: false | ((a: T, b: T) => boolean) }): Signal<T> {
  const node = makeNode(initial, null, false);
  if (options && options.equals !== undefined) {
    node.equals = options.equals === false ? () => false : options.equals;
  }
  const read = (() => readNode(node)) as Signal<T>;
  read.set = (next) => {
    const value = typeof next === "function" ? (next as (p: T) => T)(node.value) : next;
    writeNode(node, value);
  };
  read.peek = () => node.value;
  return read;
}

export function computed<T>(fn: () => T, options?: { equals?: false | ((a: T, b: T) => boolean) }): Accessor<T> {
  const node = makeNode(undefined as T, fn, false);
  if (options && options.equals !== undefined) {
    node.equals = options.equals === false ? () => false : options.equals;
  }
  adopt(node);
  return () => readNode(node);
}

export function effect(fn: () => unknown): () => void {
  const node = makeNode(undefined as unknown, fn, true);
  adopt(node);
  updateNode(node);
  return () => disposeNode(node, true);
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
  const prev = listener;
  listener = null;
  try {
    return fn();
  } finally {
    listener = prev;
  }
}

export function onCleanup(fn: () => void): void {
  if (owner) (owner.cleanups ||= []).push(fn);
}

export function createRoot<T>(fn: (dispose: () => void) => T): T {
  const node = makeNode(undefined as unknown, null, false);
  adopt(node);
  const prevOwner = owner;
  const prevListener = listener;
  owner = node;
  listener = null;
  try {
    return fn(() => disposeNode(node, true));
  } finally {
    owner = prevOwner;
    listener = prevListener;
  }
}

export function getOwner(): unknown {
  return owner;
}

/**
 * Runs `fn` under a fresh owner node parented to the current owner. The node is
 * disposed with its parent, and carries the dynamic scope (context entries,
 * boundary catchers) for everything created inside.
 */
export function scope<T>(fn: () => T): T {
  const node = makeNode(undefined as unknown, null, false);
  adopt(node);
  const prevOwner = owner;
  owner = node;
  try {
    return fn();
  } finally {
    owner = prevOwner;
  }
}

/** Sets a context entry on the current owner; visible to the subtree. */
export function setContext(key: symbol, value: unknown): void {
  if (!owner) return;
  (owner.contexts ||= new Map()).set(key, value);
}

/** Reads the nearest context entry up the owner chain. */
export function getContext(key: symbol): unknown {
  for (let node = owner; node; node = node.owner) {
    if (node.contexts?.has(key)) return node.contexts.get(key);
  }
  return undefined;
}

/**
 * Registers a boundary on the current owner. When an effect in this subtree
 * throws, the value is offered up the owner chain; a catcher returning true
 * absorbs it (Suspense takes thenables, error boundaries take errors).
 */
export function setCatcher(fn: (value: unknown) => boolean): void {
  if (owner) owner.catcher = fn;
}

function routeCaught(node: Node, value: unknown): boolean {
  for (let current: Node | null = node; current; current = current.owner) {
    if (current.catcher && current.catcher(value)) return true;
  }
  return false;
}

export function runWithOwner<T>(o: unknown, fn: () => T): T {
  const prevOwner = owner;
  const prevListener = listener;
  owner = o as Node | null;
  listener = null;
  try {
    return fn();
  } finally {
    owner = prevOwner;
    listener = prevListener;
  }
}

/* ------------------------------------------------------------------ */
/* Graph mechanics                                                     */
/* ------------------------------------------------------------------ */

function readNode<T>(node: Node<T>): T {
  if (node.state === DISPOSED) return node.value;
  if (node.fn) updateIfNecessary(node);
  if (listener) {
    (listener.sources ||= new Set()).add(node);
    (node.observers ||= new Set()).add(listener);
  }
  return node.value;
}

function writeNode<T>(node: Node<T>, value: T) {
  if (node.equals(node.value, value)) return;
  stats.writes++;
  node.value = value;
  if (node.observers) {
    batchDepth++;
    try {
      for (const observer of node.observers) markStale(observer, DIRTY);
    } finally {
      batchDepth--;
    }
    flush();
  }
}

function markStale(node: Node, state: number) {
  if (node.state === DISPOSED) return;
  if (node.state >= state) return;
  const wasClean = node.state === CLEAN;
  node.state = state;
  if (node.isEffect) {
    if (wasClean) pendingEffects.push(node);
    return;
  }
  if (wasClean && node.observers) {
    for (const observer of node.observers) markStale(observer, CHECK);
  }
}

function updateIfNecessary(node: Node) {
  if (node.state === CLEAN || node.state === DISPOSED) return;
  if (node.state === CHECK && node.sources) {
    for (const source of node.sources) {
      if (source.fn) updateIfNecessary(source as Node);
      // A source's update may have promoted us to DIRTY.
      if ((node.state as number) === DIRTY) break;
    }
  }
  if (node.state === DIRTY) updateNode(node);
  else node.state = CLEAN;
}

function updateNode(node: Node) {
  if (node.state === DISPOSED) return;
  disposeNode(node, false);

  const prevListener = listener;
  const prevOwner = owner;
  listener = node;
  owner = node;
  node.state = CLEAN;

  try {
    if (node.isEffect) stats.effects++;
    else stats.computations++;
    const next = node.fn!();
    if (node.isEffect) {
      if (typeof next === "function") (node.cleanups ||= []).push(next as () => void);
    } else if (!node.equals(node.value, next)) {
      node.value = next;
      if (node.observers) for (const observer of node.observers) markStale(observer, DIRTY);
    }
  } catch (thrown) {
    // Effects are execution roots: nothing above them on the stack will catch.
    // Offer the value to the nearest boundary; computeds rethrow to their reader.
    if (!node.isEffect || !routeCaught(node, thrown)) throw thrown;
  } finally {
    listener = prevListener;
    owner = prevOwner;
  }
}

/** Tears down a node's children, cleanups and source links. `final` also unlinks observers. */
function disposeNode(node: Node, final: boolean) {
  if (node.children) {
    for (const child of node.children) disposeNode(child, true);
    node.children = null;
  }
  if (node.cleanups) {
    const cleanups = node.cleanups;
    node.cleanups = null;
    for (let i = cleanups.length - 1; i >= 0; i--) cleanups[i]();
  }
  if (node.sources) {
    for (const source of node.sources) source.observers?.delete(node);
    node.sources.clear();
  }
  if (final) {
    if (node.observers) {
      for (const observer of node.observers) observer.sources?.delete(node);
      node.observers = null;
    }
    node.state = DISPOSED;
    node.fn = null;
  }
}

/**
 * Runs before each effect flush. The React compatibility layer registers one
 * that lets React commit pending synchronous work first, so a hook island
 * woken by the same external notification publishes *before* our effects
 * observe — two readers of one store never disagree within a flush.
 */
let beforeFlush: (() => void) | null = null;
let flushing = false;

export function setBeforeFlush(fn: (() => void) | null): void {
  beforeFlush = fn;
}

/**
 * Holds effect flushing while an external renderer (React) is mid-commit:
 * writes made during its render publish immediately, but our effects observe
 * only once the whole commit has landed — every hook island in that commit
 * agrees before any consumer runs. Releasing the last hold flushes.
 */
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

function flush() {
  if (batchDepth > 0 || flushing || holds > 0) return;
  if (beforeFlush && pendingEffects.length) {
    flushing = true;
    try {
      beforeFlush();
    } finally {
      flushing = false;
    }
  }
  // Effects may schedule further effects; drain until stable.
  let guard = 0;
  while (pendingEffects.length) {
    if (++guard > 1e5) throw new Error("react-fgr: effect flush did not converge (cyclic write?)");
    const queue = pendingEffects;
    pendingEffects = [];
    batchDepth++;
    try {
      for (const node of queue) if (node.state !== DISPOSED) updateIfNecessary(node);
    } finally {
      batchDepth--;
    }
  }
}
