import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";

/**
 * The two RSC shapes STATUS.md carried as claims rather than facts. Both turned
 * out to be wrong, and wrong in the same direction: the compiler did something
 * silent where it should have done something visible.
 */

describe('a `"use server"` function inside a compiled unit', () => {
  const SOURCE = `"use client";
    import { useActionState } from "react";
    export function Form() {
      async function save(previous, data) {
        "use server";
        return String(data.get("name"));
      }
      const [state, action] = useActionState(save, "");
      return <form action={action}><p id="out">{state}</p></form>;
    }
  `;

  it("is refused by name, and keeps the directive it could not honor", () => {
    const { report, diagnostics, code } = compile(SOURCE, { clientBoundary: true });

    // The directive marks a function the *framework* turns into a server
    // reference by reading the emitted module. Lowering rewrites that body into
    // client code, so the compiler cannot honor it — and dropping it silently
    // is the worst option: the framework never sees it, never raises its own
    // error, and the function quietly runs in the browser.
    const refusal = diagnostics.find((diagnostic) => diagnostic.code === "use-server");
    expect(refusal?.severity).toBe("error");
    expect(refusal?.message).toContain("server reference");

    // Refused means the unit stays React's, where the directive still means
    // what it says — React forbids this shape in a client module, and now it is
    // React that gets to say so.
    expect(report.find((unit) => unit.name === "Form")?.mode).toBe("bailout");
    expect(code).toContain('"use server"');
  });

  it("leaves a module of server functions alone", () => {
    // Nothing here is a component or a hook, so the compiler takes none of it
    // and the module passes through with its directive first.
    const { report, diagnostics, code } = compile(`"use server";
      export async function save(data) { return String(data.get("name")); }
    `);
    expect(report).toEqual([]);
    expect(diagnostics).toEqual([]);
    expect(code.startsWith('"use server"')).toBe(true);
  });
});

describe('a `"use client"` module that re-exports a component', () => {
  const SOURCE = `"use client";
    export { Counter } from "./counter";
    export function Local() { return <p>local</p>; }
  `;

  it("bridges the re-export, because what leaves the module crosses the seam", () => {
    // STATUS.md recorded that a re-export "has no local value to bridge, so it
    // is reported as React's and islanded". It was not islanded: the raw
    // compiled function went straight through, and React would have called it
    // and been handed a DOM node. Importing the binding first is what gives it
    // a local value to wrap.
    const { code } = compile(SOURCE, {
      clientBoundary: true,
      resolveLocalComponent: () => "native",
    });

    expect(code).toMatch(/import \{ Counter as _\$reexport_Counter \} from "\.\/counter"/);
    expect(code).toMatch(/const _\$bridge__\$reexport_Counter = bridge\(_\$reexport_Counter\)/);
    expect(code).toMatch(/export \{ _\$bridge__\$reexport_Counter as Counter \}/);
    // And the module's own component is bridged as it always was.
    expect(code).toMatch(/export \{ _\$bridge_Local as Local \}/);
  });

  it("leaves a re-exported React component alone", () => {
    // A sibling the compiler did not take is already a React component. Wrapping
    // it would put a bridge around something that never returns DOM.
    const { code } = compile(SOURCE, {
      clientBoundary: true,
      resolveLocalComponent: () => "bailout",
    });
    expect(code).toMatch(/export \{ Counter \} from "\.\/counter"/);
    expect(code).not.toMatch(/_\$reexport_Counter/);
  });

  it("changes nothing without a client boundary", () => {
    const { code } = compile(SOURCE, { resolveLocalComponent: () => "native" });
    expect(code).toMatch(/export \{ Counter \} from "\.\/counter"/);
    expect(code).not.toMatch(/bridge\(/);
  });
});
