import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import { build, mount } from "./harness.js";

/**
 * Hook parameters that are not plain identifiers.
 *
 *   useBoolean(defaultValue = false)
 *   useMediaQuery(query, { defaultValue = false, initializeWithValue = true } = {})
 *
 * The second shape is 13 of the 16 parameter refusals in `usehooks-ts`: an
 * options object, destructured, with a default per field and one for the object
 * itself. Parameters are passed as accessors, so neither shape had a form and
 * the whole unit bailed with `hook-params`.
 *
 * Each bound name now becomes an accessor at the top of the body. The default
 * is re-checked on every read rather than resolved once, because an argument
 * can change without the hook running again — which is the difference this
 * file exists to hold, since a version that resolved defaults at setup would
 * pass every compile-time assertion and be wrong at run time.
 */

describe("a defaulted hook parameter", () => {
  it("takes the default only while the argument is undefined", () => {
    const { exports } = build(`
      function useLabel(text = "fallback") {
        return { text };
      }
      function Widget({ label }) {
        const { text } = useLabel(label);
        return <p id="out">{text}</p>;
      }
    `);

    // The argument is a live accessor; the hook is called once, at setup.
    const view = mount(exports.Widget, { label: undefined });
    expect(view.find("#out").textContent).toBe("fallback");
    view.dispose();

    const withValue = mount(exports.Widget, { label: "given" });
    expect(withValue.find("#out").textContent).toBe("given");
    withValue.dispose();
  });

  it("re-checks the default when the argument changes after setup", () => {
    const { exports } = build(`
      function useLabel(text = "fallback") {
        return { text };
      }
      function Widget() {
        const [label, setLabel] = useState(undefined);
        const { text } = useLabel(label);
        return (
          <div>
            <button id="set" onClick={() => setLabel("given")}>set</button>
            <button id="clear" onClick={() => setLabel(undefined)}>clear</button>
            <span id="out">{text}</span>
          </div>
        );
      }
    `);

    const view = mount(exports.Widget);
    expect(view.find("#out").textContent).toBe("fallback");
    view.click("#set");
    expect(view.find("#out").textContent).toBe("given");
    // Back to undefined: the default applies again. A default resolved once at
    // setup would be stuck on whichever value it saw first.
    view.click("#clear");
    expect(view.find("#out").textContent).toBe("fallback");
    view.dispose();
  });
});

describe("a destructured options parameter", () => {
  it("binds each field, with its own default, through the object", () => {
    const { exports } = build(`
      function useConfig(name, { prefix = "x", loud = false } = {}) {
        return { label: () => prefix + ":" + name + (loud ? "!" : "") };
      }
      function Widget({ options }) {
        const { label } = useConfig("n", options);
        return <p id="out">{label()}</p>;
      }
    `);

    // No options object at all: every field falls back.
    const bare = mount(exports.Widget, { options: undefined });
    expect(bare.find("#out").textContent).toBe("x:n");
    bare.dispose();

    // A partial object: the field present wins, the absent one still defaults.
    const partial = mount(exports.Widget, { options: { loud: true } });
    expect(partial.find("#out").textContent).toBe("x:n!");
    partial.dispose();

    const full = mount(exports.Widget, { options: { prefix: "p", loud: false } });
    expect(full.find("#out").textContent).toBe("p:n");
    full.dispose();
  });

  it("compiles both shapes natively", () => {
    const { report, diagnostics } = compile(`
      import { useState } from "react";
      export function useBoolean(defaultValue = false) {
        const [value, setValue] = useState(defaultValue);
        return { value, setValue };
      }
      export function useMediaQuery(query, { defaultValue = false, initializeWithValue = true } = {}) {
        const [matches, setMatches] = useState(defaultValue);
        return { matches, query, initializeWithValue, setMatches };
      }
    `);
    expect(report.map((unit) => unit.mode)).toEqual(["native", "native"]);
    expect(diagnostics).toEqual([]);
  });

  it("refuses a rest element, which has no accessor form", () => {
    // There is no way to name the properties a rest would collect, so this must
    // stay a refusal rather than binding something incomplete.
    const { diagnostics } = compile(`
      import { useState } from "react";
      export function useThing({ a, ...rest }) {
        const [x] = useState(a);
        return { x, rest };
      }
    `);
    expect(diagnostics.some((d) => d.code === "hook-params" && d.severity === "error")).toBe(true);
  });
});
