#!/usr/bin/env node
/**
 * Post-commit staleness check: says when the benchmark evidence no longer
 * covers HEAD. The bench builds its targets from dist/ (compiled from src/)
 * and runs the harness in bench/driver against bench/apps, so a commit
 * touching any of those changes what a run would measure; docs, tests,
 * packages/next and bench/results do not.
 *
 * Prints nothing when the commit cannot move a benchmark number — a silent
 * hook is one that stays installed.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../..", import.meta.url));
const TRIGGERS = [/^src\//, /^bench\/(driver|apps|toolchain)\//];

const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

const touched = git("show", "--name-only", "--format=", "HEAD")
  .split("\n")
  .filter((file) => TRIGGERS.some((trigger) => trigger.test(file)));
if (!touched.length) process.exit(0);

// The newest regular run (A/A and A/B controls carry a mode field) is the
// evidence HEAD is drifting from.
let last = null;
for (const dir of readdirSync(join(root, "bench/results")).sort().reverse()) {
  try {
    const manifest = JSON.parse(readFileSync(join(root, "bench/results", dir, "manifest.json"), "utf8"));
    if (manifest.mode) continue;
    last = { dir, commit: manifest.commit };
    break;
  } catch {
    // Not a run directory (index.html, partial import); keep looking.
  }
}

const lines = [`bench: this commit touches ${touched.length} benchmark-relevant file${touched.length === 1 ? "" : "s"} (${touched.slice(0, 3).join(", ")}${touched.length > 3 ? ", …" : ""})`];
if (last) {
  let behind = "?";
  try {
    behind = git("rev-list", "--count", `${last.commit}..HEAD`);
  } catch {
    // The evidence commit may predate a shallow clone; the notice stands.
  }
  lines.push(`bench: last evidence is ${last.dir} at ${last.commit.slice(0, 10)} (${behind} commit${behind === "1" ? "" : "s"} behind) — consider dispatching a bench run`);
} else {
  lines.push("bench: no archived evidence found — consider dispatching a bench run");
}
console.log(lines.join("\n"));
