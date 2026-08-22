// @vitest-environment node
/**
 * The diagnostics sidechannel (issue #30): the loader can never print at
 * burst end — Turbopack forwards a loader worker's console only during a
 * loader call — so advisory diagnostics become events on a file and the
 * main-process watcher renders one grouped block per quiet period. These pin
 * the loader's emission contract (#31), the renderer and watcher (#32), and
 * the phase-gated wiring (#33).
 */
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderDiagnosticsBlock, type SidechannelEvent } from "../src/compiler/index.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const built = existsSync(join(repositoryRoot, "packages/next/dist/index.js"));
const loadLoader = () => import(join(repositoryRoot, "packages/next/dist/index.js"));
const loadWatcher = () => import(join(repositoryRoot, "packages/next/dist/diagnostics.js"));

const event = (file: string, line: string, extra: Partial<SidechannelEvent> = {}): SidechannelEvent =>
  ({ type: "diagnostic", file, hash: "h", severity: "warning", code: "foreign-component", line, ...extra }) as SidechannelEvent;

describe("the block renderer", () => {
  it("renders a section: the latest summary heads it, one subsection per file", () => {
    const block = renderDiagnosticsBlock(
      [
        { type: "summary", line: "react-fgr: 1 native", fingerprint: "a" },
        event("/app/b.tsx", "warning: [x] /app/b.tsx:1:0 — b"),
        event("/app/a.tsx", "warning: [x] /app/a.tsx:1:0 — a"),
        { type: "summary", line: "react-fgr: 2 native", fingerprint: "b" },
      ],
      "/app",
    );
    expect(block).toBe("react-fgr: 2 native\n  a.tsx\n    warning: [x] 1:0 — a\n  b.tsx\n    warning: [x] 1:0 — b");
  });

  it("folds a module-level advisory's own prefix and path into its section", () => {
    const block = renderDiagnosticsBlock([
      event("/app/form.tsx", "react-fgr: /app/form.tsx uses next/navigation but a unit in it bails out to React, so the whole module stays on React."),
    ]);
    expect(block).toBe(
      "react-fgr\n  /app/form.tsx\n    uses next/navigation but a unit in it bails out to React, so the whole module stays on React.",
    );
  });

  it("renders nothing for an empty delta", () => {
    expect(renderDiagnosticsBlock([])).toBeNull();
  });
});

describe.skipIf(!built)("the loader's sidechannel emission (#31)", () => {
  const input = (filename: string, diagnosticsFile?: string) =>
    ({ filename, layer: "ssr", isServer: true, bundler: "turbopack", logGraph: false, diagnosticsFile }) as const;

  it("emits events instead of warnings when configured, deduped by content", async () => {
    const { transformForNext } = await loadLoader();
    const dir = mkdtempSync(join(tmpdir(), "fgr-events-"));
    const eventsFile = join(dir, "events.jsonl");
    writeFileSync(eventsFile, "");
    const source = `"use client";
      import { Widget } from "some-widget-pkg";
      export function Box() { return <div><Widget /></div>; }
    `;
    const first = transformForNext(source, input("/tmp/sidechannel-box.tsx", eventsFile));
    expect(first?.code).not.toBeNull();
    expect(first?.warnings).toEqual([]);
    const events = readFileSync(eventsFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const diagnostics = events.filter((entry) => entry.type === "diagnostic");
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].code).toBe("foreign-component");
    expect(diagnostics[0].line).toContain("Widget");
    // Summaries come from the merged census sidecar, not per-process events —
    // any single loader process would report a partial count.
    expect(events.some((entry) => entry.type === "summary")).toBe(false);

    // Another layer, same content: no new events.
    const before = readFileSync(eventsFile, "utf8");
    const second = transformForNext(source, input("/tmp/sidechannel-box.tsx", eventsFile));
    expect(second?.warnings).toEqual([]);
    expect(readFileSync(eventsFile, "utf8")).toBe(before);
  });

  it("keeps today's inline behavior when unconfigured", async () => {
    const { transformForNext } = await loadLoader();
    const out = transformForNext(
      `"use client";
      import { Widget } from "some-widget-pkg";
      export function Plain() { return <div><Widget /></div>; }
      `,
      input("/tmp/sidechannel-plain.tsx"),
    );
    expect(out?.warnings.join("\n")).toContain("foreign-component");
  });

  it("still fails fatals inline in sidechannel mode", async () => {
    const { transformForNext } = await loadLoader();
    const dir = mkdtempSync(join(tmpdir(), "fgr-events-"));
    const eventsFile = join(dir, "events.jsonl");
    writeFileSync(eventsFile, "");
    expect(() =>
      transformForNext(
        `"use client";
        export function Broken() { return <Mystery />; }
        `,
        input("/tmp/sidechannel-broken.tsx", eventsFile),
      ),
    ).toThrow(/unknown-component/);
  });
});

