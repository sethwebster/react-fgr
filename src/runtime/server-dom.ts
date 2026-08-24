/**
 * A document for rendering without one.
 *
 * The compiled runtime talks to a small, fixed slice of the DOM: clone a parsed
 * template, walk it by `firstChild`/`nextSibling`, insert and remove nodes,
 * set attributes and text. This module implements exactly that slice over plain
 * objects, so `renderToString` can run the same compiled code the browser runs
 * — no jsdom, no DOM globals, no second renderer to keep in step.
 *
 * The HTML it parses is the compiler's own template output: well-formed, no
 * self-closing custom syntax, no scripts. It is not a general HTML parser and
 * does not try to be.
 */

import { PROPERTY_PROPS, VOID_ELEMENTS } from "../shared/dom-tables.js";

const ELEMENT = 1;
const TEXT = 3;
const COMMENT = 8;
const FRAGMENT = 11;
/** Not a DOM node type: markup passed straight through. */
const RAW = -1;

export class ServerNode {
  nodeType = TEXT;
  parentNode: ServerNode | null = null;
  children: ServerNode[] = [];
  private _data = "";

  constructor(readonly notify: () => void = () => {}) {}

  get data(): string {
    return this._data;
  }

  set data(value: string) {
    this._data = value;
    this.notify();
  }

  get childNodes(): ServerNode[] {
    return this.children;
  }

  get firstChild(): ServerNode | null {
    return this.children[0] ?? null;
  }

  get nextSibling(): ServerNode | null {
    const siblings = this.parentNode?.children;
    if (!siblings) return null;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }

  get isConnected(): boolean {
    for (let node: ServerNode | null = this; node; node = node.parentNode) {
      if (node.nodeType === FRAGMENT && node.parentNode === null) return (node as ServerFragment).root;
    }
    return false;
  }

  get textContent(): string {
    if (this.nodeType === TEXT) return this.data;
    return this.children.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    this.children = [];
    if (value) this.appendChild(new ServerText(value, this.notify));
    this.notify();
  }

  insertBefore<T extends ServerNode>(node: T, marker: ServerNode | null): T {
    if (this instanceof ServerElement) this.rawHTML = null;
    const incoming = node.nodeType === FRAGMENT ? node.children.slice() : [node];
    if (node.nodeType === FRAGMENT) node.children = [];
    for (const child of incoming) child.parentNode?.remove(child);
    const at = marker ? this.children.indexOf(marker) : -1;
    this.children.splice(at === -1 ? this.children.length : at, 0, ...incoming);
    for (const child of incoming) child.parentNode = this;
    this.notify();
    return node;
  }

  appendChild<T extends ServerNode>(node: T): T {
    return this.insertBefore(node, null);
  }

  removeChild<T extends ServerNode>(node: T): T {
    this.remove(node);
    return node;
  }

  replaceChildren(...nodes: ServerNode[]): void {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    for (const node of nodes) this.appendChild(node);
    this.notify();
  }

  cloneNode(deep = false): ServerNode {
    const copy = new ServerNode(this.notify);
    copy.nodeType = this.nodeType;
    copy.data = this.data;
    if (deep) for (const child of this.children) copy.appendChild(child.cloneNode(true));
    return copy;
  }

  private remove(child: ServerNode): void {
    const at = this.children.indexOf(child);
    if (at === -1) return;
    this.children.splice(at, 1);
    child.parentNode = null;
    this.notify();
  }
}

export class ServerText extends ServerNode {
  constructor(data: string, notify?: () => void) {
    super(notify);
    this.nodeType = TEXT;
    this.data = data;
  }
  cloneNode(): ServerNode {
    return new ServerText(this.data, this.notify);
  }
}

export class ServerComment extends ServerNode {
  constructor(data: string, notify?: () => void) {
    super(notify);
    this.nodeType = COMMENT;
    this.data = data;
  }
  cloneNode(): ServerNode {
    return new ServerComment(this.data, this.notify);
  }
}

/**
 * Markup produced by something other than this renderer — a React island,
 * rendered by `react-dom/server` — carried through to the output verbatim.
 * It is not parsed: `parseHtml` handles the shapes the compiler emits, and
 * React's output is a different vocabulary. Nothing needs to walk inside it,
 * because React owns everything in there.
 */
export class ServerRaw extends ServerNode {
  constructor(public html: string, notify?: () => void) {
    super(notify);
    this.nodeType = RAW;
  }
  cloneNode(): ServerNode {
    return new ServerRaw(this.html, this.notify);
  }
}

class ServerFragment extends ServerNode {
  /** True for the fragment a render owns, so nodes inside it report as connected. */
  root = false;
  constructor(notify?: () => void) {
    super(notify);
    this.nodeType = FRAGMENT;
  }
}

/** The subset of CSSStyleDeclaration the runtime's style binding uses. */
class ServerStyle {
  properties = new Map<string, string>();
  constructor(private notify: () => void) {}
  setProperty(name: string, value: string): void {
    this.properties.set(name, value);
    this.notify();
  }
  removeProperty(name: string): void {
    this.properties.delete(name);
    this.notify();
  }
  get cssText(): string {
    return [...this.properties].map(([name, value]) => `${name}:${value}`).join(";");
  }
}

