import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";
import { build } from "../harness.js";
import { renderToString } from "../../src/runtime/server.js";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * `style={{ marginTop: 4 }}` needs a unit. In standards mode `margin-top: 4` is
 * invalid CSS and the declaration is dropped, so a bare number is not a
 * shorthand — the margin simply does not apply.
 *
 * The audit that filed this recorded the client as fine and only the server as
 * wrong. That was measured in a document with no doctype: `about:blank` is
 * quirks mode, where Chromium coerces. With a doctype, which every real page
 * has, both `setProperty("margin-top", "4")` and `style.marginTop = 4` are
 * rejected outright — attribute absent, computed `0px`. Both halves were wrong.
 *
 * The exceptions matter as much as the rule. Seventy-one properties take a bare
 * number, and `lineHeight: 2`, `flexGrow: 1`, `zIndex: 3` and `opacity: 0.5`
 * were all correct before this change; a naive "append px to every number"
 * would have broken them.
 */

const server = (jsx: string, style: Record<string, unknown>) => {
  const { exports } = build(`export function C() { return ${jsx}; }`);
  return {
    ours: renderToString(() => exports.C({})),
    theirs: renderToStaticMarkup(React.createElement("div", { style })),
  };
};

describe("a numeric style value", () => {
  it("takes px in server markup, as React's does", () => {
    const { ours, theirs } = server(`<div style={{ marginTop: 4, width: 100 }} />`, { marginTop: 4, width: 100 });
    expect(ours).toBe(theirs);
    expect(theirs).toContain("margin-top:4px");
  });

  it("leaves zero bare, which needs no unit", () => {
    const { ours, theirs } = server(`<div style={{ marginTop: 0 }} />`, { marginTop: 0 });
    expect(ours).toBe(theirs);
    expect(theirs).toContain("margin-top:0");
  });

  it("leaves a unitless property alone", () => {
    const style = { lineHeight: 2, flexGrow: 1, zIndex: 3, opacity: 0.5, order: 2, fontWeight: 700 };
    const { ours, theirs } = server(
      `<div style={{ lineHeight: 2, flexGrow: 1, zIndex: 3, opacity: 0.5, order: 2, fontWeight: 700 }} />`,
      style,
    );
    expect(ours).toBe(theirs);
    expect(theirs).not.toContain("px");
  });

  it("leaves the SVG unitless properties alone", () => {
    const { ours, theirs } = server(`<div style={{ strokeWidth: 2, fillOpacity: 0.5, strokeDashoffset: 3 }} />`, {
      strokeWidth: 2,
      fillOpacity: 0.5,
      strokeDashoffset: 3,
    });
    expect(ours).toBe(theirs);
    expect(theirs).not.toContain("px");
  });

  it("leaves a custom property bare, since it is not a length", () => {
    const { ours, theirs } = server(`<div style={{ "--gap": 4 }} />`, { "--gap": 4 });
    expect(ours).toBe(theirs);
    expect(theirs).toContain("--gap:4");
  });

  it("does not touch a string that already carries a unit", () => {
    const { ours, theirs } = server(`<div style={{ width: "4em", margin: "0 auto" }} />`, {
      width: "4em",
      margin: "0 auto",
    });
    expect(ours).toBe(theirs);
  });

  it("applies on the client too, static and bound alike", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        const [w, setW] = useState(4);
        return (
          <div>
            <button id="b" onClick={() => setW(12)}>go</button>
            <div id="s" style={{ marginTop: 8, lineHeight: 2 }} />
            <div id="d" style={{ marginTop: w, flexGrow: 1 }} />
          </div>
        );
      }
      `,
      async (engine) => {
        const read = () => ({
          static: engine.find("#s").getAttribute("style"),
          bound: engine.find("#d").getAttribute("style"),
        });
        const before = read();
        await engine.click("#b");
        return { before, after: read() };
      },
    );
    expect(fgr).toEqual(react);
    expect(react.before.static).toContain("margin-top: 8px");
    expect(react.after.bound).toContain("margin-top: 12px");
    expect(react.before.static).toContain("line-height: 2");
  });
});
