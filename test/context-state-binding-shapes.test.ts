import { describe, expect, it } from "vitest";
import { build, mount } from "./harness.js";

/**
 * The remaining common `useContext`/`useState` binding spellings (#46),
 * enumerated: each supported shape has a pinned fixture, everything else
 * refuses by name. The field case is a flat destructuring of a context value
 * ("The binding shape does not match what `useContext` returns" —
 * FormTextArea); aliases and defaults ride the same recognized-shape handling
 * a destructured reactive value already has.
 */

describe("useContext binding shapes", () => {
  it("destructures a context value flat — the FormTextArea shape", () => {
    const { exports, report, diagnostics } = build(`
      const FormCtx = createContext({ id: "none", disabled: false });
      function Field() {
        const { id, disabled } = useContext(FormCtx);
        return <textarea id={id} disabled={disabled} />;
      }
      function App() {
        const [disabled, setDisabled] = useState(false);
        return (
          <div>
            <button onClick={() => setDisabled(true)}>off</button>
            <FormCtx.Provider value={{ id: "notes", disabled }}>
              <Field />
            </FormCtx.Provider>
          </div>
        );
      }
    `);
    expect(diagnostics.filter((d) => d.code === "hook-pattern")).toEqual([]);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App);
    const area = view.find("textarea") as HTMLTextAreaElement;
    expect(area.id).toBe("notes");
    expect(area.disabled).toBe(false);
    view.click("button");
    expect(area.disabled).toBe(true);
    view.dispose();
  });

  it("takes an aliased field", () => {
    const { exports, report } = build(`
      const Ctx = createContext({ user: "guest" });
      function Who() {
        const { user: name } = useContext(Ctx);
        return <p>{name}</p>;
      }
      function App() {
        return <Ctx.Provider value={{ user: "seth" }}><Who /></Ctx.Provider>;
      }
    `);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App);
    expect(view.text).toBe("seth");
    view.dispose();
  });

  it("applies a default to undefined only, re-checked against the live value", () => {
    const { exports } = build(`
      const Ctx = createContext({});
      function Who() {
        const { locale = "en", region = null } = useContext(Ctx);
        return <p>{locale}/{String(region)}</p>;
      }
      function App() {
        const [locale, setLocale] = useState(undefined);
        return (
          <div>
            <button onClick={() => setLocale("fr")}>fr</button>
            <Ctx.Provider value={{ locale, region: null }}>
              <Who />
            </Ctx.Provider>
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    // undefined takes the default; an explicit null does not.
    expect(view.text.includes("en/null")).toBe(true);
    view.click("button");
    expect(view.text.includes("fr/null")).toBe(true);
    view.dispose();
  });

  it("destructures a tuple-valued context", () => {
    const { exports, report } = build(`
      const Ctx = createContext([0, 0]);
      function Point() {
        const [x, y = 5] = useContext(Ctx);
        return <p>{x},{y}</p>;
      }
      function App() {
        return <Ctx.Provider value={[3]}><Point /></Ctx.Provider>;
      }
    `);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App);
    expect(view.text).toBe("3,5");
    view.dispose();
  });

  it("refuses a nested pattern by name", () => {
    const { diagnostics, report } = build(`
      const Ctx = createContext({ user: { name: "x" } });
      function Who() {
        const { user: { name } } = useContext(Ctx);
        return <p>{name}</p>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const refusal = diagnostics.find((d) => d.code === "hook-pattern");
    expect(refusal?.message).toContain("Only flat destructuring of a `useContext` result");
  });

  it("refuses a rest pattern by name", () => {
    const { diagnostics } = build(`
      const Ctx = createContext({ a: 1, b: 2 });
      function Who() {
        const { a, ...rest } = useContext(Ctx);
        return <p>{a}{rest.b}</p>;
      }
    `);
    const refusal = diagnostics.find((d) => d.code === "hook-pattern");
    expect(refusal?.message).toContain("Only flat destructuring of a `useContext` result");
  });
});

describe("useState binding shapes", () => {
  it("takes a default in the destructured state object", () => {
    const { exports, report, diagnostics } = build(`
      function Size() {
        const [{ width = 10, height }, setSize] = useState({ height: 3 });
        return <button onClick={() => setSize({ width: 20, height: 4 })}>{width}x{height}</button>;
      }
    `);
    expect(diagnostics.filter((d) => d.code === "state-pattern")).toEqual([]);
    expect(report[0].mode).toBe("native");
    const view = mount(exports.Size);
    expect(view.text).toBe("10x3");
    view.click("button");
    expect(view.text).toBe("20x4");
    view.dispose();
  });

  it("takes an aliased field, defaulted or not", () => {
    const { exports, report } = build(`
      function Size() {
        const [{ width: w, height: h = 1 }, setSize] = useState({ width: 7 });
        return <p>{w}x{h}</p>;
      }
    `);
    expect(report[0].mode).toBe("native");
    const view = mount(exports.Size);
    expect(view.text).toBe("7x1");
    view.dispose();
  });

  it("refuses nested destructuring of the state value by name", () => {
    const { diagnostics, report } = build(`
      function Size() {
        const [{ box: { width } }, setSize] = useState({ box: { width: 1 } });
        return <p>{width}</p>;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const refusal = diagnostics.find((d) => d.code === "state-pattern");
    expect(refusal?.message).toContain("Nested destructuring of `useState`'s value");
  });

  it("refuses a rest pattern in the state value by name", () => {
    const { diagnostics } = build(`
      function Size() {
        const [{ width, ...rest }, setSize] = useState({ width: 1, height: 2 });
        return <p>{width}{rest.height}</p>;
      }
    `);
    const refusal = diagnostics.find((d) => d.code === "state-pattern");
    expect(refusal?.message).toContain("A rest pattern in `useState`'s destructured value");
  });
});
