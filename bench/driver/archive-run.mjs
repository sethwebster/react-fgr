// Completes a benchmark run by generating its interactive dashboard (when the
// run has the regular benchmark shape) and rebuilding the containing archive.
// Usage: node bench/driver/archive-run.mjs <resultsDir/runDir>

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const driverDir = dirname(fileURLToPath(import.meta.url));

export function archiveRun(runDirectory) {
  const runDir = resolve(runDirectory);
  const resultsDir = dirname(runDir);
  const manifest = JSON.parse(readFileSync(join(runDir, "manifest.json"), "utf8"));

  // Two-arm controls have their own report shape, so the four-target dashboard
  // does not apply. The modes with an HTML view write it before archiving.
  if (!["aa", "ab", "hierarchy", "hierarchy-scale"].includes(manifest.mode)) {
    execFileSync(process.execPath, [join(driverDir, "report-html.mjs"), runDir], {
      stdio: "inherit",
    });
  }

  execFileSync(process.execPath, [join(driverDir, "pages-index.mjs"), resultsDir], {
    stdio: "inherit",
  });
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const runDir = process.argv[2];
  if (!runDir) throw new Error("Usage: node bench/driver/archive-run.mjs <resultsDir/runDir>");
  archiveRun(runDir);
}
