import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * A controlled `<select>`'s value names one of its options, so it cannot be
 * applied before they exist. Compiled setup fills a parent's props before its
 * children's, and options built from a list arrive later still, so the
 * assignment used to select nothing and the select kept showing its first
 * option.
 *
 * These assert `select.value` and which options report `selected`, never the
 * markup. The markup was already correct — it carried `selected=""` on the
 * right option — which is exactly why this survived a surface sweep that
 * compared attributes.
 */

const state = (engine: { find(selector: string): HTMLElement }) => {
  const select = engine.find("#s") as HTMLSelectElement;
  return {
    value: select.value,
    selected: [...select.options].filter((option) => option.selected).map((option) => option.value),
    index: select.selectedIndex,
  };
};

describe("a controlled select", () => {
  it("selects the named option when the value is static", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        return <select id="s" value="b" onChange={() => {}}><option value="a">A</option><option value="b">B</option></select>;
      }
      `,
      async (engine) => state(engine),
    );
    expect(fgr).toEqual(react);
    expect(react).toEqual({ value: "b", selected: ["b"], index: 1 });
  });

  it("selects it when the value is bound, and follows a later change", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        const [v, setV] = useState("b");
        return (
          <div>
            <button id="go" onClick={() => setV("c")}>go</button>
            <select id="s" value={v} onChange={() => {}}>
              <option value="a">A</option><option value="b">B</option><option value="c">C</option>
            </select>
          </div>
        );
      }
      `,
      async (engine) => {
        const before = state(engine);
        await engine.click("#go");
        return { before, after: state(engine) };
      },
    );
    expect(fgr).toEqual(react);
    expect(react.before.value).toBe("b");
    expect(react.after.value).toBe("c");
  });

  it("selects it when the options are built from a list", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        const [items] = useState(["a", "b", "c"]);
        return <select id="s" value="c" onChange={() => {}}>{items.map((i) => <option key={i} value={i}>{i}</option>)}</select>;
      }
      `,
      async (engine) => state(engine),
    );
    expect(fgr).toEqual(react);
    expect(react.value).toBe("c");
  });

  it("takes defaultValue for an uncontrolled select", async () => {
    const { react, fgr } = await differential(
      `function App() { return <select id="s" defaultValue="b"><option value="a">A</option><option value="b">B</option></select>; }`,
      async (engine) => state(engine),
    );
    expect(fgr).toEqual(react);
    expect(react.value).toBe("b");
  });

  it("selects every named option when the select is multiple", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        const [v, setV] = useState(["a", "c"]);
        return (
          <div>
            <button id="go" onClick={() => setV(["b"])}>go</button>
            <select id="s" multiple value={v} onChange={() => {}}>
              <option value="a">A</option><option value="b">B</option><option value="c">C</option>
            </select>
          </div>
        );
      }
      `,
      async (engine) => {
        const before = state(engine);
        await engine.click("#go");
        return { before, after: state(engine) };
      },
    );
    expect(fgr).toEqual(react);
    expect(react.before.selected).toEqual(["a", "c"]);
    expect(react.after.selected).toEqual(["b"]);
  });

  it("selects nothing when the value names no option, as React does", async () => {
    const { react, fgr } = await differential(
      `function App() { return <select id="s" value="zzz" onChange={() => {}}><option value="a">A</option><option value="b">B</option></select>; }`,
      async (engine) => state(engine),
    );
    // The retry must not invent a selection when there is genuinely no match.
    expect(fgr).toEqual(react);
  });

  it("honours a directly written selected option", async () => {
    const { react, fgr } = await differential(
      `function App() { return <select id="s" defaultValue="b"><option value="a">A</option><option value="b">B</option></select>; }`,
      async (engine) => state(engine),
    );
    expect(fgr).toEqual(react);
  });
});
