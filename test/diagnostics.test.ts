import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  const plugin = reactFgr();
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
  it("treats only diagnostics whose output cannot execute as fatal", () => {
    expect([...FATAL_CODES]).toEqual(["unknown-component", "manifest-abi"]);
    expect(isFatal({ severity: "error", code: "unknown-component", message: "" })).toBe(true);
    expect(isFatal({ severity: "error", code: "unsupported-statement", message: "" })).toBe(false);
  });

  it("vite: fatal diagnostics go through the error channel, bailouts stay warnings", () => {
    expect(() => transform(UNRESOLVED)).toThrow(/\[unknown-component\] \/app\/App\.jsx:1:\d+ \(App\)/);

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
