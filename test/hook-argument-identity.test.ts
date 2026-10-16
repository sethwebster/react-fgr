import { createRequire } from "node:module";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { transformWithEsbuild } from "vite";
import { expect, it } from "vitest";
import { buildWithModules, mount, tick } from "./harness.js";

// Run the same authored component through the actual React Compiler as a control.
const require = createRequire(import.meta.url);
const { transformSync } = require("@babel/core");
const reactCompiler = require("babel-plugin-react-compiler");
const compilerRuntime = require("react/compiler-runtime");
const engines = ["native", "prepared", "react-compiler"] as const;
type Engine = typeof engines[number];

async function setup(source: string, probe: Record<string, unknown>, engine: Engine) {
  if (engine !== "react-compiler") return mount((await buildWithModules(source, { probe })).exports.Row);
  const { code } = transformSync(`import {useState, useLayoutEffect} from "react";${source}`, {
    filename: "control.jsx", configFile: false, babelrc: false,
    parserOpts: { plugins: ["jsx"] }, plugins: [[reactCompiler, { target: "19" }]],
  });
  expect(code).toContain("react/compiler-runtime");
  const lowered = await transformWithEsbuild(code, "control.jsx", {
    jsx: "transform", jsxFactory: "React.createElement", jsxFragment: "React.Fragment",
  });
  const executable = lowered.code
    .replace(/import\s*\{\s*c\s+as\s+(\w+)\s*\}\s*from\s*["']react\/compiler-runtime["'];?/, "const $1 = __compilerRuntime.c;")
    .replace(/import[^;]+;/g, "");
  const Row = new Function("React", "useState", "useLayoutEffect", "__compilerRuntime", ...Object.keys(probe), `${executable};return Row;`)(
    React, React.useState, React.useLayoutEffect, compilerRuntime, ...Object.values(probe),
  );
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  root.render(React.createElement(Row));
  return {
    get text() { return container.textContent; },
    click(selector: string) { container.querySelector(selector)!.dispatchEvent(new Event("click", { bubbles: true })); },
    dispose() { root.unmount(); container.remove(); },
  };
}

it.each(engines.flatMap(engine => ["object", "array", "callback"].map(kind => [engine, kind] as const)))(
  "shares captured helpers across ordered %s %s arguments", async (engine, kind) => {
    type Options = (() => number) | { read: () => number } | [() => number];
    const read = (options: Options) => typeof options === "function" ? options : Array.isArray(options) ? options[0] : options.read;
    const seen: Array<() => number> = [];
    let advance!: () => void;
    function useSeed() {
      const [seed, setSeed] = React.useState(94);
      advance = () => setSeed(seed + 1);
      return seed;
    }
    function project(first: Options, second: Options, seed: number) {
      expect(read(first)).toBe(read(second));
      seen.push(read(first));
      return read(first)() + seed;
    }
    const argument = kind === "object" ? "{read: readCount}" : kind === "array" ? "[readCount]" : "readCount";
    const native = engine === "native";
    const view = await setup(`
      import {project${native ? "" : ", useSeed, useProject"}} from "probe";
      ${native ? `function useSeed() { const [seed] = useState(94); return seed; }
      function useProject(first, second, seed) { const value = project(first, second, seed); return value; }` : ""}
      function Row() {
        const [count, setCount] = useState(0);
        const [other, setOther] = useState(0);
        const readCount = () => count;
        const value = useProject(${argument}, ${argument}, useSeed());
        return <section><button id="count" onClick={() => setCount(count + 1)}>{value}</button><button id="other" onClick={() => setOther(other + 1)}>{other}</button></section>;
      }
    `, { project, useSeed, useProject: project }, engine);
    try {
      await tick(5); expect(view.text).toBe("940");
      const first = seen.at(-1)!;
      view.click("#count"); await tick(5); expect(view.text).toBe("950");
      const second = seen.at(-1)!;
      expect(second).not.toBe(first); expect(first()).toBe(0); expect(second()).toBe(1);
      view.click("#other"); await tick(5); expect(seen.at(-1)).toBe(second);
      if (!native) { advance(); await tick(5); expect(view.text).toBe("961"); expect(seen.at(-1)).toBe(second); }
    } finally { view.dispose(); await tick(3); }
  },
);
