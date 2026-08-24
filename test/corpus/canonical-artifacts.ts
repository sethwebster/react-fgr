type AttributeToken = { name: string; value: string | null };
type HtmlToken =
  | { type: "start"; name: string; attributes: AttributeToken[]; selfClosing: boolean }
  | { type: "end"; name: string }
  | { type: "text"; value: string }
  | { type: "comment"; value: string }
  | { type: "doctype"; value: string }
  | { type: "suspense"; marker: "$" | "$?" | "$!" | "/$" }
  | { type: "fgr-marker"; marker: "empty" | "&" | "/&" };

const byCodeUnit = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
const suspenseMarkers = new Set(["$", "$?", "$!", "/$"]);
const rawTextElements = new Set(["script", "style", "textarea", "title"]);
const voidElements = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

function tagEnd(input: string, start: number): number {
  let quote: "\"" | "'" | null = null;
  for (let index = start + 1; index < input.length; index++) {
    const char = input[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "\"" || char === "'") quote = char;
    else if (char === ">") return index;
  }
  throw new Error(`unterminated start tag at byte ${start}`);
}

function parseStartTag(input: string, start: number, end: number): Extract<HtmlToken, { type: "start" }> {
  let source = input.slice(start + 1, end);
  let selfClosing = false;
  const trimmed = source.trimEnd();
  if (trimmed.endsWith("/")) {
    selfClosing = true;
    source = trimmed.slice(0, -1);
  }
  let cursor = 0;
  while (/\s/.test(source[cursor] ?? "")) cursor++;
  const nameStart = cursor;
  while (cursor < source.length && !/[\s/>]/.test(source[cursor])) cursor++;
  const name = source.slice(nameStart, cursor);
  if (!name) throw new Error(`missing tag name at byte ${start}`);

  const attributes: AttributeToken[] = [];
  const names = new Set<string>();
  while (cursor < source.length) {
    while (/\s/.test(source[cursor] ?? "")) cursor++;
    if (cursor >= source.length) break;
    const attributeStart = cursor;
    while (cursor < source.length && !/[\s=/>]/.test(source[cursor])) cursor++;
    const attributeName = source.slice(attributeStart, cursor);
    if (!attributeName) throw new Error(`malformed attribute at byte ${start + 1 + attributeStart}`);
    if (names.has(attributeName)) {
      throw new Error(`duplicate attribute "${attributeName}" at byte ${start + 1 + attributeStart}`);
    }
    names.add(attributeName);
    while (/\s/.test(source[cursor] ?? "")) cursor++;
    let value: string | null = null;
    if (source[cursor] === "=") {
      cursor++;
      while (/\s/.test(source[cursor] ?? "")) cursor++;
      const quote = source[cursor] === "\"" || source[cursor] === "'" ? source[cursor++] : null;
      const valueStart = cursor;
      if (quote) {
        while (cursor < source.length && source[cursor] !== quote) cursor++;
        if (cursor >= source.length) throw new Error(`unterminated attribute at byte ${start + 1 + attributeStart}`);
        value = source.slice(valueStart, cursor++);
      } else {
        while (cursor < source.length && !/\s/.test(source[cursor])) cursor++;
        value = source.slice(valueStart, cursor);
        if (value === "") throw new Error(`missing attribute value at byte ${start + 1 + attributeStart}`);
      }
    }
    attributes.push({ name: attributeName, value });
  }
  attributes.sort((left, right) => byCodeUnit(left.name, right.name));
  return { type: "start", name, attributes, selfClosing };
}

