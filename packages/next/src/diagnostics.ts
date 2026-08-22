/**
 * The diagnostics watcher (issue #30).
 *
 * The loader can never print at burst end — Turbopack forwards a loader
 * worker's console only during a loader call — so loaders append structured
 * events to a file and *this* runs in Next's main process, the one that owns
 * the terminal, rendering one grouped block after each compile burst. A burst
 * ends when the events file has gone quiet for `quietMs`; that is a heuristic
 * (a very slow compile can split one interaction across two blocks), stated
 * rather than hidden.
 *
 * Polling, not `fs.watch`: the file is appended from several processes and
 * platform watch semantics for that are exactly the kind of quirk a
 * diagnostics channel must not inherit. A 200ms size check is invisible next
 * to a compile. All handles are unref'd so a build exits when its work does.
 */

import { closeSync, mkdirSync, openSync, readFileSync, readSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { renderDiagnosticsBlock, summaryLineOf, type SidechannelEvent } from "react-fgr/compiler";

export interface DiagnosticsWatcherOptions {
  eventsFile: string;
  /**
   * `"burst"` (dev): render a block after each quiet period. `"final"`
   * (build): accumulate silently and render exactly one block at `flush()` —
   * a build compiles in bursts and per-burst blocks would print partial
   * censuses.
   */
  mode?: "burst" | "final";
  print?: (block: string) => void;
  /** Quiet period ending a burst. */
  quietMs?: number;
  /** Poll interval for file growth. */
  pollMs?: number;
  /** Called at each flush with the events of the burst — the build-end gate hook. */
  onFlush?: (events: SidechannelEvent[]) => void;
}

export interface DiagnosticsWatcher {
  /** Render and print whatever is pending right now (build end). */
  flush(): void;
  stop(): void;
}

/** One watcher per events file per process — Next can evaluate a config twice. */
const running = new Map<string, DiagnosticsWatcher>();

export function createDiagnosticsWatcher(options: DiagnosticsWatcherOptions): DiagnosticsWatcher {
  const existing = running.get(options.eventsFile);
  if (existing) return existing;

  const print = options.print ?? ((block: string) => console.log(block));
  const quietMs = options.quietMs ?? 400;
  const pollMs = options.pollMs ?? 200;

  // One printer per session, elected first-come: Next evaluates the config
  // in several processes (the main one first, build workers after), and the
  // main process is both the one whose stdout is the terminal and the one
  // that exits last. The claim file is created exclusively; a claim held by
  // a dead pid (the previous session) is stolen. Only the owner truncates
  // the events file — a reader joining mid-session must not wipe live events.
  mkdirSync(dirname(options.eventsFile), { recursive: true });
  const claimFile = `${options.eventsFile}.owner`;
  const claim = (): boolean => {
    try {
      writeFileSync(claimFile, String(process.pid), { flag: "wx" });
      return true;
    } catch {
      try {
        const holder = Number(readFileSync(claimFile, "utf8"));
        if (holder === process.pid) return true;
        process.kill(holder, 0); // throws when the holder is dead
        return false;
      } catch {
        try {
          writeFileSync(claimFile, String(process.pid));
          return true;
        } catch {
          return false;
        }
      }
    }
  };
  const owner = claim();
  if (owner) {
    writeFileSync(options.eventsFile, "");
    // The census sidecar is merged read-modify-write by every loader process;
    // left over from a previous session it would fold files that are no
    // longer part of this build into the summary.
    try {
      unlinkSync(`${options.eventsFile}.census.json`);
    } catch {
      // Already absent.
    }
  }
  const owns = (): boolean => owner;

  const mode = options.mode ?? "burst";
  let offset = 0;
  let carry = "";
  let lastSummary: SidechannelEvent | null = null;
  let pending: SidechannelEvent[] = [];
  let quietTimer: NodeJS.Timeout | null = null;
  let stopped = false;

  /** Reads newly appended bytes; tolerates a partial trailing line. */
  const drain = (): boolean => {
    let size = 0;
    try {
      size = statSync(options.eventsFile).size;
    } catch {
      return false; // truncated or removed externally; keep polling
    }
    if (size < offset) {
      offset = 0; // external truncation: start over
      carry = "";
    }
    if (size === offset) return false;
    const descriptor = openSync(options.eventsFile, "r");
    try {
      const buffer = Buffer.alloc(size - offset);
      const read = readSync(descriptor, buffer, 0, buffer.length, offset);
      offset += read;
      const text = carry + buffer.toString("utf8", 0, read);
      const lines = text.split("\n");
      carry = lines.pop() ?? "";
      let grew = false;
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          pending.push(JSON.parse(line) as SidechannelEvent);
          grew = true;
        } catch {
          // A torn write from a concurrent producer; the next drain re-reads
          // nothing (the line is consumed) — drop it rather than wedge.
        }
      }
      return grew;
    } finally {
      closeSync(descriptor);
    }
  };

  let finalPrinted = false;
  const flush = (): void => {
    // Final mode prints exactly once, ever: finish() is hooked on both
    // beforeExit and exit, and a straggler event draining between them must
    // not re-open the gate with a duplicate block.
    if (mode === "final" && finalPrinted) return;
    drain();
    // A clean final flush still prints the summary block — a build with no
    // advisories has a verdict too. Burst mode stays silent when quiet.
    if (!pending.length && mode !== "final") return;
    if (!owns()) {
      pending = [];
      return;
    }
    if (mode === "final") finalPrinted = true;
    let events = pending;
    pending = [];
    // The block header is the merged census from the sidecar — a summary
    // computed by any single loader process would be a partial count.
    try {
      const sidecar = JSON.parse(readFileSync(`${options.eventsFile}.census.json`, "utf8"));
      events = [{ type: "summary", line: summaryLineOf(sidecar), fingerprint: "" }, ...events.filter((event) => event.type !== "summary")];
    } catch {
      // No sidecar yet; render what the events carry.
    }
    // A burst may carry no summary event (the census fingerprint did not
    // change); the block still opens with the last known summary.
    const summary = [...events].reverse().find((event) => event.type === "summary") ?? null;
    if (summary) lastSummary = summary;
    else if (lastSummary) events = [lastSummary, ...events];
    options.onFlush?.(events);
    const block = renderDiagnosticsBlock(events, process.cwd());
    if (block) print(block);
  };

  const poll = setInterval(() => {
    if (stopped) return;
    if (drain() && mode === "burst") {
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(flush, quietMs);
      quietTimer.unref?.();
    }
  }, pollMs);
  poll.unref?.();

  const watcher: DiagnosticsWatcher = {
    flush,
    stop() {
      stopped = true;
      clearInterval(poll);
      if (quietTimer) clearTimeout(quietTimer);
      running.delete(options.eventsFile);
    },
  };
  running.set(options.eventsFile, watcher);
  return watcher;
}
