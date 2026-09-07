---
name: bench-progress
description: Report benchmark progress every 2 minutes. Use whenever running `npm run bench`, `bench/driver/run.mjs` (including `--aa`), or `bench/driver/ab.mjs` — locally or on a dispatch worker. Triggers on "run the benchmark", "bench", "A/A control", "A/B", "re-run the bench", or dispatching benchmark work to another machine.
---

# Benchmark progress reporting

A benchmark run in this repository takes 12–20 minutes and prints nothing until
it finishes. Run it without reporting and the session goes dark for a quarter of
an hour, which is indistinguishable from a hung browser, a crashed worker, or a
sandbox killing Chrome — all of which have actually happened here.

**Rule: while a benchmark is running, emit a progress update at least every two
minutes, and never let a run finish without the user having seen it move.**

## What an update must contain

A bare "still running" is worthless — it is exactly what a hung run also looks
like. Every update carries enough to tell progress from a stall:

```
19:04 | bench 1/3 | partial-update-10k sample 17/25 | 8m elapsed | load 5.7
```

- which run of the sequence (suite → A/A → A/B),
- the current operation and sample count — the number that must change,
- elapsed time,
- machine load, because a loaded machine invalidates the timings (see the drift
  rule in `reviews/STATUS.md`).

If two consecutive updates show the **same** operation and sample count, say so
and investigate — do not keep emitting identical lines. Capture the pane or log
and look for a browser launch failure.

## Running locally

Never run the benchmark in the foreground: it blocks until done and you cannot
report. Start it detached, writing a log, then report from the log.

```bash
npm run bench > bench-run.log 2>&1 &
```

Emit one notification every 2 minutes until it exits. In Claude Code use
`Monitor`, whose every stdout line becomes a notification:

```bash
while pgrep -f 'bench/driver/run.mjs' > /dev/null; do
  printf '%s | %s | load %s\n' \
    "$(date +%H:%M)" "$(tail -n1 bench-run.log)" \
    "$(uptime | sed 's/.*averages*: //' | cut -d' ' -f1)"
  sleep 120
done
printf 'finished | %s\n' "$(tail -n3 bench-run.log | head -1)"
```

In Codex (or any agent without a monitor primitive) poll on the same interval
and print the same line.

## Running on a dispatch worker

Two changes to the standard dispatch flow:

1. Set `heartbeatSeconds: 120` in the envelope, not the 300 default, and say in
   the receiver prompt that a heartbeat is due **every two minutes** and
   immediately on becoming blocked.
2. Require each heartbeat's `progress` field to carry the same content as a
   local update — run number, operation, sample count. A heartbeat that just
   says "working" does not satisfy this.

Relay each heartbeat onward: the user is watching this session, not the worker's
tmux pane. Pull progress directly when a heartbeat is late rather than waiting
for the next one — and **discover** the session name rather than assuming it.
The agent names its own sessions; a hardcoded guess prints an empty line, which
reads as "no news" when it actually means "I looked in the wrong place":

```bash
ssh <worker> 'S=$(tmux ls 2>/dev/null | grep -E "^(stage4|bench|aa|ab)" | cut -d: -f1 | head -1)
  printf "%s | %s | %s\n" "$(date +%H:%M)" "${S:-NO SESSION}" \
    "$(tmux capture-pane -pt $S -S -3 2>/dev/null | grep -v "^$" | tail -1)"'
```

Print a placeholder when the lookup finds nothing, never a blank line. A
progress command that can silently produce no output is worse than none: it
fails in exactly the direction the reporting exists to prevent.

## Waiting correctly

Wait on something that **cannot already be true**. A condition that matches a
previous run's leftovers fires instantly and reports success for work that never
happened — this has happened here, checking for an `*-ab` directory that an
earlier run had already produced.

Prefer waiting on a value changing from one you captured first:

```bash
OLD=$(sha256sum bench/results/latest/REPORT.md 2>/dev/null | cut -d' ' -f1)
# ... then wait until it differs
```

## After it finishes

Report, in this order, and read them from the produced files rather than from
memory or a summary:

1. the correctness gate line (`## Correctness gate:`) — a FAIL invalidates the
   timings entirely;
2. the A/A verdict, which is what licenses trusting any within-run comparison;
3. the A/B verdict if one ran — the only thing that answers whether a change
   cost anything;
4. the machine's load average, and whether it was recorded in the report via
   `--note`.
