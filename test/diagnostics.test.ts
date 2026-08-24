import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.js";
import { FATAL_CODES, isFatal } from "../src/compiler/diagnostics.js";
import reactFgr from "../src/vite.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const UNRESOLVED = `export function App() { return <div><Missing /></div>; }`;
const BAILOUT = `import { useState } from "react";
export function App() { const [n] = useState(0); while (n) {} return <div>{n}</div>; }`;
const NATIVE = `import { useState } from "react";
export function App() { const [n] = useState(0); return <div>{n}</div>; }`;
const UNSAFE_MUTABLE = `import { useMutableState } from "react-fgr/state";
export function App() {
  const [state] = useMutableState({ value: 0 });
  const key = "value";
  return <button onClick={() => state[key] = 1}>{state.value}</button>;
}`;

interface FakeContext {
  warnings: string[];
  warn(message: string): void;
  error(message: string): never;
}
const context = (): FakeContext => ({
  warnings: [],
  warn(message) {
    this.warnings.push(message);
  },
  error(message) {
    throw new Error(message);
  },
});
const transform = (source: string) => {
  const plugin = reactFgr({ diagnostics: "inline" });
  const ctx = context();
  const result = (plugin.transform as (this: FakeContext, code: string, id: string) => unknown).call(ctx, source, "/app/App.jsx");
  return { result, ctx };
};

let dir: string | null = null;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
  vi.restoreAllMocks();
});
const file = (name: string, source: string) => {
  dir ??= mkdtempSync(join(tmpdir(), "rfx-cli-"));
  const path = join(dir, name);
  writeFileSync(path, source);
  return path;
};
const silence = () => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
};

describe("diagnostic policy", () => {
  it("treats unexecutable output and unsafe mutable fallbacks as fatal", () => {
    expect([...FATAL_CODES]).toEqual([
      "unknown-component",
      "manifest-abi",
      "mutable-alias-write",
      "mutable-render-write",
      "mutable-write-operator",
      "mutable-dynamic-path",
      "mutable-proto-write",
      "mutable-method-write",
    ]);
    expect(isFatal({ severity: "error", code: "unknown-component", message: "" })).toBe(true);
    expect(isFatal({ severity: "error", code: "mutable-dynamic-path", message: "" })).toBe(true);
    expect(isFatal({ severity: "error", code: "unsupported-statement", message: "" })).toBe(false);
  });

  it("vite: fatal diagnostics go through the error channel, bailouts stay warnings", () => {
    expect(() => transform(UNRESOLVED)).toThrow(/\[unknown-component\] \/app\/App\.jsx:1:\d+ \(App\)/);
    expect(() => transform(UNSAFE_MUTABLE)).toThrow(/\[mutable-dynamic-path\]/);

    const bailout = transform(BAILOUT);
    expect(bailout.result).toMatchObject({ code: expect.stringContaining("App") });
    expect(bailout.ctx.warnings.some((w) => w.includes("[unsupported-statement]"))).toBe(true);

    const native = transform(NATIVE);
    expect(native.ctx.warnings).toEqual([]);
  });

  it("cli: exits 1 for output that cannot execute, 0 for bailouts unless --strict", () => {
    silence();
    expect(main(["node", "rfx", file("missing.jsx", UNRESOLVED)])).toBe(1);
    expect(main(["node", "rfx", file("bail.jsx", BAILOUT)])).toBe(0);
    expect(main(["node", "rfx", file("bail.jsx", BAILOUT), "--strict"])).toBe(1);
    expect(main(["node", "rfx", file("native.jsx", NATIVE), "--strict"])).toBe(0);
  });
});