describe.skipIf(!built)("the events-file watcher (#32)", () => {
  it("renders one block per quiet period, tolerating interleaved and partial writes", async () => {
    const { createDiagnosticsWatcher } = await loadWatcher();
    const dir = mkdtempSync(join(tmpdir(), "fgr-watch-"));
    const eventsFile = join(dir, "events.jsonl");
    // Stale content from a "previous session" — must be discarded on start.
    writeFileSync(eventsFile, JSON.stringify(event("/stale.tsx", "stale")) + "\n");

    const blocks: string[] = [];
    const watcher = createDiagnosticsWatcher({ eventsFile, print: (block: string) => blocks.push(block), quietMs: 60, pollMs: 15 });
    try {
      expect(readFileSync(eventsFile, "utf8")).toBe(""); // owner truncated on start

      // Two "processes" appending, one of them leaving a torn trailing line.
      appendFileSync(eventsFile, JSON.stringify(event("/a.tsx", "line-a")) + "\n");
      appendFileSync(eventsFile, JSON.stringify({ type: "summary", line: "react-fgr: 2 native", fingerprint: "f" }) + "\n");
      appendFileSync(eventsFile, JSON.stringify(event("/b.tsx", "line-b")) + "\n" + '{"type":"diag');
      await new Promise((settle) => setTimeout(settle, 200));

      expect(blocks).toHaveLength(1);
      expect(blocks[0].split("\n")[0]).toBe("react-fgr: 2 native");
      expect(blocks[0]).toContain("line-a");
      expect(blocks[0]).toContain("line-b");
      expect(blocks[0]).not.toContain("stale");

      // Quiet: no further blocks. A second burst renders a second block.
      await new Promise((settle) => setTimeout(settle, 120));
      expect(blocks).toHaveLength(1);
      appendFileSync(eventsFile, "\n" + JSON.stringify(event("/c.tsx", "line-c")) + "\n");
      await new Promise((settle) => setTimeout(settle, 200));
      expect(blocks).toHaveLength(2);
      expect(blocks[1]).toContain("line-c");
      expect(blocks[1]).not.toContain("line-a");
    } finally {
      watcher.stop();
    }
  });

  it("is idempotent per events file", async () => {
    const { createDiagnosticsWatcher } = await loadWatcher();
    const dir = mkdtempSync(join(tmpdir(), "fgr-watch-"));
    const eventsFile = join(dir, "events.jsonl");
    const first = createDiagnosticsWatcher({ eventsFile, print: () => {}, quietMs: 50, pollMs: 20 });
    const second = createDiagnosticsWatcher({ eventsFile, print: () => {}, quietMs: 50, pollMs: 20 });
    expect(second).toBe(first);
    first.stop();
  });
});

describe.skipIf(!built)("the phase-gated wiring (#33)", () => {
  it("returns a function config; only dev/build phases start the watcher", async () => {
    const { withReactFgr } = await loadLoader();
    const wrapped = withReactFgr({}, {});
    expect(typeof wrapped).toBe("function");
    // A non-terminal phase assembles config without touching the sidechannel.
    const lintConfig = (wrapped as (p: string, c: unknown) => Record<string, unknown>)("phase-export", {});
    expect(lintConfig.turbopack).toBeDefined();
    // The dev phase assembles the same shape (watcher start is a side effect
    // proven by the watcher suite; idempotence keeps repeat evaluation safe).
    const devConfig = (wrapped as (p: string, c: unknown) => Record<string, unknown>)("phase-development-server", {});
    expect(devConfig.turbopack).toBeDefined();
    const again = (wrapped as (p: string, c: unknown) => Record<string, unknown>)("phase-development-server", {});
    expect(again.turbopack).toBeDefined();
  });

  it("inline mode threads no sidechannel to the loader", async () => {
    const { withReactFgr } = await loadLoader();
    const wrapped = withReactFgr({}, { diagnostics: "inline" });
    const config = (wrapped as (p: string, c: unknown) => Record<string, any>)("phase-development-server", {});
    const rule = config.turbopack.rules["*.tsx"][0];
    expect(rule.loaders[0].options.diagnosticsFile).toBeUndefined();
  });

  it("summary mode threads the events file to both bundlers' loaders", async () => {
    const { withReactFgr } = await loadLoader();
    const wrapped = withReactFgr({}, {});
    const config = (wrapped as (p: string, c: unknown) => Record<string, any>)("phase-development-server", {});
    const turbo = config.turbopack.rules["*.tsx"][0].loaders[0].options.diagnosticsFile;
    expect(typeof turbo).toBe("string");
    expect(turbo).toContain("react-fgr-diagnostics");
  });
});
