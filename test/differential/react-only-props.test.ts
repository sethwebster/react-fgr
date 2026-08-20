import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";
import { build, mount } from "../harness.js";
import { renderToString } from "../../src/runtime/server.js";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * Props React gives meaning to, which must never reach the DOM as themselves.
 *
 * Left alone they are wrong twice: the markup carries an attribute React never
 * writes, so it cannot match React's server output, and whatever the prop was
 * for does not happen. `suppressHydrationWarning` was the clearest —
 * rendered *and* ignored — and `dangerouslySetInnerHTML` was worse than
 * dropped: it serialised as `dangerouslysetinnerhtml="[object Object]"`.
 *
 * The sweep those two prompted found four more rules, all boolean-shaped, all
 * here.
 */

const server = (jsx: string, element: () => React.ReactElement) => {
  const { exports } = build(`export function C() { return ${jsx}; }`);
  return { ours: renderToString(() => exports.C({})), theirs: renderToStaticMarkup(element()) };
};

describe("dangerouslySetInnerHTML", () => {
  it("writes the HTML, on the server, exactly as React does", () => {
    const { ours, theirs } = server(`<div dangerouslySetInnerHTML={{ __html: "<b>hi</b>" }} />`, () =>
      React.createElement("div", { dangerouslySetInnerHTML: { __html: "<b>hi</b>" } }),
    );
    expect(ours).toBe(theirs);
    expect(theirs).toBe("<div><b>hi</b></div>");
  });

  it("writes it on the client, and updates when the value changes", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        const [n, setN] = useState(1);
        return (
          <div>
            <button id="b" onClick={() => setN(2)}>go</button>
            <div id="out" dangerouslySetInnerHTML={{ __html: "<b>" + n + "</b>" }} />
          </div>
        );
      }
      `,
      async (engine) => {
        const before = engine.find("#out").innerHTML;
        await engine.click("#b");
        return { before, after: engine.find("#out").innerHTML };
      },
    );
    expect(fgr).toEqual(react);
    expect(react).toEqual({ before: "<b>1</b>", after: "<b>2</b>" });
  });

  it("does not sanitize, because that is what the name promises", () => {
    // React writes this verbatim. The injection protections elsewhere guard
    // markup the compiler generates; this prop is the escape hatch from them,
    // and quietly differing from React here would be its own kind of surprise.
    const payload = `<a href="javascript:alert(1)">x</a>`;
    const { ours, theirs } = server(`<div dangerouslySetInnerHTML={{ __html: ${JSON.stringify(payload)} }} />`, () =>
      React.createElement("div", { dangerouslySetInnerHTML: { __html: payload } }),
    );
    expect(ours).toBe(theirs);
  });
});

describe("props React never writes as attributes", () => {
  const CASES: Array<[string, string, () => React.ReactElement]> = [
    ["suppressHydrationWarning", `<div suppressHydrationWarning>x</div>`, () =>
      React.createElement("div", { suppressHydrationWarning: true }, "x")],
    ["suppressContentEditableWarning", `<div suppressContentEditableWarning>x</div>`, () =>
      React.createElement("div", { suppressContentEditableWarning: true }, "x")],
    ["innerHTML", `<div innerHTML="<b>no</b>" />`, () =>
      React.createElement("div", { innerHTML: "<b>no</b>" })],
  ];

  for (const [name, jsx, element] of CASES) {
    it(`drops ${name}`, () => {
      const { ours, theirs } = server(jsx, element);
      expect(ours).toBe(theirs);
      expect(ours).not.toContain(name.toLowerCase());
    });
  }
});

describe("boolean-valued props", () => {
  it("drops an unknown one, as React does", () => {
    const { ours, theirs } = server(`<div foo={true} />`, () => React.createElement("div", { foo: true }));
    expect(ours).toBe(theirs);
    expect(theirs).toBe("<div></div>");
  });

  it("keeps a known boolean attribute as its presence", () => {
    const { ours, theirs } = server(`<button disabled />`, () => React.createElement("button", { disabled: true }));
    expect(ours).toBe(theirs);
    expect(theirs).toContain('disabled=""');
  });

  it("writes data- and aria- booleans as the word", () => {
    const { ours, theirs } = server(`<div data-x={true} aria-hidden={false} />`, () =>
      React.createElement("div", { "data-x": true, "aria-hidden": false }),
    );
    expect(ours).toBe(theirs);
    expect(theirs).toContain('data-x="true"');
    expect(theirs).toContain('aria-hidden="false"');
  });

  it("writes an enumerated attribute as the word, including false", () => {
    // A missing `spellcheck` inherits from the parent where `spellcheck="false"`
    // does not, so the two are different states and false has to be written.
    const { exports } = build(`export function C() { return <div id="d" contentEditable={true} spellCheck={false} draggable={true} />; }`);
    const view = mount(exports.C);
    const el = view.find("#d");
    expect(el.getAttribute("contenteditable")).toBe("true");
    expect(el.getAttribute("spellcheck")).toBe("false");
    expect(el.getAttribute("draggable")).toBe("true");
    view.dispose();
  });

  it("matches React on every value once parsed, whatever the markup casing", async () => {
    // React's server markup spells these `contentEditable`; ours is parsed from
    // a template, so it is lowercased. HTML attribute names are
    // case-insensitive and Chromium reports the same name and behaviour for
    // both, so the difference lives only in the raw string.
    const { react, fgr } = await differential(
      `function App() { return <div id="d" contentEditable={true} spellCheck={false} draggable={true} data-x={true} foo={true} />; }`,
      async (engine) => {
        const el = engine.find("#d");
        return [...el.attributes].map((a) => `${a.name}=${a.value}`).sort();
      },
    );
    expect(fgr).toEqual(react);
  });
});