function tokenizeServerHtml(input: string): HtmlToken[] {
  const tokens: HtmlToken[] = [];
  const open: string[] = [];
  let cursor = 0;
  let rawText: string | null = null;
  while (cursor < input.length) {
    if (rawText) {
      const close = input.toLowerCase().indexOf(`</${rawText}`, cursor);
      if (close < 0) throw new Error(`unterminated raw-text element <${rawText}> at byte ${cursor}`);
      if (close > cursor) tokens.push({ type: "text", value: input.slice(cursor, close) });
      cursor = close;
      rawText = null;
      continue;
    }
    if (input.startsWith("<!--", cursor)) {
      const end = input.indexOf("-->", cursor + 4);
      if (end < 0) throw new Error(`unterminated comment at byte ${cursor}`);
      const value = input.slice(cursor + 4, end);
      if (suspenseMarkers.has(value)) tokens.push({ type: "suspense", marker: value as "$" | "$?" | "$!" | "/$" });
      else if (value === "") tokens.push({ type: "fgr-marker", marker: "empty" });
      else if (value === "&" || value === "/&") tokens.push({ type: "fgr-marker", marker: value });
      else tokens.push({ type: "comment", value });
      cursor = end + 3;
      continue;
    }
    if (input.slice(cursor, cursor + 9).toLowerCase() === "<!doctype") {
      const end = input.indexOf(">", cursor + 9);
      if (end < 0) throw new Error(`unterminated doctype at byte ${cursor}`);
      tokens.push({ type: "doctype", value: input.slice(cursor + 2, end).trim() });
      cursor = end + 1;
      continue;
    }
    if (input.startsWith("</", cursor)) {
      const end = input.indexOf(">", cursor + 2);
      if (end < 0) throw new Error(`unterminated end tag at byte ${cursor}`);
      const body = input.slice(cursor + 2, end).trim();
      if (!body || /\s/.test(body)) throw new Error(`malformed end tag at byte ${cursor}`);
      const expected = open.pop();
      if (expected !== body) {
        throw new Error(
          expected === undefined
            ? `unexpected end tag "${body}" at byte ${cursor}`
            : `end tag "${body}" at byte ${cursor} does not close "${expected}"`,
        );
      }
      tokens.push({ type: "end", name: body });
      cursor = end + 1;
      continue;
    }
    if (input[cursor] === "<") {
      if (input[cursor + 1] === "!") throw new Error(`unsupported declaration at byte ${cursor}`);
      const end = tagEnd(input, cursor);
      const token = parseStartTag(input, cursor, end);
      tokens.push(token);
      cursor = end + 1;
      const lowerName = token.name.toLowerCase();
      if (!token.selfClosing && !voidElements.has(lowerName)) open.push(token.name);
      if (!token.selfClosing && rawTextElements.has(lowerName)) rawText = lowerName;
      continue;
    }
    const next = input.indexOf("<", cursor);
    const end = next < 0 ? input.length : next;
    tokens.push({ type: "text", value: input.slice(cursor, end) });
    cursor = end;
  }
  if (open.length) throw new Error(`unclosed element "${open.at(-1)}" at byte ${input.length}`);
  return tokens;
}

/** Tokenizes server output without invoking an HTML parser that could repair it. */
export function canonicalServerHtml(input: string): string {
  if (typeof input !== "string") throw new Error("server HTML must be a string");
  return `${JSON.stringify({ schemaVersion: 1, tokens: tokenizeServerHtml(input) }, null, 2)}\n`;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function stableJson(value: unknown, label: string): Json {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${label} contains a non-finite number`);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, index) => stableJson(item, `${label}[${index}]`));
  if (!value || typeof value !== "object") throw new Error(`${label} contains a non-JSON value`);
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => byCodeUnit(left, right))
      .map(([key, item]) => [key, stableJson(item, `${label}.${key}`)]),
  ) as { [key: string]: Json };
}

function normalizedPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/$/, "");
}

function absolutePath(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:\//.test(path);
}

/** Canonicalizes the current package/module manifest shape; ownership plans wait for Phase 1. */
export function canonicalManifestSet(input: unknown, corpusRoot: string): string {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("manifest set must be an object");
  if (typeof corpusRoot !== "string" || corpusRoot.trim() === "") throw new Error("corpus root must be a non-blank path");
  const root = normalizedPath(corpusRoot);
  const entries: Array<[string, Json]> = [];
  const seen = new Set<string>();
  for (const [specifier, manifest] of Object.entries(input as Record<string, unknown>)) {
    const path = normalizedPath(specifier);
    let canonical = path;
    if (absolutePath(path)) {
      if (path !== root && !path.startsWith(`${root}/`)) {
        throw new Error(`local manifest path "${specifier}" is outside corpus root "${corpusRoot}"`);
      }
      canonical = `<root>${path.slice(root.length)}`;
    }
    if (seen.has(canonical)) throw new Error(`manifest keys collide after path normalization at "${canonical}"`);
    seen.add(canonical);
    entries.push([canonical, stableJson(manifest, `manifest ${specifier}`)]);
  }
  entries.sort(([left], [right]) => byCodeUnit(left, right));
  return `${JSON.stringify({ schemaVersion: 1, manifests: Object.fromEntries(entries) }, null, 2)}\n`;
}
