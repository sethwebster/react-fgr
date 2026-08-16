import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    expect([...FATAL_CODES]).toEqual(["unknown-component"]);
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
