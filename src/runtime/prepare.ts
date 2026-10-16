/** Renderer-independent view prepared without creating DOM or publishing a graph. */
import { JSX_PROP, claimsActive, mergeProps, type SpreadSegment } from "./dom.js";
import { computed, isServerRendering, readInput, source, type Source } from "./signal.js";

export const PREPARE_COMPONENT = Symbol.for("react-fgr.prepare");
export const PREPARED_VIEW = Symbol("prepared-view");

export interface ComponentPreparation {
  setup: (props: Record<string, unknown>) => { view: () => unknown; track: () => unknown; native?: () => unknown; mount?: (host: Element) => unknown; tag?: string };
  native: boolean;
  effects: boolean;
  foreign: boolean;
  signature: string;
  dependencies: () => Function[];
}

export interface PreparedView {
  [PREPARED_VIEW]: true;
  target: unknown;
  props: Record<string, unknown>;
  children?: unknown[];
  kind: "element" | "component" | "foreign" | "provider" | "fragment" | "runtime";
}

export function preparedView(
  kind: PreparedView["kind"],
  target: unknown,
  segments: SpreadSegment[],
  children?: unknown[],
): PreparedView {
  const props: Record<string, unknown> = {};
  const merged = mergeProps(segments, true);
  for (const key of Object.keys(merged)) {
    const value = merged[key];
    props[key] = key === "ref" || key === "children" || /^on[A-Z]/.test(key) || (typeof value === "function" && (value as any)[JSX_PROP]) ? value : readInput(value);
  }
  return { [PREPARED_VIEW]: true, target, props, children, kind };
}

export function preparedEach<T>(
  list: () => T[],
  key: (item: T, index: number) => unknown,
  render: (item: Source<T>, index: Source<number>) => unknown,
): PreparedView[] {
  return list().map((item, index) => preparedView("fragment", null, [{ key: key(item, index) }], [
    render(source(item), source(index)),
  ]));
}

/** Dependencies are read lazily, so import cycles and module order do not change ownership. */
export function needsPreparation(component: Function, visited = new Set<Function>()): boolean {
  if (visited.has(component)) return false;
  visited.add(component);
  const preparation = (component as any)[PREPARE_COMPONENT] as ComponentPreparation | undefined;
  return !!preparation && (preparation.foreign || preparation.dependencies().some((child) => needsPreparation(child, visited)));
}

/** A bridge can keep a whole closure native only when no React values cross it. */
export function canMountNative(component: Function, reactEffects = false, visited = new Set<Function>()): boolean {
  if (visited.has(component)) return true;
  visited.add(component);
  const preparation = (component as any)[PREPARE_COMPONENT] as ComponentPreparation | undefined;
  return !!preparation && preparation.native && !(reactEffects && preparation.effects) && preparation.dependencies().every(child => canMountNative(child, reactEffects, visited));
}

let prepareInstance: ((component: Function, props: Record<string, unknown>) => unknown) | null = null;
export function registerComponentPreparation(prepare: NonNullable<typeof prepareInstance>): void {
  prepareInstance = prepare;
}

/** Native callers and React callers enter the same compiled instance boundary. */
export function prepareComponent(component: Function, props: Record<string, unknown>, native: () => unknown): unknown {
  return prepareInstance && !isServerRendering() && !claimsActive() && needsPreparation(component)
    ? prepareInstance(component, props)
    : native();
}

type ArgumentPreparation = (read: () => unknown, dependencies: () => unknown[], memoized: boolean) => (() => unknown) | null;
let prepareArgument: ArgumentPreparation | null = null;
export function registerHookArgumentPreparation(prepare: ArgumentPreparation): void {
  prepareArgument = prepare;
}

/** Freeze each prepared render's value before the next hook; native graphs stay computed. */
export function prepareHookArgument<T>(read: () => T, dependencies: () => unknown[], memoized: boolean): () => T {
  const prepared = prepareArgument?.(read, dependencies, memoized);
  if (prepared) return prepared as () => T;
  let cached: { dependencies: unknown[]; value: T } | undefined;
  const result = computed(() => {
    const next = dependencies();
    if (!memoized || !cached || next.some((value, index) => value !== cached!.dependencies[index])) {
      cached = { dependencies: next, value: read() };
    }
    return cached.value;
  });
  result();
  return result;
}
