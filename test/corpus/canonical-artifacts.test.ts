// @vitest-environment node
import { describe, expect, it } from "vitest";
import { canonicalManifestSet, canonicalServerHtml } from "./canonical-artifacts.js";

describe("canonical server HTML", () => {
  it("normalizes attribute order and quoting while preserving structural markers", () => {
    const left = `<main b='2' a=1 disabled><!--$?--><fgr-slot><!--&--><span>wait</span><!--/&--></fgr-slot><!--/$--><!----></main>`;
    const right = `<main disabled a="1" b=2><!--$?--><fgr-slot><!--&--><span>wait</span><!--/&--></fgr-slot><!--/$--><!----></main>`;
    expect(canonicalServerHtml(left)).toBe(canonicalServerHtml(right));
    expect(JSON.parse(canonicalServerHtml(left)).tokens).toEqual([
      {
        type: "start",
        name: "main",
        attributes: [
          { name: "a", value: "1" },
          { name: "b", value: "2" },
          { name: "disabled", value: null },
        ],
        selfClosing: false,
      },
      { type: "suspense", marker: "$?" },
      { type: "start", name: "fgr-slot", attributes: [], selfClosing: false },
      { type: "fgr-marker", marker: "&" },
      { type: "start", name: "span", attributes: [], selfClosing: false },
      { type: "text", value: "wait" },
      { type: "end", name: "span" },
      { type: "fgr-marker", marker: "/&" },
      { type: "end", name: "fgr-slot" },
      { type: "suspense", marker: "/$" },
      { type: "fgr-marker", marker: "empty" },
      { type: "end", name: "main" },
    ]);
  });

  it("preserves marker order, meaningful whitespace, namespaces, and raw Flight scripts", () => {
    const base = `<svg viewBox="0 0 1 1"><text> a  b </text></svg><!--$--><!--$!--><!--/$--><script>self.__next_f.push([1,"<x>&"])</script>`;
    const changedMarker = base.replace("<!--$!-->", "<!--$?-->");
    const changedWhitespace = base.replace(" a  b ", " a b ");
    const changedCase = base.replace("viewBox", "viewbox");
    const changedScript = base.replace("<x>&", "<y>&");
    expect(canonicalServerHtml(changedMarker)).not.toBe(canonicalServerHtml(base));
    expect(canonicalServerHtml(changedWhitespace)).not.toBe(canonicalServerHtml(base));
    expect(canonicalServerHtml(changedCase)).not.toBe(canonicalServerHtml(base));
    expect(canonicalServerHtml(changedScript)).not.toBe(canonicalServerHtml(base));
  });

  it("fails loudly on unterminated markup and duplicate attributes", () => {
    expect(() => canonicalServerHtml(`<div title="broken></div>`)).toThrow("unterminated start tag at byte 0");
    expect(() => canonicalServerHtml(`<div a="1" a="2"></div>`)).toThrow('duplicate attribute "a" at byte 11');
    expect(() => canonicalServerHtml(`<!--open`)).toThrow("unterminated comment at byte 0");
    expect(() => canonicalServerHtml(`<div><span></div>`)).toThrow(
      'end tag "div" at byte 11 does not close "span"',
    );
    expect(() => canonicalServerHtml(`<section><p>x</p>`)).toThrow('unclosed element "section" at byte 17');
  });
});

describe("canonical current manifests", () => {
  const manifest = (root: string, reverse = false) => {
    const entries = [
      [
        `${root}/src/B.tsx`,
        {
          abi: 1,
          hooks: { useB: { shape: "object", fields: { set: "setter", value: "accessor" }, runtime: "compiled" } },
          components: { B: "native" },
        },
      ],
      ["foreign-package", { hooks: {}, components: { Widget: "bailout" } }],
    ] as const;
    return Object.fromEntries(reverse ? [...entries].reverse() : entries);
  };

  it("removes checkout roots and discovery order without changing manifest facts", () => {
    const first = canonicalManifestSet(manifest("/private/first"), "/private/first");
    const second = canonicalManifestSet(manifest("C:\\second", true), "C:\\second");
    expect(first).toBe(second);
    expect(first).toContain('"<root>/src/B.tsx"');
    expect(first).not.toContain("/private/first");
    expect(first).not.toContain("C:\\\\second");
  });

  it("preserves modes, roles, and ABI and rejects paths outside the declared root only when they claim to be local", () => {
    const parsed = JSON.parse(canonicalManifestSet(manifest("/repo"), "/repo"));
    expect(parsed.manifests["<root>/src/B.tsx"]).toEqual({
      abi: 1,
      components: { B: "native" },
      hooks: { useB: { fields: { set: "setter", value: "accessor" }, runtime: "compiled", shape: "object" } },
    });
    expect(() => canonicalManifestSet({ "/other/src/B.tsx": { hooks: {} } }, "/repo")).toThrow(
      'local manifest path "/other/src/B.tsx" is outside corpus root "/repo"',
    );
  });
});
