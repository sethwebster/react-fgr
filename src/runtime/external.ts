import { createRoot, getConsumer, retainResource, getResourceSlot, untrack, type Accessor } from "./signal.js";

export type ExternalRead = "value" | "keys";
type Bind = (path: readonly string[], operation: ExternalRead) => Accessor<unknown>;
type Read = (path: readonly string[], operation: ExternalRead) => unknown;
type Method = (path: readonly string[], name: string) => (...args: any[]) => unknown;
export interface ExternalSurface {
  valueProperties?: readonly string[];
  handleProperties?: readonly string[];
  readMethods?: readonly string[];
  methods?: readonly string[];
}
interface ExternalSource {
  id: number;
  resolve?: () => ExternalSource | undefined;
  resolvedRoot?: ExternalSource;
  resolvedPath?: ExternalSource;
  bind: Bind;
  read?: Read;
  method?: Method;
  path: readonly string[];
  root?: ExternalSource;
  valueKey?: string;
  handle?: object;
  surface?: ExternalSurface;
  valueProperties?: ReadonlySet<string>;
  handleProperties?: ReadonlySet<string>;
  readMethods?: ReadonlySet<string>;
  methods?: ReadonlySet<string>;
  /** A value-property token must not reinterpret data members as native APIs. */
  valueOnly?: boolean;
}
const sources = new WeakMap<object, ExternalSource>();
const emptyPath: readonly string[] = [];
let nextSource = 0;

function uncompiledRead(): never {
  throw new Error("react-fgr external source: direct reads require compilation; use the library's handle API outside compiled code");
}
function unsupportedWrite(): never {
  throw new Error("react-fgr external source: use the library's handle API to write");
}

/** Compiler-only reference. Traversal and subscriptions belong to compiled consumers. */
function reference(source: ExternalSource): object {
  const value = new Proxy(Object.create(null), {
    get: uncompiledRead,
    ownKeys: uncompiledRead,
    has: uncompiledRead,
    getOwnPropertyDescriptor: uncompiledRead,
    set: unsupportedWrite,
    defineProperty: unsupportedWrite,
    deleteProperty: unsupportedWrite,
  });
  sources.set(value, source);
  return value;
}

/** Libraries retain their state and return owned accessors; FGR never mirrors it. */
export function createExternalSource<T extends object>(bind: Bind, read?: Read, method?: Method): T {
  return reference({ id: ++nextSource, bind, read, method, path: [] }) as T;
}

/** Associate a library's existing object with compiled reads, preserving identity. */
export function registerExternalSource<T extends object>(value: T, bind: Bind, read?: Read, method?: Method): T {
  if (sources.has(value)) throw new Error("react-fgr: external source is already registered");
  sources.set(value, { id: ++nextSource, bind, read, method, path: [], handle: value });
  return value;
}

/** Hook results can arrive after setup; resolving a handle never binds its value. */
export function externalSourceReference(readHandle: Accessor<object | undefined>, prepare: (handle: object) => void): object {
  let handle: object | undefined;
  let resolved: ExternalSource | undefined;
  const source: ExternalSource = {
    id: ++nextSource, bind: uncompiledRead, path: [],
    resolve: () => {
      const next = readHandle();
      if (next === undefined) return undefined;
      if (next !== handle) {
        untrack(() => prepare(next));
        const entry = sources.get(next);
        if (!entry) throw new Error("react-fgr: source setup did not register the returned handle");
        handle = next;
        resolved = entry;
      }
      return resolved;
    },
  };
  sources.set(source, source);
  return source;
}

/** Configured handle escapes receive the original object, never a path token. */
export function externalHandle(value: any): any {
  const source = sourceOf(value);
  return source ? nativeHandle(source, emptyPath) : value;
}