describe("cli: source maps", () => {
  const SOURCE = `import { useState } from "react";

export function Counter() {
  const [count, setCount] = useState(0);
  const bump = () => {
    throw new Error("boom");
  };
  return <button onClick={bump}>{count}</button>;
}
`;

  it("writes a map beside the output and points the code at it", () => {
    silence();
    dir = mkdtempSync(join(tmpdir(), "rfx-map-"));
    const input = join(dir, "Counter.tsx");
    const output = join(dir, "out.js");
    writeFileSync(input, SOURCE);

    expect(main(["node", "rfx", input, "--source-maps", "-o", output])).toBe(0);

    const code = readFileSync(output, "utf8");
    // The reference is the bare file name: a map is read relative to the file
    // naming it, so an absolute path from this machine would not travel.
    expect(code).toContain("//# sourceMappingURL=out.js.map");
    expect(code).not.toContain(dir + "/out.js.map");

    const map = JSON.parse(readFileSync(`${output}.map`, "utf8"));
    expect(map.sources).toEqual([input]);
    expect(map.sourcesContent?.[0]).toContain("throw new Error");
    expect(map.mappings.length).toBeGreaterThan(0);
  });

  it("inlines the map when the code goes to stdout, where there is no file to name", () => {
    silence();
    dir = mkdtempSync(join(tmpdir(), "rfx-map-inline-"));
    const input = join(dir, "Counter.tsx");
    writeFileSync(input, SOURCE);

    const printed: string[] = [];
    const write = process.stdout.write;
    (process.stdout as unknown as { write: (chunk: string) => boolean }).write = (chunk: string) => {
      printed.push(chunk);
      return true;
    };
    try {
      expect(main(["node", "rfx", input, "--source-maps"])).toBe(0);
    } finally {
      process.stdout.write = write;
    }

    const out = printed.join("");
    const inline = out.match(/sourceMappingURL=data:application\/json;charset=utf-8;base64,([A-Za-z0-9+/=]+)/);
    expect(inline).not.toBeNull();
    const map = JSON.parse(Buffer.from(inline![1], "base64").toString("utf8"));
    expect(map.sources).toEqual([input]);
  });

  it("writes nothing extra without the flag", () => {
    silence();
    dir = mkdtempSync(join(tmpdir(), "rfx-map-off-"));
    const input = join(dir, "Counter.tsx");
    const output = join(dir, "out.js");
    writeFileSync(input, SOURCE);

    expect(main(["node", "rfx", input, "-o", output])).toBe(0);
    expect(readFileSync(output, "utf8")).not.toContain("sourceMappingURL");
    expect(existsSync(`${output}.map`)).toBe(false);
  });

  it("writes one beside every file of a package build", () => {
    silence();
    dir = mkdtempSync(join(tmpdir(), "rfx-map-build-"));
    const src = join(dir, "src");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@demo/maps" }));
    writeFileSync(join(src, "index.tsx"), SOURCE);

    const out = join(dir, "dist");
    expect(main(["node", "rfx", "build", src, "--out", out, "--source-maps"])).toBe(0);
    expect(readFileSync(join(out, "index.tsx"), "utf8")).toContain("//# sourceMappingURL=index.tsx.map");
    expect(JSON.parse(readFileSync(join(out, "index.tsx.map"), "utf8")).sources).toEqual([join(src, "index.tsx")]);
  });
});

describe("cli: package build", () => {
  it("compiles a source tree and emits the manifest consumers resolve against", () => {
    silence();
    dir = mkdtempSync(join(tmpdir(), "rfx-pkg-"));
    const src = join(dir, "src");
    mkdirSync(join(src, "components"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@demo/ui-kit" }));
    writeFileSync(
      join(src, "components", "Button.tsx"),
      `import { useState } from "react";
       export function Button({ label }) { const [n, setN] = useState(0); return <button onClick={() => setN(n + 1)}>{label}{n}</button>; }`,
    );
    writeFileSync(
      join(src, "useCounter.ts"),
      `import { useState } from "react";
       export function useCounter(step) { const [value, setValue] = useState(0); return { value, bump: () => setValue(value + step) }; }`,
    );
    writeFileSync(join(src, "index.ts"), `export { Button } from "./components/Button";\nexport * from "./useCounter";`);

    const out = join(dir, "dist", "fgr");
    expect(main(["node", "rfx", "build", src, "--out", out, "--strict"])).toBe(0);
    expect(readFileSync(join(out, "components", "Button.tsx"), "utf8")).toContain("react-fgr/runtime");
    expect(JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"))).toEqual({
      "@demo/ui-kit": {
        // Stamped so a consumer can refuse an artifact built for another convention.
        abi: 1,
        hooks: { useCounter: { shape: "object", fields: { value: "accessor", bump: "value" } } },
        components: { Button: "native" },
      },
    });
  });

  it("reports a missing --out and an empty tree instead of writing nothing quietly", () => {
    silence();
    dir = mkdtempSync(join(tmpdir(), "rfx-pkg-"));
    expect(main(["node", "rfx", "build", dir])).toBe(1);
    expect(main(["node", "rfx", "build", dir, "--out", join(dir, "out")])).toBe(1);
  });
});

describe("bench build integrity", () => {
  // build.mjs resolves the repo from import.meta.url; run it under plain node.
  const inNode = (script: string) =>
    execFileSync(process.execPath, ["--input-type=module", "-e", `import * as b from "./bench/driver/build.mjs";\n${script}`], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();

  it("hashes trees by relative path and content", () => {
    dir = mkdtempSync(join(tmpdir(), "rfx-hash-"));
    writeFileSync(join(dir, "a.js"), "1");
    const hash = () => inNode(`console.log(b.hashTree(${JSON.stringify(dir)}))`);
    const before = hash();
    expect(hash()).toBe(before);
    writeFileSync(join(dir, "a.js"), "2");
    expect(hash()).not.toBe(before);
  });

  it("refuses --skip-build when the recorded hashes no longer describe src or dist", () => {
    const outcome = (meta: string) =>
      inNode(`try { b.assertFreshBuild(${meta}); console.log("ok"); } catch (e) { console.log(e.message); }`);
    expect(outcome("b.sourceHashes()")).toBe("ok");
    expect(outcome('{ ...b.sourceHashes(), srcSha256: "0" }')).toMatch(/stale \(srcSha256 changed/);
    expect(outcome("{}")).toMatch(/srcSha256, distSha256/);
  });
});
