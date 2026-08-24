/** Object-DOM adapter that lets the outer React tree own a mixed host projection. */

import * as React from "react";
import type { ReactNode } from "react";
import { ATTRIBUTE_NAMES, BOOLEAN_ATTRIBUTES } from "../shared/dom-tables.js";
import { currentDocument, insert, setDocument, withDocument, type Child } from "./dom.js";
import { ServerElement, ServerNode, projectionDocument, serverDocument, serverRoot } from "./server-dom.js";
import {
  batch,
  collectServerPending,
  createRoot,
  getContext,
  isServerRendering,
  prepareCommitEffects,
  scope,
  setContext,
  setServerRendering,
} from "./signal.js";

export interface ReactProjectionResult {
  value: ReactNode;
  pending: PromiseLike<unknown>[];
}

export interface ReactProjectionStore {
  commit: () => void;
  committed: () => boolean;
  dispose: () => void;
  getSnapshot: () => number;
  subscribe: (listener: () => void) => () => void;
  value: () => ReactNode;
}

const REACT_NODE = -2;

class ServerReactNode extends ServerNode {
  constructor(readonly value: ReactNode, notify?: () => void) {
    super(notify);
    this.nodeType = REACT_NODE;
  }

  cloneNode(): ServerNode {
    return new ServerReactNode(this.value, this.notify);
  }
}

const reactAttribute = new Map(Object.entries(ATTRIBUTE_NAMES).map(([prop, attribute]) => [attribute, prop]));
const eventNames: Record<string, string> = {
  beforeinput: "BeforeInput",
  change: "Change",
  click: "Click",
  dblclick: "DoubleClick",
  focusin: "Focus",
  focusout: "Blur",
  gotpointercapture: "GotPointerCapture",
  input: "Input",
  keydown: "KeyDown",
  keypress: "KeyPress",
  keyup: "KeyUp",
  lostpointercapture: "LostPointerCapture",
  mousedown: "MouseDown",
  mouseup: "MouseUp",
  pointerdown: "PointerDown",
  pointerup: "PointerUp",
  submit: "Submit",
  touchend: "TouchEnd",
  touchstart: "TouchStart",
};
function styleName(name: string): string {
  if (name.startsWith("--")) return name;
  const camel = name.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());
  return camel.startsWith("ms-") ? `ms${camel.slice(3)}` : camel;
}

function eventProp(type: string, capture: boolean): string {
  const name = eventNames[type] ?? type.replace(/(^|-)([a-z])/g, (_match, _dash, letter: string) => letter.toUpperCase());
  return `on${name}${capture ? "Capture" : ""}`;
}

function projectionKeys() {
  const keys = new WeakMap<ServerNode, string>();
  let next = 0;
  return (node: ServerNode): string => {
    let key = keys.get(node);
    if (!key) {
      key = `fgrp${next++}`;
      keys.set(node, key);
    }
    return key;
  };
}

function childKey(
  child: ServerNode,
  index: number,
  parentKey: string | undefined,
  keyFor: (node: ServerNode) => string,
): string {
  return child.nodeType === REACT_NODE
    ? `${parentKey ?? "root"}.slot${index}`
    : keyFor(child);
}