/** Compiler-inserted library policy, installed once before preparing paths. */
export function configureExternalSource(value: object, surface: ExternalSurface): void {
  const source = sources.get(value);
  if (!source) throw new Error("react-fgr: external source must be registered before configuring its surface");
  if (source.surface === surface) return;
  if (source.surface) {
    for (const field of ["valueProperties", "handleProperties", "readMethods", "methods"] as const) {
      const a = source.surface[field] ?? [], b = surface[field] ?? [];
      if (a.length !== b.length || a.some((name, i) => name !== b[i])) throw new Error("react-fgr: conflicting external source surface");
    }
    return;
  }
  source.surface = surface;
  if (surface.valueProperties?.length) source.valueProperties = new Set(surface.valueProperties);
  if (surface.handleProperties?.length) source.handleProperties = new Set(surface.handleProperties);
  if (surface.readMethods?.length) source.readMethods = new Set(surface.readMethods);
  if (surface.methods?.length) source.methods = new Set(surface.methods);
}

function sourceOf(value: any): ExternalSource | undefined {
  return value !== null && (typeof value === "object" || typeof value === "function") ? sources.get(value) : undefined;
}
function nativeHandle(source: ExternalSource, path: readonly (string | number)[]): any {
  const root = source.root || source;
  let value: any = (root.resolve ? root.resolve() : root)?.handle;
  if (!value) throw new Error("react-fgr: native handle properties require a registered original source");
  for (const key of source.path) value = value[key];
  for (const key of path) value = value[key];
  return value;
}
function handlePath(source: ExternalSource, path: readonly (string | number)[]): boolean {
  if (source.valueOnly) return false;
  const root = source.root || source;
  const first = String(source.path[0] ?? path[0]);
  if (!source.path.length && root.valueProperties?.has(first)) return false;
  return !!root.handleProperties?.has(first) || !!root.methods?.has(String(path[path.length - 1])) || !!root.readMethods?.has(String(path[path.length - 1]));
}

/** Resolve the receiver and method BEFORE evaluating arguments, as JavaScript does. */
export function externalMethod(value: any, name: string): (...args: any[]) => unknown {
  const source = sourceOf(value);
  if (source) {
    const root = source.root || source;
    if (source.valueOnly || root.handleProperties?.has(source.path[0])) {
      const receiver = source.valueOnly ? readExternal(source, emptyPath, "value") as any : nativeHandle(source, emptyPath);
      const method = receiver[name];
      return (...args) => Reflect.apply(method, receiver, args);
    }
    if (root.readMethods?.has(name)) return (...args) => {
      if (args.length) throw new Error("react-fgr external reads: configured read methods currently require zero arguments");
      return readExternal(source, emptyPath, "value");
    };
    if (root.resolve) {
      const resolved = root.resolve();
      if (!resolved) throw new Error("react-fgr: source hook has not published its handle");
      const target = pathReference(resolved, source.path);
      target.valueOnly ||= source.valueOnly;
      return externalMethod(target, name);
    }
    if (!root.method) throw new Error("react-fgr: external source does not expose handle methods");
    return root.method(source.path, name);
  }
  const method = value[name];
  return (...args) => Reflect.apply(method, value, args);
}

/** Compiler output only. Consumption returns the library value, including objects. */
export function bindExternal(value: object, path: readonly string[], operation: ExternalRead = "value"): Accessor<unknown> {
  const source = sources.get(value);
  if (!source) throw new Error("react-fgr: external source was not registered with createExternalSource");
  // Preparation owns no binding. Each consuming computation retains its own
  // resource, and imperative reads use the source's untracked reader.
  const descriptor = pathReference(source, path);
  const key = JSON.stringify([source.id, operation, descriptor.path]);
  return () => readExternal(descriptor, emptyPath, operation, key);
}

interface Binding {
  root: ExternalSource;
  path: readonly string[];
  operation: ExternalRead;
  read: Accessor<unknown>;
}

function createBinding(source: ExternalSource, path: readonly string[], operation: ExternalRead): Binding {
  const fullPath = source.path.concat(path);
  const root = source.root || source;
  return { root, path: fullPath, operation, read: root.bind(fullPath, operation) };
}