export class ServerElement extends ServerNode {
  attributes = new Map<string, string>();
  style: ServerStyle;
  properties = new Map<string, unknown>();
  eventListeners = new Map<string, { type: string; capture: boolean; handler: unknown; reactName?: string }>();
  reactProps = new Map<string, unknown>();
  reactRef: unknown;
  rawHTML: string | null = null;

  constructor(
    readonly tagName: string,
    readonly namespace: string | null = null,
    notify?: () => void,
  ) {
    super(notify);
    this.nodeType = ELEMENT;
    this.style = new ServerStyle(this.notify);
    for (const property of PROPERTY_PROPS) {
      Object.defineProperty(this, property, {
        configurable: true,
        enumerable: true,
        get: () => this.properties.get(property),
        set: (value: unknown) => {
          this.properties.set(property, value);
          this.notify();
        },
      });
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    this.notify();
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    this.notify();
  }

  /**
   * React's `defaultValue`/`defaultChecked`, reflected the way a live element
   * reflects them: a textarea's default is its text and everything else's is
   * an attribute. Stating the reflection here is what keeps serialization free
   * of a special case for it.
   */
  get defaultValue(): string {
    return this.tagName === "textarea" ? this.textContent : (this.attributes.get("value") ?? "");
  }

  set defaultValue(value: unknown) {
    const text = value == null ? "" : String(value);
    if (this.tagName === "textarea") this.textContent = text;
    else this.setAttribute("value", text);
  }

  get defaultChecked(): boolean {
    return this.attributes.has("checked");
  }

  set defaultChecked(on: unknown) {
    if (on) this.setAttribute("checked", "");
    else this.removeAttribute("checked");
  }

  // Serialized markup carries the qualified name, so the namespace itself is
  // not stored: `xlink:href` is what a parser needs to read it back.
  setAttributeNS(_namespace: string, qualified: string, value: string): void {
    this.attributes.set(qualified, value);
  }

  removeAttributeNS(_namespace: string, local: string): void {
    for (const name of this.attributes.keys()) {
      if (name === local || name.endsWith(`:${local}`)) this.attributes.delete(name);
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type: string, handler: unknown, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : !!options?.capture;
    this.setReactEvent(type, capture, handler);
  }

  removeEventListener(type: string, _handler: unknown, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : !!options?.capture;
    this.eventListeners.delete(`${type}:${capture ? 1 : 0}`);
    this.notify();
  }

  setReactEvent(type: string, capture: boolean, handler: unknown, reactName?: string): void {
    this.eventListeners.set(`${type}:${capture ? 1 : 0}`, { type, capture, handler, ...(reactName ? { reactName } : {}) });
    this.notify();
  }

  setReactRef(ref: unknown): void {
    this.reactRef = ref;
    this.notify();
  }

  setReactProp(name: string, value: unknown): void {
    this.reactProps.set(name, value);
    this.notify();
  }

  set innerHTML(html: string) {
    this.replaceChildren(...parseHtml(html, this.notify));
    this.rawHTML = html;
  }

  get content(): ServerNode {
    // `template.content`: the runtime parses into a template and clones its child.
    return this;
  }

  cloneNode(deep = false): ServerNode {
    const copy = new ServerElement(this.tagName, this.namespace, this.notify);
    copy.attributes = new Map(this.attributes);
    copy.properties = new Map(this.properties);
    copy.eventListeners = new Map(this.eventListeners);
    copy.reactProps = new Map(this.reactProps);
    copy.reactRef = this.reactRef;
    copy.rawHTML = this.rawHTML;
    for (const [name, value] of this.style.properties) copy.style.setProperty(name, value);
    if (deep) for (const child of this.children) copy.appendChild(child.cloneNode(true));
    return copy;
  }
}

/** Everything the runtime asks a `document` for. */
export const serverDocument = {
  createElement: (tag: string) => new ServerElement(tag),
  createElementNS: (namespace: string, tag: string) => new ServerElement(tag, namespace),
  createTextNode: (data: string) => new ServerText(data),
  createComment: (data: string) => new ServerComment(data),
  createDocumentFragment: () => new ServerFragment(),
  addEventListener: () => {},
  get body(): ServerElement {
    throw new Error("react-fgr: there is no document.body on the server; give <Portal> an explicit target");
  },
};

/** A persistent object-tree backend whose mutations publish a React snapshot. */
export function projectionDocument(notify: () => void) {
  return {
    createElement: (tag: string) => new ServerElement(tag, null, notify),
    createElementNS: (namespace: string, tag: string) => new ServerElement(tag, namespace, notify),
    createTextNode: (data: string) => new ServerText(data, notify),
    createComment: (data: string) => new ServerComment(data, notify),
    createDocumentFragment: () => new ServerFragment(notify),
    addEventListener: () => {},
    get body(): ServerElement {
      throw new Error("react-fgr: a projected graph has no document.body; give <Portal> an explicit target");
    },
  };
}

/** A fragment a render owns: nodes inside it report `isConnected`. */
export function serverRoot(notify?: () => void): ServerNode {
  const fragment = new ServerFragment(notify);
  fragment.root = true;
  return fragment;
}

/* ------------------------------------------------------------------ */
/* Parsing and serialization                                           */
/* ------------------------------------------------------------------ */

const TAG = /<(\/?)([a-zA-Z][-a-zA-Z0-9:]*)((?:\s+[^\s/>"'=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
const ATTRIBUTE = /([^\s/>"'=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** Parses the compiler's own template HTML into server nodes. */
export function parseHtml(html: string, notify?: () => void): ServerNode[] {
  const roots: ServerNode[] = [];
  const stack: ServerElement[] = [];
  let index = 0;
  const push = (node: ServerNode) => {
    const parent = stack[stack.length - 1];
    if (parent) parent.appendChild(node);
    else roots.push(node);
  };
  const text = (value: string) => {
    if (value) push(new ServerText(unescapeHtml(value), notify));
  };

  while (index < html.length) {
    const next = html.indexOf("<", index);
    if (next === -1) {
      text(html.slice(index));
      break;
    }
    text(html.slice(index, next));
    index = next;
    if (html.startsWith("<!--", index)) {
      const end = html.indexOf("-->", index);
      const stop = end === -1 ? html.length : end;
      push(new ServerComment(html.slice(index + 4, stop), notify));
      index = stop + 3;
      continue;
    }
    TAG.lastIndex = index;
    const match = TAG.exec(html);
    if (!match || match.index !== index) {
      // A stray `<` in text: the compiler escapes those, so this is only reached
      // by hand-written HTML.
      text("<");
      index++;
      continue;
    }
    index = TAG.lastIndex;
    const [, closing, tag, attributes, selfClosing] = match;
    if (closing) {
      const at = stack.map((element) => element.tagName).lastIndexOf(tag.toLowerCase());
      if (at !== -1) stack.length = at;
      continue;
    }
    const element = new ServerElement(tag.toLowerCase(), null, notify);
    ATTRIBUTE.lastIndex = 0;
    for (let attribute = ATTRIBUTE.exec(attributes); attribute; attribute = ATTRIBUTE.exec(attributes)) {
      element.setAttribute(attribute[1], unescapeHtml(attribute[2] ?? attribute[3] ?? attribute[4] ?? ""));
    }
    push(element);
    if (!selfClosing && !VOID_ELEMENTS.has(element.tagName)) stack.push(element);
  }
  return roots;
}

/** Serializes a rendered tree to HTML. */
export function serialize(node: ServerNode): string {
  if (node.nodeType === RAW) return (node as ServerRaw).html;
  if (node.nodeType === TEXT) return escapeText(node.data);
  if (node.nodeType === COMMENT) return `<!--${node.data}-->`;
  if (node.nodeType !== ELEMENT) return node.children.map(serialize).join("");

  const element = node as ServerElement;
  const html = element.namespace === null;
  const attributes = [...element.attributes]
    .map(([name, value]) => attribute(html ? name.toLowerCase() : name, value))
    .join("");
  // `value`, `checked` and friends are set as properties on a live element;
  // serialized markup has to carry them the way the platform reads them back:
  // a textarea's value is its text, a select's value selects an option.
  const value = (element as any).value;
  const properties = [...PROPERTY_PROPS]
    .filter((name) => name in element && !element.attributes.has(name) && !(name === "value" && SPECIAL_VALUE.has(element.tagName)))
    .map((name) => attribute(name.toLowerCase(), (element as any)[name]))
    .join("");
  const style = element.style.cssText ? ` style="${escapeAttribute(element.style.cssText)}"` : "";
  const open = `<${element.tagName}${attributes}${properties}${style}`;
  if (VOID_ELEMENTS.has(element.tagName)) return `${open}/>`;
  if (element.tagName === "textarea" && value !== undefined) return `${open}>${escapeText(String(value))}</textarea>`;
  const children = (element.tagName === "select" && value !== undefined ? selectOptions(element, value) : element.children)
    .map(serialize)
    .join("");
  return `${open}>${children}</${element.tagName}>`;
}

/** Elements whose `value` is markup, not an attribute. */
const SPECIAL_VALUE = new Set(["textarea", "select"]);

function attribute(name: string, value: unknown): string {
  if (value === false || value == null) return "";
  if (value === true || value === "") return ` ${name}=""`;
  return ` ${name}="${escapeAttribute(String(value))}"`;
}

/** A select's value marks its matching option, as the platform serializes it. */
function selectOptions(select: ServerElement, value: unknown): ServerNode[] {
  const mark = (node: ServerNode): ServerNode => {
    if (node.nodeType === ELEMENT && (node as ServerElement).tagName === "option") {
      const option = node as ServerElement;
      const own = (option as any).value ?? option.getAttribute("value");
      if (String(own) === String(value)) option.setAttribute("selected", "");
    }
    node.children.forEach(mark);
    return node;
  };
  return select.children.map(mark);
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&#x27;");
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function unescapeHtml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}
