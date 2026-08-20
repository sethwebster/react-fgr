/**
 * DOM facts shared by the compiler and the runtime, so the two never disagree
 * about what a JSX prop name means once it reaches a real element.
 */

/** DOM properties that must be set on the element, never serialized as attributes. */
export const PROPERTY_PROPS: ReadonlySet<string> = new Set([
  "value", "checked", "selected", "muted", "playbackRate", "srcObject",
]);

/**
 * Attributes whose value is a URL the browser may navigate or execute. React
 * blocks a `javascript:` payload in each of them; compiled output has to do the
 * same, or source that was safe under React becomes an injection point after
 * compilation.
 */
export const URL_ATTRIBUTES: ReadonlySet<string> = new Set([
  "src", "href", "action", "formAction", "formaction", "xlinkHref", "xlink:href",
]);

/** React's own detection, including the control characters and entities browsers tolerate. */
const JAVASCRIPT_PROTOCOL =
  /^[\u0000-\u001F ]*j[\r\n\t]*a[\r\n\t]*v[\r\n\t]*a[\r\n\t]*s[\r\n\t]*c[\r\n\t]*r[\r\n\t]*i[\r\n\t]*p[\r\n\t]*t[\r\n\t]*:/i;

/** What a blocked URL becomes: inert, and it says who blocked it. */
export const BLOCKED_URL =
  "javascript:throw new Error('react-fgr has blocked a javascript: URL as a security precaution.')";

/** The value to write for `name`, with a script-bearing URL neutralized. */
export function sanitizeUrlAttribute(name: string, value: string): string {
  return URL_ATTRIBUTES.has(name) && JAVASCRIPT_PROTOCOL.test(value) ? BLOCKED_URL : value;
}

/**
 * A name that looks like an event handler but is not one this compiler routes
 * (`onclick`, `OnClick`, `ONCLICK`). React refuses to write these as
 * attributes — writing them would turn a string prop into executable script —
 * and so does this. Real handlers are matched by `reactEventName` first.
 */
/**
 * What a `<form action={fn}>` carries in its markup until its Action is
 * attached. React writes an equivalent sentinel for the same reason: without
 * one, a submit before hydration navigates the browser to the current URL and
 * loses the page. It is inert either way, and throws rather than doing so
 * quietly. React's own is also a `javascript:` URL.
 */
export const FORM_ACTION_SENTINEL =
  "javascript:throw new Error('react-fgr: this form was submitted before its Action was attached.')";

export function isEventAttributeName(name: string): boolean {
  return name.length > 2 && (name[0] === "o" || name[0] === "O") && (name[1] === "n" || name[1] === "N");
}

/** Elements that never have children, in markup or in a serialized tree. */
export const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr",
]);

/** React handler names whose DOM event type is not the lowercased suffix. */
const EVENT_TYPES: Record<string, string> = {
  DoubleClick: "dblclick",
  // Real event names that end in "Capture". Without an entry each one is read
  // as a capture-phase handler for an event that does not exist, so
  // `onGotPointerCapture` listened for `gotpointer` and never fired.
  GotPointerCapture: "gotpointercapture",
  LostPointerCapture: "lostpointercapture",
};

/**
 * Maps a React handler prop (`onClick`, `onDoubleClick`, `onClickCapture`) to
 * the DOM event type and phase it listens on. Returns null for a non-handler.
 */
export function reactEventName(prop: string): { type: string; capture: boolean } | null {
  if (prop.length < 3 || !prop.startsWith("on") || prop[2] < "A" || prop[2] > "Z") return null;
  let name = prop.slice(2);
  // A name that *is* an event ending in "Capture" is matched whole, before the
  // suffix could be mistaken for the phase. Its capture-phase form doubles the
  // suffix, `onGotPointerCaptureCapture`, and falls through to the strip below.
  if (EVENT_TYPES[name]) return { type: EVENT_TYPES[name], capture: false };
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
