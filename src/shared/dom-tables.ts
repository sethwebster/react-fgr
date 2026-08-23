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

/**
 * Where a submit that arrived before its Action is parked until hydration can
 * run it. The server renderer's inline script fills it during parse; the
 * runtime drains it as each form's Action attaches.
 */
export const FORM_REPLAY_QUEUE = "$$fgrFormReplay";

/** Marks the inline script, so hydration can drop one it did not execute. */
export const FORM_REPLAY_ATTR = "data-fgr-form-replay";

/**
 * The DOM attribute name for a React prop, where the two differ.
 *
 * Taken from `react-dom`'s own table so the spellings match rather than being
 * transcribed. Most entries are SVG presentation attributes, and SVG is why
 * this has to exist: an HTML attribute name is case-insensitive, so
 * `setAttribute("crossOrigin", …)` lowercases itself and nobody notices, while
 * an SVG one is case-sensitive and `strokeWidth="2"` is simply not an attribute
 * SVG knows. The stroke does not render and nothing is thrown.
 *
 * `className`, `defaultValue` and `defaultChecked` are React's own names rather
 * than SVG's, and are folded in here so one table answers the question.
 */
export const ATTRIBUTE_NAMES: Readonly<Record<string, string>> = {
  className: "class",
  defaultValue: "value",
  defaultChecked: "checked",
  accentHeight: "accent-height",
  acceptCharset: "accept-charset",
  alignmentBaseline: "alignment-baseline",
  arabicForm: "arabic-form",
  baselineShift: "baseline-shift",
  capHeight: "cap-height",
  clipPath: "clip-path",
  clipRule: "clip-rule",
  colorInterpolation: "color-interpolation",
  colorInterpolationFilters: "color-interpolation-filters",
  colorProfile: "color-profile",
  colorRendering: "color-rendering",
  crossOrigin: "crossorigin",
  dominantBaseline: "dominant-baseline",
  enableBackground: "enable-background",
  fillOpacity: "fill-opacity",
  fillRule: "fill-rule",
  floodColor: "flood-color",
  floodOpacity: "flood-opacity",
  fontFamily: "font-family",
  fontSize: "font-size",
  fontSizeAdjust: "font-size-adjust",
  fontStretch: "font-stretch",
  fontStyle: "font-style",
  fontVariant: "font-variant",
  fontWeight: "font-weight",
  glyphName: "glyph-name",
  glyphOrientationHorizontal: "glyph-orientation-horizontal",
  glyphOrientationVertical: "glyph-orientation-vertical",
  horizAdvX: "horiz-adv-x",
  horizOriginX: "horiz-origin-x",
  htmlFor: "for",
  httpEquiv: "http-equiv",
  imageRendering: "image-rendering",
  letterSpacing: "letter-spacing",
  lightingColor: "lighting-color",
  markerEnd: "marker-end",
  markerMid: "marker-mid",
  markerStart: "marker-start",
  overlinePosition: "overline-position",
  overlineThickness: "overline-thickness",
  paintOrder: "paint-order",
  pointerEvents: "pointer-events",
  renderingIntent: "rendering-intent",
  shapeRendering: "shape-rendering",
  stopColor: "stop-color",
  stopOpacity: "stop-opacity",
  strikethroughPosition: "strikethrough-position",
  strikethroughThickness: "strikethrough-thickness",
  strokeDasharray: "stroke-dasharray",
  strokeDashoffset: "stroke-dashoffset",
  strokeLinecap: "stroke-linecap",
  strokeLinejoin: "stroke-linejoin",
  strokeMiterlimit: "stroke-miterlimit",
  strokeOpacity: "stroke-opacity",
  strokeWidth: "stroke-width",
  textAnchor: "text-anchor",
  textDecoration: "text-decoration",
  textRendering: "text-rendering",
  transformOrigin: "transform-origin",
  underlinePosition: "underline-position",
  underlineThickness: "underline-thickness",
  unicodeBidi: "unicode-bidi",
  unicodeRange: "unicode-range",
  unitsPerEm: "units-per-em",
  vAlphabetic: "v-alphabetic",
  vHanging: "v-hanging",
  vIdeographic: "v-ideographic",
  vMathematical: "v-mathematical",
  vectorEffect: "vector-effect",
  vertAdvY: "vert-adv-y",
  vertOriginX: "vert-origin-x",
  vertOriginY: "vert-origin-y",
  wordSpacing: "word-spacing",
  writingMode: "writing-mode",
  xHeight: "x-height",
  xlinkActuate: "xlink:actuate",
  xlinkArcrole: "xlink:arcrole",
  xlinkHref: "xlink:href",
  xlinkRole: "xlink:role",
  xlinkShow: "xlink:show",
  xlinkTitle: "xlink:title",
  xlinkType: "xlink:type",
  xmlBase: "xml:base",
  xmlLang: "xml:lang",
  xmlSpace: "xml:space",
  xmlnsXlink: "xmlns:xlink",
};

