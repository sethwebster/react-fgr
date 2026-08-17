import { describe, expect, it } from "vitest";
import { build, mount } from "../harness.js";
import { renderToString } from "../../src/runtime/server.js";
import { differential } from "./engines.js";

/**
 * RFX-SEC-001. React strips two classes of injection before they reach the DOM:
 * a `javascript:` URL in a URL-valued attribute, and any attribute that looks
 * like an event handler but is not one React routes (`onclick`, `ONCLICK`) —
 * whose string value would otherwise become executable script. Compiled output
 * has to strip them too, or source that was safe under React becomes an
 * injection point purely by being compiled.
 *
 * Both paths matter and they are separate code: a literal is baked into the
 * template at compile time, a dynamic value goes through the runtime's prop
 * binding, and the server renderer serializes whatever those two produced.
 */

const BLOCKED = "javascript:throw new Error('react-fgr has blocked a javascript: URL as a security precaution.')";

describe("differential: injection through DOM props", () => {
  it("neutralizes a javascript: URL from state, as React does", async () => {
    const results = await differential(
      `
      function App() {
        const [url, setUrl] = useState("/safe");
        return (
          <div>
            <button id="attack" onClick={() => setUrl("javascript:alert(1)")}>attack</button>
            <a id="link" href={url}>go</a>
          </div>
        );
      }
      `,
      async (engine) => {
        const safe = engine.find("#link").getAttribute("href");
        await engine.click("#attack");
        const attacked = engine.find("#link").getAttribute("href") ?? "";
        return { safe, executable: attacked.toLowerCase().startsWith("javascript:alert") };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ safe: "/safe", executable: false });
  });

  it("leaves an ordinary URL untouched", async () => {
    const results = await differential(
      `
      function App() {
        const [url] = useState("https://example.com/a?b=1&c=2");
        return <a id="link" href={url}>go</a>;
      }
      `,
      async (engine) => engine.find("#link").getAttribute("href"),
    );
    expect(results.fgr).toBe(results.react);
    expect(results.react).toBe("https://example.com/a?b=1&c=2");
  });

  it("drops a mis-cased handler attribute rather than writing inline script", () => {
    const { exports, diagnostics } = build(`
      function App({ handler }) {
        return (
          <div>
            <span id="static" onclick="alert(1)">a</span>
            <span id="dynamic" onclick={handler}>b</span>
          </div>
        );
      }
    `);
    // The developer is told, rather than left wondering where the prop went.
    expect(diagnostics.filter((d) => d.code === "miscased-handler")).toHaveLength(2);

    const view = mount(exports.App, { handler: () => "alert(2)" });
    expect(view.find("#static").getAttribute("onclick")).toBe(null);
    expect(view.find("#dynamic").getAttribute("onclick")).toBe(null);
    view.dispose();
  });

  it("blocks a script URL baked into a static template", () => {
    const { exports } = build(`
      function App() { return <a id="link" href="javascript:alert(1)">go</a>; }
    `);
    const view = mount(exports.App);
    expect(view.find("#link").getAttribute("href")).toBe(BLOCKED);
    view.dispose();
  });

  it("blocks the same values in server-rendered HTML", () => {
    const { exports } = build(`
      function App({ url }) {
        return (
          <div>
            <a id="static" href="javascript:alert(1)" onclick="alert(2)">a</a>
            <a id="dynamic" href={url}>b</a>
            <form id="form" action="javascript:alert(3)"><button formAction="javascript:alert(4)">go</button></form>
          </div>
        );
      }
    `);
    const html = renderToString(() => exports.App({ url: () => "javascript:alert(5)" }));
    expect(html).not.toMatch(/javascript:alert/);
    expect(html).not.toMatch(/onclick/i);
    expect(html.match(/javascript:throw new Error/g)).toHaveLength(4);
  });
});
