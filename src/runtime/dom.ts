/**
 * DOM backend for the reactive IR.
 *
 * Convention used by the compiler's emitted code: a prop or child whose value is
 * a function is a reactive accessor (except `on*` handlers and `ref`). The
 * compiler decides statically which values are accessors, so this convention is
 * never ambiguous in generated output.
 */

import {
  Accessor,
  batch,
  computed,
  createRoot,
  effect,
  getOwner,
  onCleanup,
  runWithOwner,
  signal,
  untrack,
} from "./signal.js";

export type Child = Node | string | number | boolean | null | undefined | Child[] | (() => Child);

const PROPERTIES = new Set(["value", "checked", "selected", "muted", "playbackRate", "srcObject"]);

/* ------------------------------------------------------------------ */
/* Elements                                                            */
/* ------------------------------------------------------------------ */

export function h(tag: string, props?: Record<string, any> | null, children?: Child[]): Element {
  return build(document.createElement(tag), props, children);
}

export function svg(tag: string, props?: Record<string, any> | null, children?: Child[]): Element {
  return build(document.createElementNS("http://www.w3.org/2000/svg", tag), props, children);
}

function build(el: Element, props?: Record<string, any> | null, children?: Child[]): Element {
  if (props) applyProps(el, props);
  if (children) {
    for (const child of children) {
      for (const node of materialize(child)) el.appendChild(node);
    }
    drain();
  }
  return el;
}

function applyProps(el: Element, props: Record<string, any>) {
  for (const key in props) {
    const value = props[key];
    if (key === "children" || key === "key") continue;
    if (key === "ref") {
      if (typeof value === "function") value(el);
      continue;
    }
    if (key.length > 2 && key.startsWith("on") && key[2] === key[2].toUpperCase()) {
      el.addEventListener(key.slice(2).toLowerCase(), value);
      continue;
    }
    if (typeof value === "function") effect(() => setProp(el, key, value()));
    else setProp(el, key, value);
  }
}

function setProp(el: Element, key: string, value: any) {
  if (key === "style") {
    if (value && typeof value === "object") {
      const style = (el as HTMLElement).style;
      for (const name in value) style.setProperty(hyphenate(name), String(value[name]));
    } else {
      el.setAttribute("style", value == null ? "" : String(value));
    }
    return;
  }
  if (key === "className" || key === "class") {
    el.setAttribute("class", value == null || value === false ? "" : String(value));
    return;
  }
  if (PROPERTIES.has(key)) {
    (el as any)[key] = value;
    return;
  }
  if (value == null || value === false) el.removeAttribute(key);
  else if (value === true) el.setAttribute(key, "");
  else el.setAttribute(key, String(value));
}

function hyphenate(name: string) {
  return name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
}

/* ------------------------------------------------------------------ */
/* Insertion                                                           */
/* ------------------------------------------------------------------ */

/**
 * Nested accessors reached during materialization. Each becomes its own slot
 * with its own effect, so a conditional inside a conditional does not drag its
 * parent's subtree along when it flips. Drained once the markers are in the
 * document and a parent is therefore known.
 */
let pendingSlots: Array<{ marker: Comment; fn: () => Child; owner: unknown }> = [];

function materialize(value: Child, out: Node[] = []): Node[] {
  if (value == null || value === false || value === true || value === "") return out;
  if (Array.isArray(value)) {
    for (const item of value) materialize(item, out);
    return out;
  }
  if (typeof value === "function") {
    const marker = document.createComment("");
    out.push(marker);
    pendingSlots.push({ marker, fn: value as () => Child, owner: getOwner() });
    return out;
  }
  if (typeof value === "object" && (value as Node).nodeType) {
    out.push(value as Node);
    return out;
  }
  out.push(document.createTextNode(textOf(value)));
  return out;
}

function drain() {
  let guard = 0;
  while (pendingSlots.length) {
    if (++guard > 1e4) throw new Error("react-fgr: nested slot resolution did not converge");
    const queue = pendingSlots;
    pendingSlots = [];
    for (const slot of queue) {
      const parent = slot.marker.parentNode as Element | null;
      if (!parent) throw new Error("react-fgr: a reactive slot was materialized outside any parent");
      runWithOwner(slot.owner, () => insert(parent, slot.fn, slot.marker));
    }
  }
}

function textOf(value: any) {
  return value == null || value === false || value === true ? "" : String(value);
}

