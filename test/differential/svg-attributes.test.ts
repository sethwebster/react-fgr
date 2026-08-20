import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";
import { build } from "../harness.js";
import { renderToString } from "../../src/runtime/server.js";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * SVG presentation attributes are written in JSX the way CSS names them,
 * camelCased: `strokeWidth`, `strokeLinecap`, `xlinkHref`. The DOM attribute is
 * hyphenated or namespaced, and SVG attribute names are **case-sensitive** —
 * unlike HTML ones, where writing `crossOrigin` works because the parser
 * lowercases it. So `strokeWidth="2"` is not an attribute SVG knows: Chromium
 * computes `stroke-width` as `1px` rather than `2px`, the stroke does not
 * render, and nothing is thrown.
 *
 * Both emission paths matter. A static attribute is baked into the
 * `template()` string; a bound one goes through `setProp` at runtime. A fix to
 * one and not the other is invisible in half the cases.
 */

const attrs = (html: string, tag: string) => {
  const match = html.match(new RegExp(`<${tag}([^>]*)>`));
  return (match?.[1] ?? "")
    .trim()
    .split(/\s+(?=[a-zA-Z:-]+=)/)
    .filter(Boolean)
    .sort()
    .join(" ");
};

describe("SVG attribute names", () => {
  it("writes React's names for a static presentation attribute", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        return (
          <svg id="s" viewBox="0 0 10 10">
            <path id="p" strokeWidth={2} strokeLinecap="round" strokeDasharray="1 2" fillRule="evenodd" clipPath="url(#c)" />
          </svg>
        );
      }
      `,
      async (engine) => ({ html: attrs(engine.html, "path") }),
    );
    expect(fgr).toEqual(react);
    expect(react.html).toContain('stroke-width="2"');
    expect(react.html).toContain('stroke-linecap="round"');
    expect(react.html).toContain('fill-rule="evenodd"');
    expect(react.html).toContain('clip-path="url(#c)"');
  });

  it("writes them for a bound attribute too, which takes the other emission path", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        const [w, setW] = useState(2);
        return (
          <div>
            <button id="b" onClick={() => setW(6)}>go</button>
            <svg viewBox="0 0 10 10"><path id="p" strokeWidth={w} strokeLinejoin={w > 4 ? "bevel" : "round"} /></svg>
          </div>
        );
      }
      `,
      async (engine) => {
        const before = attrs(engine.html, "path");
        await engine.click("#b");
        return { before, after: attrs(engine.html, "path") };
      },
    );
    expect(fgr).toEqual(react);
    expect(react.before).toContain('stroke-width="2"');
    expect(react.after).toContain('stroke-width="6"');
    expect(react.after).toContain('stroke-linejoin="bevel"');
  });

  it("namespaces xlinkHref, which is not merely hyphenated", async () => {
    const { react, fgr } = await differential(
      `function App() { return <svg viewBox="0 0 10 10"><use id="u" xlinkHref="#icon" /></svg>; }`,
      async (engine) => ({ html: attrs(engine.html, "use") }),
    );
    expect(fgr).toEqual(react);
    expect(react.html).toContain('xlink:href="#icon"');
  });

  it("leaves an HTML attribute that merely looks camelCase alone", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        return <label id="l" htmlFor="f"><input id="f" className="a" srcSet="x.png 1x" crossOrigin="anonymous" tabIndex={-1} /></label>;
      }
      `,
      async (engine) => ({ label: attrs(engine.html, "label"), input: attrs(engine.html, "input") }),
    );
    expect(fgr).toEqual(react);
    expect(react.label).toContain('for="f"');
    expect(react.input).toContain('class="a"');
  });

  it("matches React's server markup, where no browser is coercing anything", () => {
    const source = `<svg viewBox="0 0 10 10"><path strokeWidth={2} strokeLinecap="round" /><use xlinkHref="#i" /></svg>`;
    const { exports } = build(`export function C() { return ${source}; }`);
    const ours = renderToString(() => exports.C({}));
    const theirs = renderToStaticMarkup(
      React.createElement(
        "svg",
        { viewBox: "0 0 10 10" },
        React.createElement("path", { strokeWidth: 2, strokeLinecap: "round" }),
        React.createElement("use", { xlinkHref: "#i" }),
      ),
    );
    expect(attrs(ours, "path")).toBe(attrs(theirs, "path"));
    expect(attrs(ours, "use")).toBe(attrs(theirs, "use"));
  });
});
