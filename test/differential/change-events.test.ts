import { describe, expect, it } from "vitest";
import { runFgr, runReact, type Engine } from "./engines.js";

/**
 * `onChange` is React's own event, not the DOM one.
 *
 * React listens on `input`, `change` and `click` and chooses per target: a text
 * input or textarea fires while the user types, a checkbox or radio fires on
 * click, a select or file input on `change`. Lowercasing the handler name gives
 * the DOM `change` event instead, which fires on blur — so every controlled
 * text input stopped updating as the user typed, with nothing reported.
 *
 * These run the same source under React 19 and under the compiled runtime and
 * compare what fired. The native value setter is used to simulate typing:
 * dispatching a plain event leaves React's value tracker unconvinced and makes
 * both engines look equally silent, which is how this survived.
 */

const nativeSet = (el: HTMLElement, property: "value" | "checked", value: unknown) => {
  const proto = Object.getPrototypeOf(el);
  Object.getOwnPropertyDescriptor(proto, property)!.set!.call(el, value);
};

async function both(source: string, scenario: (engine: Engine, trace: string[]) => Promise<void>) {
  const run = async (make: () => Promise<Engine>) => {
    const trace: string[] = [];
    (globalThis as any).record = (event: unknown) => trace.push(String(event));
    const engine = await make();
    await scenario(engine, trace);
    await engine.unmount();
    return trace;
  };
  return { react: await run(() => runReact(source)), fgr: await run(() => runFgr(source)) };
}

describe("onChange", () => {
  const TEXT = `
    function App() {
      const [v, setV] = useState("a");
      return <div><input id="i" value={v} onChange={(e) => { record("change:" + e.target.value); setV(e.target.value); }} /><p id="out">{v}</p></div>;
    }
  `;

  it("fires while the user types, and the bound value follows", async () => {
    const seen: Record<string, string> = {};
    const { react, fgr } = await both(TEXT, async (engine, trace) => {
      const input = engine.find("#i") as HTMLInputElement;
      nativeSet(input, "value", "ab");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await engine.settle();
      seen[engine.name] = engine.find("#out").textContent ?? "";
      trace.push("out:" + engine.find("#out").textContent);
    });
    expect(fgr).toEqual(react);
    expect(react).toEqual(["change:ab", "out:ab"]);
  });

  it("does not fire twice when a change event follows the input event", async () => {
    const { react, fgr } = await both(TEXT, async (engine) => {
      const input = engine.find("#i") as HTMLInputElement;
      nativeSet(input, "value", "ab");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await engine.settle();
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await engine.settle();
    });
    expect(fgr).toEqual(react);
    expect(react).toEqual(["change:ab"]);
  });

  it("fires for a checkbox on click, not on the change event", async () => {
    const SOURCE = `
      function App() {
        const [on, setOn] = useState(false);
        return <input id="c" type="checkbox" checked={on} onChange={(e) => { record("toggle:" + e.target.checked); setOn(e.target.checked); }} />;
      }
    `;
    const { react, fgr } = await both(SOURCE, async (engine) => {
      const box = engine.find("#c") as HTMLInputElement;
      nativeSet(box, "checked", true);
      box.dispatchEvent(new Event("click", { bubbles: true }));
      await engine.settle();
    });
    expect(fgr).toEqual(react);
    expect(react).toEqual(["toggle:true"]);
  });

  it("fires for a select on the change event", async () => {
    const SOURCE = `
      function App() {
        const [v, setV] = useState("a");
        return <select id="s" value={v} onChange={(e) => { record("pick:" + e.target.value); setV(e.target.value); }}>
          <option value="a">A</option><option value="b">B</option>
        </select>;
      }
    `;
    const { react, fgr } = await both(SOURCE, async (engine) => {
      const select = engine.find("#s") as HTMLSelectElement;
      nativeSet(select, "value", "b");
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await engine.settle();
    });
    expect(fgr).toEqual(react);
    expect(react).toEqual(["pick:b"]);
  });

  it("stays quiet on an input event that changed nothing", async () => {
    const { react, fgr } = await both(TEXT, async (engine) => {
      const input = engine.find("#i") as HTMLInputElement;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await engine.settle();
    });
    expect(fgr).toEqual(react);
    expect(react).toEqual([]);
  });

  it("leaves onInput alone", async () => {
    const SOURCE = `
      function App() {
        return <input id="i" onInput={(e) => record("input:" + e.target.value)} onChange={(e) => record("change:" + e.target.value)} />;
      }
    `;
    const { react, fgr } = await both(SOURCE, async (engine) => {
      const input = engine.find("#i") as HTMLInputElement;
      nativeSet(input, "value", "z");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await engine.settle();
    });
    expect(fgr).toEqual(react);
    expect(react.filter((e) => e.startsWith("input:"))).toEqual(["input:z"]);
    expect(react.filter((e) => e.startsWith("change:"))).toEqual(["change:z"]);
  });
});
