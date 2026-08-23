import { describe, expect, it } from "vitest";
import { bridge } from "../src/runtime/react.js";
import { build, mount, tick } from "./harness.js";

/**
 * Static-key reads off a rest binding (#55): `rest.id` and `rest["aria-label"]`
 * compile as the same read off the props object does, so a wrapper that reads
 * one key and forwards the remainder compiles whole. Reads are reactive per key
 * in a view, snapshotted at invocation in a handler, key-level dependencies in
 * an effect, and `undefined` for a key the record does not carry. Dynamic keys,
 * enumeration, and handing the record to an opaque call stay refused by name.
 */

describe("read-and-forward shapes report native", () => {
  it("compiles the field wrapper: an effect over two rest keys plus a forwarded spread", () => {
    const { report, diagnostics } = build(`
      function Textarea(props) {
        return <textarea {...props} />;
      }
      function TextArea({ name, ...otherProps }) {
        useEffect(() => {
          setInitialValue(name, otherProps.defaultValue ?? otherProps.value);
        }, [name, otherProps.defaultValue, otherProps.value, setInitialValue]);
        return <Textarea {...otherProps} id={otherProps.id ?? name} name={name} />;
      }
    `);
    expect(report).toEqual([
      { name: "Textarea", kind: "component", mode: "native" },
      { name: "TextArea", kind: "component", mode: "native" },
    ]);
    expect(diagnostics.filter((d) => d.severity !== "info")).toEqual([]);
  });

  it("compiles a forwardRef unit reading a plain and a bracketed key while spreading", () => {
    const { report, diagnostics } = build(`
      const Field = forwardRef(function Field(props, ref) {
        return (
          <label>
            <span>{props.placeholder}:{props["aria-label"]}</span>
            <input ref={ref} {...props} />
          </label>
        );
      });
    `);
    expect(report).toEqual([{ name: "Field", kind: "component", mode: "native" }]);
    expect(diagnostics.filter((d) => d.severity !== "info")).toEqual([]);
  });
});