/**
 * Props React gives meaning to and never writes as an attribute.
 *
 * Without this they reach the DOM as themselves, which is wrong twice: the
 * markup carries an attribute React never emits, so it cannot match React's
 * server output, and whatever the prop was supposed to do does not happen.
 * `suppressHydrationWarning` was the clearest case — rendered *and* ignored.
 *
 * `dangerouslySetInnerHTML` is not here because it is not dropped; it is
 * handled, and handling it is the point. `children`, `key` and `ref` never
 * reach this path.
 */
/**
 * Style properties whose number needs no unit. Every other numeric value gets
 * `px`, which is what React does and what the CSS parser requires: in standards
 * mode `margin-top: 4` is invalid and simply does not apply, so leaving the
 * number bare is not a shorthand, it is a dropped declaration.
 *
 * Taken from `react-dom`'s own list rather than transcribed, vendor prefixes
 * included.
 */
export const UNITLESS_STYLE_PROPERTIES: ReadonlySet<string> = new Set([
  "animationIterationCount", "aspectRatio", "borderImageOutset", "borderImageSlice", "borderImageWidth", "boxFlex",
  "boxFlexGroup", "boxOrdinalGroup", "columnCount", "columns", "flex", "flexGrow",
  "flexPositive", "flexShrink", "flexNegative", "flexOrder", "gridArea", "gridRow",
  "gridRowEnd", "gridRowSpan", "gridRowStart", "gridColumn", "gridColumnEnd", "gridColumnSpan",
  "gridColumnStart", "fontWeight", "lineClamp", "lineHeight", "opacity", "order",
  "orphans", "scale", "tabSize", "widows", "zIndex", "zoom",
  "fillOpacity", "floodOpacity", "stopOpacity", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit",
  "strokeOpacity", "strokeWidth", "MozAnimationIterationCount", "MozBoxFlex", "MozBoxFlexGroup", "MozLineClamp",
  "msAnimationIterationCount", "msFlex", "msZoom", "msFlexGrow", "msFlexNegative", "msFlexOrder",
  "msFlexPositive", "msFlexShrink", "msGridColumn", "msGridColumnSpan", "msGridRow", "msGridRowSpan",
  "WebkitAnimationIterationCount", "WebkitBoxFlex", "WebKitBoxFlexGroup", "WebkitBoxOrdinalGroup", "WebkitColumnCount", "WebkitColumns",
  "WebkitFlex", "WebkitFlexGrow", "WebkitFlexPositive", "WebkitFlexShrink", "WebkitLineClamp",
]);

/**
 * The CSS text for a style value. A number becomes `4px` unless the property
 * takes a bare number, the value is zero, or the property is a custom one —
 * `--gap: 4` is whatever the author's own `var()` makes of it, not a length.
 */
export function cssValue(property: string, value: unknown): string {
  if (
    typeof value !== "number" ||
    value === 0 ||
    property.startsWith("--") ||
    UNITLESS_STYLE_PROPERTIES.has(property)
  ) {
    return String(value);
  }
  return `${value}px`;
}

