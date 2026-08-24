// @vitest-environment node
import { describe, expect, it } from "vitest";
import { canonicalManifestSet, canonicalServerHtml, canonicalServerStructure } from "./canonical-artifacts.js";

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

  it("normalizes only Next's per-request bootstrap identity inside raw scripts", () => {
    const first = '<script id="_R_">self.__next_r="V4iZPt61rYLURgryTQSnG"</script><script>self.__next_f.push("V4iZPt61rYLURgryTQSnG");keep-me</script>';
    const second = '<script id="_R_">self.__next_r="Eg-1O8uV2OijY2X5cH94n"</script><script>self.__next_f.push("Eg-1O8uV2OijY2X5cH94n");keep-me</script>';
    expect(canonicalServerHtml(first)).toBe(canonicalServerHtml(second));
    expect(canonicalServerHtml(first)).toContain('self.__next_r=\\"<request-id>\\"');
    expect(canonicalServerHtml(first)).toContain("keep-me");
  });

  it("normalizes Next asset attributes after parsing without rewriting text or arbitrary scripts", () => {
    const first = '<script src="/_next/static/chunks/node_modules__pnpm_11.js?v=1"></script><p>/_next/static/chunks/visible.js</p><script>self.x="/_next/static/chunks/raw-11.js"</script>';
    const second = "<script src=/_next/static/chunks/node_modules__pnpm_0r.js?v=2></script><p>/_next/static/chunks/changed.js</p><script>self.x=\"/_next/static/chunks/raw-0r.js\"</script>";
    const normalized = canonicalServerHtml(first);
    expect(normalized).toContain("/_next/static/chunks/<asset.js>");
    expect(normalized).toContain("/_next/static/chunks/visible.js");
    expect(normalized).toContain("/_next/static/chunks/raw-11.js");
    expect(canonicalServerHtml(first)).not.toBe(canonicalServerHtml(second));
  });

  it("creates a cross-build structural digest without hiding authored DOM changes", () => {
    const first = '<head><style>.build-a{}</style></head><main class="stable"><!--$--><h1 data-proof="1">hello</h1><script>self.__next_f.push("build-a")</script></main>';
    const second = '<head><style>.build-b{}</style></head><main class="stable"><!--$--><h1 data-proof="1">hello</h1><script>self.__next_f.push("build-b")</script></main>';
    expect(canonicalServerStructure(first)).toBe(canonicalServerStructure(second));
    expect(canonicalServerStructure(second.replace("hello", "changed"))).not.toBe(canonicalServerStructure(first));
    expect(canonicalServerStructure(second.replace('class="stable"', 'class="changed"'))).not.toBe(canonicalServerStructure(first));
    expect(canonicalServerStructure(second.replaceAll("h1", "h2"))).not.toBe(canonicalServerStructure(first));
    expect(canonicalServerStructure(second.replace('data-proof="1"', 'data-proof="2"'))).not.toBe(canonicalServerStructure(first));
    expect(canonicalServerStructure(second.replace("<!--$-->", "<!--$?-->"))).not.toBe(canonicalServerStructure(first));
    expect(canonicalServerHtml(first)).not.toBe(canonicalServerHtml(second));
  });

  it("does not leave script normalization active after a self-closing script", () => {
    const html = '<script/><p>self.__next_r="V4iZPt61rYLURgryTQSnG"</p>';
    expect(canonicalServerHtml(html)).toContain('self.__next_r=\\"V4iZPt61rYLURgryTQSnG\\"');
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
