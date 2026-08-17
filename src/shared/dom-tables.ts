/**
 * DOM facts shared by the compiler and the runtime, so the two never disagree
 * about what a JSX prop name means once it reaches a real element.
 */

/** DOM properties that must be set on the element, never serialized as attributes. */
export const PROPERTY_PROPS: ReadonlySet<string> = new Set([
  "value", "checked", "selected", "muted", "playbackRate", "srcObject",
]);

/** Elements that never have children, in markup or in a serialized tree. */
export const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr",
]);

/** React handler names whose DOM event type is not the lowercased suffix. */
const EVENT_TYPES: Record<string, string> = {
  DoubleClick: "dblclick",
};

/**
 * Maps a React handler prop (`onClick`, `onDoubleClick`, `onClickCapture`) to
 * the DOM event type and phase it listens on. Returns null for a non-handler.
 */
export function reactEventName(prop: string): { type: string; capture: boolean } | null {
  if (prop.length < 3 || !prop.startsWith("on") || prop[2] < "A" || prop[2] > "Z") return null;
  let name = prop.slice(2);
  const capture = name.length > 7 && name.endsWith("Capture");
  if (capture) name = name.slice(0, -7);
  return { type: EVENT_TYPES[name] ?? name.toLowerCase(), capture };
}

/* ------------------------------------------------------------------ */
/* Parser normalization                                                */
/* ------------------------------------------------------------------ */

const TABLE_SECTIONS = new Set(["thead", "tbody", "tfoot"]);
const TABLE_CHILDREN = new Set(["caption", "colgroup", "thead", "tbody", "tfoot", "script", "template", "style"]);
const P_CLOSERS = new Set([
  "address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figcaption", "figure",
  "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "main", "menu", "nav",
  "ol", "p", "pre", "section", "table", "ul",
]);
const SELF_CLOSING = new Set(["a", "button", "form", "li", "dd", "dt", "option", "nobr"]);
const SCRIPT_LIKE = new Set(["script", "template", "style"]);

/**
 * True when the HTML parser would not place `child` directly under `parent`
 * as written (a `tr` straight under `table` gains a `tbody`; a `div` closes
 * an open `p`). Such a pair cannot be cloned from an `innerHTML` template
 * because the compiled child paths would address the wrong nodes.
 */
export function parserRestructures(parent: string, child: string): boolean {
  switch (parent) {
    case "table":
      return !TABLE_CHILDREN.has(child);
    case "thead":
    case "tbody":
    case "tfoot":
      return child !== "tr" && !SCRIPT_LIKE.has(child);
    case "tr":
      return child !== "td" && child !== "th" && !SCRIPT_LIKE.has(child);
    case "colgroup":
      return child !== "col" && child !== "template";
    case "p":
      return P_CLOSERS.has(child);
    case "select":
      return child !== "option" && child !== "optgroup" && child !== "hr" && !SCRIPT_LIKE.has(child);
    case "optgroup":
      return child !== "option" && !SCRIPT_LIKE.has(child);
    case "option":
      return child === "option" || child === "optgroup";
    case "dd":
    case "dt":
      return child === "dd" || child === "dt";
    default:
      return SELF_CLOSING.has(parent) && parent === child;
  }
}

/** True when the parser foster-parents non-whitespace text out of `parent`. */
export function parserFostersText(parent: string): boolean {
  return parent === "table" || parent === "tr" || parent === "colgroup" || TABLE_SECTIONS.has(parent);
}
