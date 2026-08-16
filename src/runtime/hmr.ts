import { getContext, setContext } from "./signal.js";

const HOT_EXPORT = Symbol.for("react-fgr.hot-export");
const HOT_ROOT = Symbol.for("react-fgr.hot-root");

interface HotEntry {
  moduleId: string;
  name: string;
  current: (...args: any[]) => any;
  proxy: (...args: any[]) => any;
  revision: number;
  listeners: Set<() => void>;
  dependents: Set<HotEntry>;
}

type HotTagged = ((...args: any[]) => any) & { [HOT_EXPORT]?: HotEntry };

const entries = new Map<string, HotEntry>();
const dirtyEntries = new Set<HotEntry>();
let activeEntry: HotEntry | null = null;
let notificationPending = false;

/**
 * Development-only stable identity for an emitted component or hook export.
 * A re-evaluated Vite module updates the implementation behind the original
 * proxy, so importers do not need to refresh to observe the new code.
 */
export function hotExport<T extends (...args: any[]) => any>(
  moduleId: string,
  name: string,
  implementation: T,
): T {
  const key = `${moduleId}:${name}`;
  const existing = entries.get(key);
  if (existing) {
    existing.current = implementation;
    dirtyEntries.add(existing);
    scheduleNotification();
    return existing.proxy as T;
  }

  let entry: HotEntry;
  const proxy = function (this: unknown, ...args: any[]) {
    const parent = activeEntry ?? contextRoot();
    if (parent && parent !== entry) entry.dependents.add(parent);

    const previous = activeEntry;
    activeEntry = entry;
    try {
      return Reflect.apply(entry.current, this, args);
    } finally {
      activeEntry = previous;
    }
  } as HotTagged;
  entry = {
    moduleId,
    name,
    current: implementation,
    proxy,
    revision: 0,
    listeners: new Set<() => void>(),
    dependents: new Set<HotEntry>(),
  };
  Object.defineProperty(proxy, HOT_EXPORT, { value: entry });
  Object.defineProperty(proxy, "name", { value: implementation.name || name, configurable: true });
  entries.set(key, entry);
  return proxy as T;
}

/** Associates descendants created by this bridge with its hot root. */
export function setHotRoot(value: unknown): void {
  const entry = hotEntry(value);
  if (entry) setContext(HOT_ROOT, entry);
}

/** Subscribe a bridge to its root and the compiled dependencies it invokes. */
export function subscribeHotExport(value: unknown, listener: () => void): () => void {
  const entry = hotEntry(value);
  if (!entry) return () => {};
  entry.listeners.add(listener);
  return () => entry.listeners.delete(listener);
}

/** Snapshot used by React.useSyncExternalStore for compiled-root replacement. */
export function hotExportRevision(value: unknown): number {
  return hotEntry(value)?.revision ?? 0;
}

/** True when an updated module can reach at least one mounted hot bridge. */
export function hotUpdateHandled(moduleId: string): boolean {
  for (const entry of entries.values()) {
    if (entry.moduleId === moduleId && isObserved(entry, new Set())) return true;
  }
  return false;
}

function hotEntry(value: unknown): HotEntry | null {
  if (typeof value !== "function") return null;
  const entry = (value as HotTagged)[HOT_EXPORT];
  return entry && typeof entry === "object" && entry.listeners instanceof Set ? entry : null;
}

function contextRoot(): HotEntry | null {
  const entry = getContext(HOT_ROOT);
  return entry && typeof entry === "object" && "listeners" in entry ? (entry as HotEntry) : null;
}

function isObserved(entry: HotEntry, seen: Set<HotEntry>): boolean {
  if (seen.has(entry)) return false;
  seen.add(entry);
  if (entry.listeners.size) return true;
  for (const dependent of entry.dependents) {
    if (isObserved(dependent, seen)) return true;
  }
  return false;
}

function scheduleNotification(): void {
  if (notificationPending) return;
  notificationPending = true;
  queueMicrotask(() => {
    notificationPending = false;

    const affected = new Set<HotEntry>();
    const collect = (entry: HotEntry) => {
      if (affected.has(entry)) return;
      affected.add(entry);
      for (const dependent of entry.dependents) collect(dependent);
    };
    for (const entry of dirtyEntries) collect(entry);
    dirtyEntries.clear();

    const listeners = new Set<() => void>();
    for (const entry of affected) {
      entry.revision++;
      for (const listener of entry.listeners) listeners.add(listener);
    }
    for (const listener of listeners) listener();
  });
}