export function insert(parent: Element, value: Child, marker?: Comment): void {
  if (typeof value !== "function") {
    for (const node of materialize(value)) parent.insertBefore(node, marker ?? null);
    drain();
    return;
  }

  let current: Node[] = [];
  // Registered on the enclosing owner, not on our own effect: it must fire when
  // the surrounding branch is torn down, not on every re-run of this slot.
  onCleanup(() => {
    for (const node of current) node.parentNode?.removeChild(node);
    current = [];
  });

  effect(() => {
    const next = (value as () => Child)();
    if ((typeof next === "string" || typeof next === "number") && current.length === 1 && current[0].nodeType === 3) {
      (current[0] as Text).data = textOf(next);
      return;
    }
    current = reconcile(parent, current, materialize(next), marker);
    drain();
  });
}

function reconcile(parent: Element, current: Node[], next: Node[], marker?: Comment): Node[] {
  if (current.length) {
    const keep = new Set(next);
    for (const node of current) {
      if (!keep.has(node) && node.parentNode === parent) parent.removeChild(node);
    }
  }
  let ref: Node | null = marker ?? null;
  for (let i = next.length - 1; i >= 0; i--) {
    const node = next[i];
    if (node.nextSibling !== ref || node.parentNode !== parent) parent.insertBefore(node, ref);
    ref = node;
  }
  return next;
}

/* ------------------------------------------------------------------ */
/* Control flow                                                        */
/* ------------------------------------------------------------------ */

/** Reactive branch. Re-creates content only when the condition's truthiness flips. */
export function when(cond: Accessor<any>, whenTrue: () => Child, whenFalse?: () => Child): Accessor<Child> {
  const test = computed(() => !!cond());
  return () => (test() ? untrack(whenTrue) : whenFalse ? untrack(whenFalse) : null);
}

/** Reactive multi-way branch keyed by a discriminant. */
export function match(key: Accessor<any>, cases: Record<string, () => Child>, fallback?: () => Child): Accessor<Child> {
  const selected = computed(() => String(key()));
  return () => {
    const branch = cases[selected()];
    return branch ? untrack(branch) : fallback ? untrack(fallback) : null;
  };
}

interface Row<T> {
  item: ReturnType<typeof signal<T>>;
  index: ReturnType<typeof signal<number>>;
  nodes: Node[];
  dispose: () => void;
}

/**
 * Keyed collection. A row that keeps its key keeps its DOM nodes and its
 * reactive scope: only its item and index signals are written, so an unchanged
 * row does no work and a reorder moves nodes rather than re-rendering them.
 */
export function each<T>(
  list: Accessor<T[] | null | undefined>,
  keyOf: (item: T, index: number) => unknown,
  render: (item: Accessor<T>, index: Accessor<number>) => Child,
): Accessor<Child> {
  let rows = new Map<unknown, Row<T>>();
  // Rows outlive the effect that reads the list, so they are owned by the scope
  // that created the collection. Otherwise re-reading the list would dispose
  // every surviving row's bindings before it got a chance to update.
  const owner = getOwner();
  onCleanup(() => {
    for (const row of rows.values()) row.dispose();
    rows.clear();
  });

  return () =>
    batch(() => {
      const items = list() || [];
      const nextRows = new Map<unknown, Row<T>>();
      const out: Node[] = [];

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const key = keyOf(item, i);
        if (nextRows.has(key)) throw new Error(`react-fgr: duplicate key ${String(key)} in keyed list`);
        let row = rows.get(key);
        if (row) {
          rows.delete(key);
          row.item.set(() => item);
          row.index.set(i);
        } else {
          row = runWithOwner(owner, () => createRow(item, i, render));
        }
        nextRows.set(key, row);
        for (const node of row.nodes) out.push(node);
      }

      for (const row of rows.values()) row.dispose();
      rows = nextRows;
      return out;
    });
}

function createRow<T>(item: T, index: number, render: (i: Accessor<T>, n: Accessor<number>) => Child): Row<T> {
  return createRoot((dispose) => {
    const itemSignal = signal(item);
    const indexSignal = signal(index);
    const nodes = materialize(render(itemSignal, indexSignal));
    return { item: itemSignal, index: indexSignal, nodes, dispose };
  });
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

export function render(component: () => Child, container: Element): () => void {
  return createRoot((dispose) => {
    insert(container, component);
    return () => {
      dispose();
      container.textContent = "";
    };
  });
}
