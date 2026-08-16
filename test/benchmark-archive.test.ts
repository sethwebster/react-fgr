import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const fixture = join(root, "bench/results/2026-08-15T20-41-41-583Z");

describe("benchmark archive", () => {
  it("generates a dashboard and indexes a completed benchmark run", () => {
    const temporaryRoot = mkdtempSync(join(tmpdir(), "react-fgr-benchmark-archive-"));
    const resultsDir = join(temporaryRoot, "results");
    const runDir = join(resultsDir, "fixture-run");
    mkdirSync(runDir, { recursive: true });

    try {
      for (const file of ["manifest.json", "samples.json", "REPORT.md"]) {
        cpSync(join(fixture, file), join(runDir, file));
      }

      execFileSync(process.execPath, [join(root, "bench/driver/archive-run.mjs"), runDir], {
        cwd: root,
        stdio: "pipe",
      });

      expect(existsSync(join(runDir, "report.html"))).toBe(true);
      const index = readFileSync(join(resultsDir, "index.html"), "utf8");
      expect(index).toContain("./fixture-run/report.html");
      expect(index).toContain("./fixture-run/REPORT.md");
      expect(index).toContain("./fixture-run/samples.json");
      expect(index).toContain("./fixture-run/manifest.json");
    } finally {
      rmSync(temporaryRoot, { recursive: true, force: true });
    }
  });
});