function projectionNode(node: ServerNode, keyFor: (node: ServerNode) => string, key?: string): ReactNode {
  if (node.nodeType === REACT_NODE) {
    const value = (node as ServerReactNode).value;
    return key !== undefined && React.isValidElement(value) && value.key == null
      ? React.cloneElement(value, { key })
      : value;
  }
  if (node.nodeType === 3) return node.data;
  if (node.nodeType === 8) return null;
  if (node.nodeType === -1) {
    throw new Error("react-fgr: raw detached markup cannot cross an outer React projection");
  }
  if (node.nodeType === 11) {
    return React.createElement(
      React.Fragment,
      key === undefined ? null : { key },
      ...node.children.map((child, index) => projectionNode(child, keyFor, childKey(child, index, key, keyFor))),
    );
  }
  const element = node as ServerElement;
  const props: Record<string, unknown> = {};
  if (key !== undefined) props.key = key;
  for (const [attribute, value] of element.attributes) {
    const name = reactAttribute.get(attribute) ?? attribute;
    props[name] = BOOLEAN_ATTRIBUTES.has(name) && value === "" ? true : value;
  }
  for (const [property, value] of element.properties) props[property] = value;
  for (const [name, value] of element.reactProps) props[name] = value;
  if (element.style.properties.size) {
    props.style = Object.fromEntries(
      [...element.style.properties].map(([name, value]) => [styleName(name), value]),
    );
  }
  for (const { type, capture, handler, reactName } of element.eventListeners.values()) {
    props[reactName ?? eventProp(type, capture)] = handler;
  }
  if (element.reactRef !== undefined) props.ref = element.reactRef;
  if (element.rawHTML !== null) {
    props.dangerouslySetInnerHTML = { __html: element.rawHTML };
    return React.createElement(element.tagName, props);
  }
  return React.createElement(
    element.tagName,
    props,
    ...element.children.map((child, index) => projectionNode(child, keyFor, childKey(child, index, key, keyFor))),
  );
}

type NodeFactory = (value: ReactNode) => ServerReactNode;
interface ProjectionContext {
  keyFor: (node: ServerNode) => string;
  node: NodeFactory;
}
const REACT_PROJECTION = Symbol("react-projection");
let activeProjection: ProjectionContext | null = null;
let projectionDepth = 0;

function withProjectionGraph<T>(projection: ProjectionContext, run: () => T): T {
  const outer = activeProjection;
  activeProjection = projection;
  projectionDepth++;
  try {
    return scope(() => {
      setContext(REACT_PROJECTION, projection);
      return run();
    });
  } finally {
    projectionDepth--;
    activeProjection = outer;
  }
}

export function isReactProjecting(): boolean {
  return projectionDepth > 0 || getContext(REACT_PROJECTION) !== undefined;
}

export function projectedReactNode(value: ReactNode): unknown {
  const projection = (getContext(REACT_PROJECTION) as ProjectionContext | undefined) ?? activeProjection;
  if (!projection) throw new Error("react-fgr: a projected React node was created outside its graph");
  return projection.node(value);
}

export function projectedDOMNode(value: unknown): ReactNode {
  const node = value as ServerNode;
  const projection = (getContext(REACT_PROJECTION) as ProjectionContext | undefined) ?? activeProjection;
  if (!projection) throw new Error("react-fgr: a projected DOM node was read outside its graph");
  return projectionNode(node, projection.keyFor, projection.keyFor(node));
}

export function renderReactProjection(view: () => unknown): ReactProjectionResult {
  const previousDocument = currentDocument();
  const wasServerRendering = isServerRendering();
  setDocument(serverDocument);
  setServerRendering(true);
  const root = serverRoot();
  const keyFor = projectionKeys();
  try {
    const rendered = collectServerPending(() =>
      withProjectionGraph(
        { keyFor, node: (value) => new ServerReactNode(value) },
        () => createRoot((dispose) => {
          batch(() => insert(root as unknown as Element, view as () => Child));
          const value = projectionNode(root, keyFor);
          dispose();
          return value;
        }),
      ),
    );
    return { value: rendered.result, pending: rendered.pending };
  } finally {
    setServerRendering(wasServerRendering);
    setDocument(previousDocument);
  }
}

export function prepareReactProjection(view: () => unknown): ReactProjectionStore {
  let revision = 0;
  const listeners = new Set<() => void>();
  const notify = () => {
    revision++;
    for (const listener of listeners) listener();
  };
  const document = projectionDocument(notify);
  const root = serverRoot(notify);
  const keyFor = projectionKeys();
  let dispose = () => {};
  const prepared = prepareCommitEffects(() =>
    withProjectionGraph(
      { keyFor, node: (value) => new ServerReactNode(value, notify) },
      () => createRoot((disposeRoot) => {
        dispose = disposeRoot;
        withDocument(document, () => batch(() => insert(root as unknown as Element, view as () => Child)));
      }),
    ),
  );
  return {
    commit: prepared.commit,
    committed: prepared.committed,
    dispose,
    getSnapshot: () => revision,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    value: () => projectionNode(root, keyFor),
  };
}
