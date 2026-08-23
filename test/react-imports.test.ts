import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import { REACT_API } from "../src/compiler/react-api.js";

/**
 * A React export the compiler does not lower stays imported, so the call
 * reaches React's own implementation. Silent twice over: the semantics may be
 * wrong, and React is now in a bundle that might have had none of it.
 *
 * The audit of 2026-08-20 found `startTransition`, `flushSync`, `cache`,
 * `preload` and `requestFormReset` all compiling `native` with nothing said.
 * `startTransition` is lowered now; the rest are reported.
 */

const codes = (source: string) =>
  compile(source, { inject: true })
    .diagnostics.filter((d) => d.code.startsWith("react-import"))
    .map((d) => d.code);

const messageFor = (source: string) =>
  compile(source, { inject: true }).diagnostics.find((d) => d.code.startsWith("react-import"))?.message ?? "";

describe("an unhandled React import", () => {
  it("is reported, and the message names the cost", () => {
    const source = `
      import { cache } from "react";
      const load = cache(() => 1);
      export function C() { return <p>{load()}</p>; }
    `;
    expect(codes(source)).toEqual(["react-import-unknown"]);
    const message = messageFor(source);
    expect(message).toContain("cache");
    expect(message).toContain("stays in the bundle");
  });

  it("names react-dom as the source, since that is the expensive one", () => {
    const message = messageFor(`
      import { preload } from "react-dom";
      export function C() { preload("/a.png", { as: "image" }); return <p>x</p>; }
    `);
    expect(message).toContain('"react-dom"');
  });

  it("says an inert export does nothing, rather than that it is unknown", () => {
    const source = `
      import { flushSync } from "react-dom";
      import { useState } from "react";
      export function C() { const [n, s] = useState(0); return <button onClick={() => flushSync(() => s(n + 1))}>{n}</button>; }
    `;
    expect(codes(source)).toEqual(["react-import-inert"]);
    // The two have different fixes, which is the reason they are different codes.
    expect(messageFor(source)).toContain("changes nothing here");
  });

  it("does not report an export the compiler lowers", () => {
    expect(
      codes(`
        import { useState, useEffect, useMemo, useRef, useCallback, memo, createContext, Suspense, forwardRef } from "react";
        export function C() { const [n] = useState(0); return <p>{n}</p>; }
      `),
    ).toEqual([]);
  });

  it("does not report startTransition, which is lowered now", () => {
    expect(
      codes(`
        import { startTransition, useState } from "react";
        export function C() { const [n, s] = useState(0); return <button onClick={() => startTransition(() => s(n + 1))}>{n}</button>; }
      `),
    ).toEqual([]);
  });

  it("leaves an unrelated package alone", () => {
    expect(
      codes(`
        import { flushSync, cache } from "some-other-package";
        export function C() { return <p>{String(flushSync) + String(cache)}</p>; }
      `),
    ).toEqual([]);
  });

  it("does not make the unit bail out or turn compat", () => {
    const { report } = compile(
      `
      import { cache } from "react";
      const load = cache(() => 1);
      export function C() { return <p>{load()}</p>; }
      `,
      { inject: true },
    );
    // A module-level cost is not a reason to stop compiling the component.
    expect(report.find((unit) => unit.name === "C")?.mode).toBe("native");
  });

  it("stays silent for a type-only import, which the TypeScript transform erases", () => {
    expect(
      codes(`
      import type { ReactNode } from "react";
      import { type MouseEvent, useState } from "react";
      export function C(props: { children: ReactNode }) {
        const [n, setN] = useState(0);
        const click = (e: MouseEvent) => setN(n + 1);
        return <button onClick={click}>{props.children}</button>;
      }
    `),
    ).toEqual([]);
  });

  it("stays silent for an unmarked import used only in type positions", () => {
    expect(
      codes(`
      import { ChangeEvent, TextareaHTMLAttributes, useState } from "react";
      interface Props extends TextareaHTMLAttributes<HTMLTextAreaElement> { label: string }
      export function C(props: Props) {
        const [v, setV] = useState("");
        const change = (e: ChangeEvent<HTMLTextAreaElement>) => setV(e.target.value);
        return <textarea value={v} onChange={change} aria-label={props.label} />;
      }
    `),
    ).toEqual([]);
  });

  it("still reports the same name when it is also used as a value", () => {
    expect(
      codes(`
      import { cache } from "react";
      type Loader = typeof cache;
      const load = cache(() => 1);
      export function C() { return <p>{load()}</p>; }
    `),
    ).toEqual(["react-import-unknown"]);
  });

  it("is derived from REACT_API, so every entry there is silent", () => {
    const named = Object.entries(REACT_API)
      .filter(([, entry]) => !entry.fgr && !entry.inert)
      .map(([name]) => name);
    // Imported all at once: any name the table claims but the check does not
    // recognise would surface here rather than in whichever fixture used it.
    expect(codes(`import { ${named.join(", ")} } from "react";\nexport function C() { return <p>x</p>; }`)).toEqual([]);
  });
});