describe("the record's opaque uses keep refusing, by name", () => {
  it("refuses a computed read whose key is not a string literal", () => {
    const { report, diagnostics } = build(`
      function Field({ name, ...rest }) {
        const k = "id";
        return <input {...rest} title={rest[k]} />;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const diagnostic = diagnostics.find((d) => d.code === "rest-props");
    expect(diagnostic?.message).toContain("computed key");
    expect(diagnostic?.message).toContain('rest["aria-label"]');
  });

  it("refuses enumeration through Object.keys", () => {
    const { report, diagnostics } = build(`
      function Field({ name, ...rest }) {
        return <input {...rest} data-count={Object.keys(rest).length} />;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "rest-props")?.message).toContain("enumerated");
  });

  it("refuses a spread of the record into a plain object", () => {
    const { report, diagnostics } = build(`
      function Field({ name, ...rest }) {
        const merged = { ...rest, name };
        return <input {...merged} />;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "rest-props")?.message).toContain("enumerated");
  });

  it("refuses a write through the record", () => {
    const { report, diagnostics } = build(`
      function Field({ name, ...rest }) {
        rest.id = name;
        return <input {...rest} />;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.find((d) => d.code === "rest-props")?.message).toContain("written to");
  });

  it("hands React the source it wrote when a reading unit bails for another reason", () => {
    const { code, report } = build(`
      function Field({ name, ...rest }) {
        while (name === "never") { void 0; }
        return <input {...rest} id={rest.id} />;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    // The React fallback re-emits the source: a normalized read would name a
    // props parameter this function never receives.
    expect(code).toContain("rest.id");
    expect(code).not.toContain("_$props");
  });

  it("refuses the record escaping into an opaque call", () => {
    const { report, diagnostics } = build(`
      function Field({ name, ...rest }) {
        report(rest);
        return <input {...rest} />;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    const diagnostic = diagnostics.find((d) => d.code === "rest-props");
    expect(diagnostic?.message).toContain("used as a value");
    expect(diagnostic?.message).toContain("statically known key");
  });
});

describe("a rest read in a view is reactive per key", () => {
  it("updates the read attribute in place and leaves other keys alone", () => {
    const seen: string[] = [];
    (globalThis as any).note = (key: string, value: unknown) => {
      seen.push(key);
      return value;
    };
    const { exports } = build(`
      function Field({ name, ...rest }) {
        return <p id={note("id", rest.id) ?? name} title={note("title", rest.title)}>{name}</p>;
      }
      function App() {
        const [n, setN] = useState(0);
        return (
          <div>
            <button onClick={() => setN(n + 1)}>go</button>
            <Field name="f" id={"i" + n} title="fixed" />
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    const p = view.find("p");
    expect(p.getAttribute("id")).toBe("i0");
    expect(p.getAttribute("title")).toBe("fixed");
    seen.length = 0;

    view.click("button");
    expect(view.find("p")).toBe(p);
    expect(p.getAttribute("id")).toBe("i1");
    expect(seen).toEqual(["id"]);
    view.dispose();
  });

  it("reads and forwards the same binding, with the later read winning the merge", () => {
    const { exports } = build(`
      function Field({ name, ...rest }) {
        return <input {...rest} id={rest.id ?? name} name={name} />;
      }
      function App() {
        const [id, setId] = useState("");
        return (
          <div>
            <button onClick={() => setId("given")}>go</button>
            <Field name="n" id={id || undefined} placeholder="p" />
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    const input = view.find("input");
    expect(input.getAttribute("id")).toBe("n");
    expect(input.getAttribute("placeholder")).toBe("p");
    expect(input.getAttribute("name")).toBe("n");

    view.click("button");
    expect(view.find("input")).toBe(input);
    expect(input.getAttribute("id")).toBe("given");
    view.dispose();
  });

  it("reads a bracketed key and forwards it too", () => {
    const { exports } = build(`
      function Field({ name, ...rest }) {
        return <label><b>{rest["aria-label"]}</b><input {...rest} /></label>;
      }
      function App() {
        const [label, setLabel] = useState("first");
        return (
          <div>
            <button onClick={() => setLabel("second")}>go</button>
            <Field name="n" aria-label={label} />
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    expect(view.find("b").textContent).toBe("first");
    expect(view.find("input").getAttribute("aria-label")).toBe("first");
    view.click("button");
    expect(view.find("b").textContent).toBe("second");
    expect(view.find("input").getAttribute("aria-label")).toBe("second");
    view.dispose();
  });

  it("answers undefined for an absent key and for one the pattern destructured", () => {
    const { exports } = build(`
      function Field({ name, ...rest }) {
        return <p id="out">{String(rest.missing)}|{String(rest.name)}|{rest.missing ?? "fallback"}</p>;
      }
      function App() {
        return <Field name="taken" />;
      }
    `);
    const view = mount(exports.App);
    expect(view.find("#out").textContent).toBe("undefined|undefined|fallback");
    view.dispose();
  });
});

describe("a rest read inside a handler snapshots at invocation", () => {
  it("reads the value the frame started with, and the next value on the next click", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);
    const { exports } = build(`
      function Field({ name, ...rest }) {
        return <button id="go" {...rest} onClick={() => { rest.bump(); record(rest.value); }}>go</button>;
      }
      function App() {
        const [n, setN] = useState(0);
        return <Field name="n" value={"v" + n} bump={() => setN(n + 1)} />;
      }
    `);
    const view = mount(exports.App);
    view.click("#go");
    view.click("#go");
    expect(seen).toEqual(["v0", "v1"]);
    view.dispose();
  });
});

describe("a rest read in an effect is a key-level dependency", () => {
  it("re-runs when the read key changes and not when a forwarded one does", () => {
    const seen: string[] = [];
    (globalThis as any).setInitialValue = (name: string, value: unknown) => seen.push(`${name}=${String(value)}`);
    const { exports } = build(`
      function Field({ name, ...rest }) {
        useEffect(() => {
          setInitialValue(name, rest.defaultValue ?? rest.value);
        }, [name, rest.defaultValue, rest.value, setInitialValue]);
        return <input {...rest} />;
      }
      function App() {
        const [dv, setDv] = useState("a");
        const [ph, setPh] = useState("x");
        return (
          <div>
            <button id="dv" onClick={() => setDv("b")}>dv</button>
            <button id="ph" onClick={() => setPh("y")}>ph</button>
            <Field name="n" defaultValue={dv} placeholder={ph} />
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    expect(seen).toEqual(["n=a"]);

    view.click("#ph");
    expect(view.find("input").getAttribute("placeholder")).toBe("y");
    expect(seen).toEqual(["n=a"]);

    view.click("#dv");
    expect(seen).toEqual(["n=a", "n=b"]);
    view.dispose();
  });
});

describe("a rest read crossing to an island", () => {
  it("arrives as a plain value, not an accessor", async () => {
    const { exports, report } = build(`
      function Legacy({ label }) {
        while (label === "never") { void 0; }
        return <b id="legacy">{typeof label}:{label}</b>;
      }
      function Field({ name, ...rest }) {
        return <div><Legacy label={rest.label} /><input {...rest} /></div>;
      }
      function App() {
        const [label, setLabel] = useState("first");
        return (
          <div>
            <button onClick={() => setLabel("second")}>go</button>
            <Field name="n" label={label} />
          </div>
        );
      }
    `);
    expect(report.find((unit) => unit.name === "Legacy")?.mode).toBe("bailout");
    const view = mount(exports.App);
    await tick();
    expect(view.find("#legacy").textContent).toBe("string:first");
    view.click("button");
    await tick();
    expect(view.find("#legacy").textContent).toBe("string:second");
    view.dispose();
  });
});

/**
 * Routing rest reads through the props-object path exposed two holes in it that
 * no fixture had reached: a bracketed key was left unnormalized (the accessor
 * itself reached the DOM), and a snapshot prelude called the prop, which throws
 * for the compact sources a bridge hands down. Both are pinned here because the
 * rest reads above now depend on them.
 */
describe("the props-object path the rest reads share", () => {
  it("renders the value of a bracketed key, not its accessor", () => {
    const { exports } = build(`
      function Field(props) {
        return <input aria-label={props["aria-label"]} placeholder={props.placeholder} />;
      }
    `);
    const view = mount(exports.Field, { "aria-label": () => "notes", placeholder: () => "p" });
    expect(view.find("input").getAttribute("aria-label")).toBe("notes");
    view.dispose();
  });

  it("snapshots a prop inside a handler when the props record comes from a bridge", async () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);
    const { exports } = build(`
      function Leaf({ label, ...rest }) {
        return <button id="b" {...rest} onClick={() => record(label + ":" + rest.hint)}>{label}</button>;
      }
    `);
    const { createRoot } = await import("react-dom/client");
    const React = await import("react");
    const Bridged = bridge(exports.Leaf);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    root.render(React.createElement(Bridged, { label: "a", hint: "one" } as any));
    await tick();
    container.querySelector("#b")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    root.render(React.createElement(Bridged, { label: "a", hint: "two" } as any));
    await tick();
    container.querySelector("#b")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(seen).toEqual(["a:one", "a:two"]);
    root.unmount();
    container.remove();
  });
});