function sameBinding(binding: Binding, source: ExternalSource, path: readonly string[], operation: ExternalRead): boolean {
  if (binding?.root !== (source.root || source) || binding.operation !== operation ||
      binding.path.length !== source.path.length + path.length) return false;
  for (let i = 0; i < source.path.length; i++) if (binding.path[i] !== source.path[i]) return false;
  for (let i = 0; i < path.length; i++) if (binding.path[source.path.length + i] !== path[i]) return false;
  return true;
}

/** Compiler-only path token. Constructing or extending one never binds state. */
function pathReference(source: ExternalSource, path: readonly (string | number)[]): ExternalSource {
  const keys = path.map((key) => {
    if (typeof key !== "string" && typeof key !== "number") {
      throw new Error("react-fgr external reads: dynamic keys must be strings or numbers");
    }
    return String(key);
  });
  const root = source.root || source;
  const alias = !source.valueOnly && !source.path.length && root.valueProperties?.has(keys[0]);
  const reference: ExternalSource = { id: source.id, bind: source.bind, root, path: source.path.length ? source.path.concat(keys) : alias ? keys.slice(1) : keys, valueOnly: source.valueOnly || alias || undefined };
  if (!reference.path.length && !reference.valueOnly && root.valueProperties) reference.valueProperties = root.valueProperties;
  sources.set(reference, reference);
  return reference;
}

/** A static path can cross props and aliases without creating an adapter binding. */
export function externalReference(value: object, path: readonly string[]): Accessor<object> & { read: Accessor<unknown> } {
  const source = sources.get(value);
  if (!source) throw new Error("react-fgr: external source was not registered with createExternalSource");
  const descriptor = pathReference(source, path);
  descriptor.valueKey = JSON.stringify([descriptor.id, "value", descriptor.path]);
  const accessor = () => descriptor;
  accessor.read = () => readExternal(descriptor, emptyPath, "value", descriptor.valueKey);
  return accessor;
}

/** Dynamic keys stay in the consuming expression's scope. */
export function externalReferenceReader(value: object): ((path: readonly (string | number)[]) => object) & {
  read(path: readonly (string | number)[]): unknown;
} {
  const source = sources.get(value);
  if (!source) throw new Error("react-fgr: external source was not registered with createExternalSource");
  const reader = (path: readonly (string | number)[]): object => pathReference(source, path);
  reader.read = (path: readonly (string | number)[]) => readExternal(source, path, "value");
  return reader;
}

/** Extend external paths; ordinary values preserve ordinary property access. */
export function externalMember(value: any, key: string | number): unknown {
  const source = sourceOf(value);
  return source ? handlePath(source, [key]) ? nativeHandle(source, [key]) : pathReference(source, [key]) : value[key];
}

/** Fuse a static suffix without materializing its intermediate references. */
export function externalPath(value: any, path: readonly string[], forward = false): any {
  const source = sourceOf(value);
  if (source) return handlePath(source, path) ? nativeHandle(source, path) : forward ? pathReference(source, path) : readExternal(source, path, "value");
  // Preserve ordinary property semantics, including an external reference
  // encountered inside an ordinary object. No extra terminal consumption.
  value = value[path[0]];
  for (let i = 1; i < path.length - 1; i++) value = externalMember(value, path[i]);
  return forward ? externalMember(value, path[path.length - 1]) : externalProperty(value, path[path.length - 1]);
}

/** Only value consumption creates an owned adapter binding. */
export function externalValue(value: any): any {
  const source = sourceOf(value);
  return source ? readExternal(source, emptyPath, "value") : value;
}

/** Reject unsupported syntax before a forwarded source becomes a snapshot. */
export function externalGuard(value: any, operation: "write" | "optional", key?: string): any {
  const source = sourceOf(value);
  if (source && key !== undefined && handlePath(source, [key]) &&
    (operation === "write" || !(source.root || source).readMethods?.has(key))) return nativeHandle(source, emptyPath);
  if (source) throw new Error(operation === "write"
    ? "react-fgr external reads: use the explicit handle API for writes"
    : "react-fgr external reads: optional paths are not supported");
  return value;
}

