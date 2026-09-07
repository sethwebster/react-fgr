# react-fgr agent instructions

These instructions apply to the entire repository.

## Mission

react-fgr preserves idiomatic React authoring while replacing component
re-renders with fine-grained execution. When integrating it into another
application, preserve observable behavior first and prove one narrow boundary
before expanding compiler coverage.

Default to an incremental, client-rendered Vite React integration. Keep the
consumer's React root, router, providers, and surrounding components unchanged
until the first compiled leaf is verified.

## Consumer Integration

For consumer application integration, read `docs/agents/consumer-integration.md`.

## Work in this repository

This repository uses npm and commits package-lock.json:

~~~bash
npm ci
npm run typecheck
npm test
npm run build
npm pack --dry-run
~~~

When changing compiler, runtime, packaging, or integration behavior, run the
focused regression test plus relevant browser examples:

~~~bash
npm run demo
npm run demo:ecosystem
npx rfx examples/app.tsx --graph
~~~

While a benchmark is running, report progress at least every two minutes. A
run takes 12-20 minutes and prints nothing until it finishes, so an unreported
run is indistinguishable from a hung browser or a crashed worker. Start it
detached with a log, poll the log, and make each update name the current
operation and sample count — the numbers that must change — plus elapsed time
and machine load. On a dispatch worker, set `heartbeatSeconds: 120` and require
the same content in each heartbeat's `progress`. The full procedure, including
how to wait on a condition that cannot already be true, is in
`.claude/skills/bench-progress/SKILL.md`; follow it whether or not your harness
loads skills automatically.

Every completed benchmark run belongs in the evidence archive. `npm run bench`
must finish by generating the run's `report.html` and rebuilding the local
`bench/results/index.html`; this is enforced by `bench/driver/archive-run.mjs`.
For an imported or interrupted regular run whose manifest, samples, and
`REPORT.md` already exist, finish it with:

~~~bash
npm run bench:archive -- bench/results/<timestamp>
~~~

A/A controls remain Markdown-only but must still be indexed. The generated
archive index and `.nojekyll` file are intentionally ignored because the Pages
workflow rebuilds them; keep the timestamped run directory, including its
manifest, raw samples, Markdown report, and normal-run HTML dashboard.

Preserve user changes and unrelated untracked files. Do not commit dist,
tarballs, temporary consumer copies, or downloaded Release assets unless the
user explicitly asks.

Never run npm publish, remove private: true, or bypass prepublishOnly. Registry
publication is forbidden. Private GitHub Release assets must come from npm pack,
be pinned to an explicit immutable tag, and be created only when the user has
authorized a release.

## Keep a running journal

`JOURNAL.md` at the repository root is the running diary of this codebase.
Append to it as you work, not after the fact. It is how the next agent learns
what the code cannot tell it: what was tried and abandoned, what surprised you,
what you deliberately left undone.

Add an entry whenever you learn something non-obvious, defer work, hit a dead
end, or change a decision an earlier entry recorded. A session that changed
behavior and wrote nothing is an incomplete session.

Entries are newest-first, dated `## YYYY-MM-DD — short subject`, and carry only
what a future reader needs:

- Learned: the non-obvious fact, and the evidence for it.
- Deferred: the work you did not do, and why it was safe to skip.
- Decided: the choice and the alternative you rejected.

Keep entries short and specific. Name files, tests, and diagnostics rather than
describing them. Do not restate what the diff, the commit message, or
`reviews/STATUS.md` already says — the journal is for the reasoning that leaves
no other trace.

Correct a stale entry by adding a new one that supersedes it and says so.
Do not silently rewrite history; deferred items stay listed until they are done
or explicitly dropped.

## Sources of truth

- JOURNAL.md: running diary of learnings, deferred work, and decisions.
- reviews/STATUS.md: what is proven, what is partial, what is not started.
- README.md: installation, early integration, diagnostics, and current limits.
- src/vite.ts: transform selection and cross-module hook resolution.
- src/runtime/react.ts: React bridges and compatibility islands.
- src/runtime/dom.ts: fine-grained DOM ownership.
- src/compiler/analyze.ts: supported React semantics and diagnostics.
- test/react-island.test.ts: bridge and Strict Mode regression coverage.
- .claude/skills/bench-progress/SKILL.md: how to run and report a benchmark.
- docs/agents/: where issues, triage labels and domain docs live for the
  engineering skills.

## Agent skills

### Issue tracker

GitHub Issues on `sethwebster/react-fgr`, via the `gh` CLI. See
`docs/agents/issue-tracker.md`.

### Triage labels

The five canonical roles, each label string equal to its name. See
`docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` and `docs/adr/` at the repository root, both
created lazily rather than up front. See `docs/agents/domain.md`.