/**
 * How `suppressHydrationWarning` reaches hydration. The compiler writes it into
 * the template string; `template()` records which prototype elements carry it
 * and strips it before anything is cloned or serialized, so it appears in
 * neither the server's markup nor the client's DOM.
 */
export const SUPPRESS_HYDRATION_ATTR = "data-fgr-suppress-hydration";

export const RESERVED_PROPS: ReadonlySet<string> = new Set([
  "suppressHydrationWarning",
  "suppressContentEditableWarning",
  // React refuses `innerHTML` outright: the escape hatch is spelled
  // `dangerouslySetInnerHTML` so that writing raw HTML is deliberate.
  "innerHTML",
]);

/**
 * Attributes React writes as the literal string "true" or "false" rather than
 * as a boolean attribute, because for these the absence of the attribute and
 * the value `false` mean different things: `contentEditable={false}` must say
 * so, where a missing `contenteditable` inherits from the parent.
 */
export const ENUMERATED_ATTRIBUTES: ReadonlySet<string> = new Set([
  "contentEditable", "spellCheck", "draggable",
  "autoReverse", "externalResourcesRequired", "focusable", "preserveAlpha",
]);

/**
 * Attributes a boolean belongs to, written as `name=""` when true and dropped
 * when false. React writes no other boolean-valued prop at all: an unknown
 * name with a boolean value is dropped, on the reasoning that `foo={true}` was
 * meant as a flag and `foo=""` is a string the DOM would report as truthy
 * either way. `data-` and `aria-` are the exception and take "true"/"false".
 */
export const BOOLEAN_ATTRIBUTES: ReadonlySet<string> = new Set([
  "allowFullScreen", "async", "autoFocus", "autoPlay", "capture", "controls",
  "default", "defer", "disabled", "disablePictureInPicture",
  "disableRemotePlayback", "download", "formNoValidate", "hidden", "inert",
  "itemScope", "loop", "multiple", "noModule", "noValidate", "open",
  "playsInline", "readOnly", "required", "reversed", "scoped", "seamless",
  // React's spelling of the initial `checked` attribute, and boolean the same
  // way. Without it here `defaultChecked={true}` wrote nothing at all.
  "defaultChecked",
]);

/**
 * React's names for an element's *initial* value. These are attributes, not
 * properties: `form.reset()` restores what the markup said, so writing the
 * property instead leaves a reset field empty.
 */
export const DEFAULT_PROPS: ReadonlySet<string> = new Set(["defaultValue", "defaultChecked"]);

/** The attribute name to write for a React prop. */
export function attributeName(prop: string): string {
  return ATTRIBUTE_NAMES[prop] ?? prop;
}

/** Namespace a prefixed attribute belongs to, or null for an ordinary one. */
const NAMESPACES: Readonly<Record<string, string>> = {
  xlink: "http://www.w3.org/1999/xlink",
  xml: "http://www.w3.org/XML/1998/namespace",
  xmlns: "http://www.w3.org/2000/xmlns/",
};

export function attributeNamespace(name: string): string | null {
  const colon = name.indexOf(":");
  return colon === -1 ? null : (NAMESPACES[name.slice(0, colon)] ?? null);
}

export function isEventAttributeName(name: string): boolean {
  return name.length > 2 && (name[0] === "o" || name[0] === "O") && (name[1] === "n" || name[1] === "N");
}

/**
 * Events that bubble reliably and are safe to delegate to the document — the
 * same strategy React uses at its root. Shared because both the compiler (a
 * statically known handler prop) and the runtime (a handler arriving through a
 * JSX spread) make the delegate-or-listen decision.
 */
export const DELEGATABLE_EVENTS: ReadonlySet<string> = new Set([
  "click", "dblclick", "mousedown", "mouseup", "input", "change",
  "keydown", "keyup", "keypress", "pointerdown", "pointerup", "touchstart", "touchend",
]);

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