/** Preserve a method receiver when guarding a complete optional chain. */
export function externalInvoke(method: any, receiver: any, ...args: any[]): any {
  return Reflect.apply(method, receiver, args);
}

/** A fallback cannot select an unconsumed path without an intermediate binding. */
export function externalFallback(value: any): any {
  if (sourceOf(value)) {
    throw new Error("react-fgr external reads: bare fallback forwarding requires an explicit read method before || or ??");
  }
  return value;
}

function readExternal(source: ExternalSource, path: readonly (string | number)[], operation: ExternalRead, preparedKey?: string): unknown {
  const origin = source.root || source;
  if (origin.resolve) {
    const resolved = origin.resolve();
    if (!resolved) return operation === "keys" ? [] : undefined;
    if (source.resolvedRoot !== resolved) {
      source.resolvedRoot = resolved;
      source.resolvedPath = pathReference(resolved, source.path);
      source.resolvedPath.valueOnly ||= source.valueOnly;
      source.resolvedPath.valueKey = JSON.stringify([resolved.id, "value", source.resolvedPath.path]);
    }
    return readExternal(source.resolvedPath!, path, operation);
  }
  // Compiler-emitted paths normally contain only strings. Keep that array for
  // lookup; createBinding copies it when a new owned binding is actually needed.
  let keys = preparedKey !== undefined || path.every((key) => typeof key === "string") ? path as readonly string[] : path.map((key) => {
    if (typeof key !== "string" && typeof key !== "number") {
      throw new Error("react-fgr external reads: dynamic keys must be strings or numbers");
    }
    return String(key);
  });
  // Only root-handle descriptors carry aliases. Prepared value paths incur no
  // prefix scan and data named like an alias is never normalized a second time.
  if (source.valueProperties?.has(keys[0])) keys = keys.slice(1);
  if (getConsumer()) {
    // Scoped to this consumer and reconciled after every execution: no cache
    // accumulates paths that a changing key or branch has stopped reading.
    const retained = getResourceSlot<Binding>();
    if (retained && (preparedKey !== undefined ? retained.key === preparedKey : sameBinding(retained.value, source, keys, operation))) {
      retained.used = true;
      return retained.value.read();
    }
    const key = preparedKey !== undefined ? preparedKey : operation === "value" && !keys.length && source.valueKey !== undefined
      ? source.valueKey
      : JSON.stringify([source.id, operation, source.path.length ? source.path.concat(keys) : keys]);
    return retainResource(key, () => createBinding(source, keys, operation)).read();
  }
  // An imperative callback can have an owner without being a consumer.
  // Libraries can read synchronously without creating a graph or subscription.
  const root = source.root || source;
  if (root.read) return root.read(source.path.length ? source.path.concat(keys) : keys, operation);
  return createRoot((dispose) => {
    try { return createBinding(source, keys, operation).read(); } finally { dispose(); }
  });
}

/** Dynamic keys are evaluated in the consuming expression's lexical scope. */
export function externalReader(value: object, operation: ExternalRead = "value") {
  const source = sources.get(value);
  if (!source) throw new Error("react-fgr: external source was not registered with createExternalSource");
  return (path: readonly (string | number)[]) => readExternal(source, path, operation);
}

/** Compiled member access accepts ordinary values and forwarded external paths. */
export function externalProperty(value: any, key: string | number): unknown {
  const source = sourceOf(value);
  return source
    ? handlePath(source, [key]) ? nativeHandle(source, [key]) : readExternal(source, [key], "value")
    : value[key];
}

/** Membership reads keep the same meaning when a collection arrives via props. */
export function externalKeys(value: any): string[] {
  const source = sourceOf(value);
  return source
    ? readExternal(source, [], "keys") as string[]
    : Object.keys(value);
}
