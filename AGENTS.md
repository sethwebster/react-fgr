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

## Consumer preflight

Before editing a consumer application:

1. Identify its package manager and lockfile, Vite and React versions, Vite
   config, JSX plugins, root entry, and available typecheck, lint, test, build,
   and browser-test commands.
2. Confirm it is one of the supported shapes: a Vite React app (client-only,
   SSR, or RSC through `@vitejs/plugin-rsc`/waku), or a Next 15+ App Router app
   through `@react-fgr/next` (both bundlers). Anything else — pages router,
   edge runtime, other frameworks — is unsupported.
3. Establish the existing typecheck, lint, test, and production-build baseline.
   Record pre-existing failures and warnings.
4. Inspect the selected component's complete relative dependency closure and
   every React-side importer before choosing the transform boundary.
5. Confirm the consumer can access the private sethwebster/react-fgr repository.

Preserve the consumer's package manager, lockfile, Strict Mode setting, unrelated
plugins, and unrelated working-tree changes.

## Install the pinned private release

There is no npm-registry package. Never run npm install react-fgr and never put
credentials in package.json, a lockfile, or a URL.

For a disposable integration copy, install the private Release asset:

~~~bash
REACT_FGR_RELEASE_DIR=$(mktemp -d)
gh auth status
gh release download v0.2.12 \
  --repo sethwebster/react-fgr \
  --pattern "*.tgz" \
  --dir "$REACT_FGR_RELEASE_DIR"
npm install --no-save "$REACT_FGR_RELEASE_DIR/react-fgr-0.2.12.tgz"
# A Next consumer installs both:
# npm install --no-save "$REACT_FGR_RELEASE_DIR"/*.tgz
npm ls react-fgr
~~~

For a dependency that should remain in package.json and the lockfile, use the
exact private Git tag:

~~~bash
npm install "git+ssh://git@github.com/sethwebster/react-fgr.git#v0.2.12"
~~~

Do not depend on main or another moving branch.

## Choose a dependency-closed leaf

Start with a small component whose state, rendered output, and boundary
communication are easy to exercise.

Build both a dependency map and an importer map:

1. Follow every relative import recursively.
2. Include each module that defines, wraps, or re-exports a component or custom
   hook used by the selected leaf.
3. Include .js, .jsx, .ts, .tsx, and relevant index or barrel modules. A custom
   hook in a non-JSX .ts file still belongs to the compiler pipeline.
4. Repeat until the relative component/custom-hook closure stops growing.
5. Identify every ordinary React module that imports from that closure.

Plain framework-free utilities can remain outside the compiled set. Modules
with React semantics—components, hooks, context creation, or wrappers—are not
plain utilities.

A compiled custom hook must not remain directly consumed by ordinary React
code. Expand the closure, split React and compiled adapters around a shared
plain implementation, choose another boundary, or stop for a boundary decision.

Application aliases such as @/ can look like package imports. Prefer
unambiguous relative imports when that is behavior-preserving. If ownership
remains ambiguous, stop instead of allowing local code to become a foreign
island accidentally.

## Give every file exactly one JSX owner

Prefer moving the first complete closure under src/fgr. Use one predicate for
react-fgr and exclude the identical set from the React plugin:

~~~ts
// vite.config.ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import reactFgr from "react-fgr/vite";

const fineGrainedFiles = /\/src\/fgr\/.*\.[jt]sx?$/;

export default defineConfig({
  plugins: [
    reactFgr({
      include: (id) => fineGrainedFiles.test(id),
      logGraph: true,
    }),
    react({
      exclude: fineGrainedFiles,
    }),
  ],
});
~~~

Keep reactFgr() before react(). Preserve unrelated Vite plugins. Exclude the
compiled set from every Babel, SWC, MDX, React Compiler, or other JSX transform;
do not let two plugins own the same file. Never compile node_modules.

Do not copy this repository's demo-only runtimeModule or reactCompatModule
overrides into a consumer.

## Preserve React source and semantics

Continue writing ordinary JSX and importing hooks from react. Preserve public
component APIs, prop defaults, keys, refs, events, controlled values, effects,
cleanup, context, error/loading states, and accessibility behavior.

Do not rewrite application components to signals, accessors, h(), manual DOM
operations, or internal runtime primitives. Do not remove Strict Mode to hide a
development failure. Do not broaden compiler coverage merely to remove a
diagnostic.

Custom hooks must return an analyzable shape. v0.2.12 supports a plain object
with explicit properties, an array, or a single value. An object spread in the
returned object produces a hook-return bailout. Expand a spread to an explicit,
behavior-equivalent property list only after checking its full type and runtime
shape.

## Bridge only from React into compiled code

Export the raw component from the compiled set. Create its bridge once, at
module scope, in an ordinary React parent or a dedicated React-owned seam:

~~~tsx
// ExistingPage.tsx — owned by @vitejs/plugin-react
import { bridge } from "react-fgr/runtime/react";
import { FastCounter } from "./fgr/FastCounter";

const FastCounterForReact = bridge(FastCounter);

export function ExistingPage() {
  return <FastCounterForReact initial={10} />;
}
~~~

The ownership rules are:

- An ordinary React parent renders only the bridged wrapper.
- A compiled parent imports and calls the original compiled component.
- Use one bridge at the outer React-to-compiled seam, not one per descendant.
- Never use a bridged wrapper inside a compiled tree.
- Do not render a raw compiled component directly from React; it returns a DOM
  value rather than a React element.
- Do not bridge third-party React components. The compiler creates React
  compatibility islands for them.
- If both React and compiled consumers need the component, keep the raw export
  for compiled callers and expose a distinctly named React seam.

Keeping bridge() in a React-owned module also avoids common Fast Refresh rules
that reject non-component exports beside a compiled component.

## Treat diagnostics as execution decisions

Enable logGraph during the initial audit and inspect every selected unit:

- native: lowered to the fine-grained runtime. This is the target for the
  selected leaf and its local hooks.
- compat: lowered with a semantic warning. Test the named behavior explicitly.
- bailout: retained on React behind a compatibility boundary. Behavior may be
  preserved, but the unit receives no fine-grained execution benefit.
- foreign-component: a bare-package component runs as a React island.
- hook-island: an external hook with unknown shape runs in React and publishes
  its result reactively.
- cross-module-hook: the imported hook's shape is not visible — its module is
  outside the include predicate, does not export it, or sits in an import
  cycle. A bailout with four resolutions, not a prohibition: include that
  module, pass its manifest, call it through useReactHook(), or accept the
  bailout. Compile order is never the cause. The one direction that is a hard
  refusal is the opposite one — ordinary React code calling a compiled hook,
  which takes and returns accessors. Its closure is a connected component of
  the hook-import graph, not a file; read `hookGroups` in the census artifact
  rather than deriving it by hand.
- hook-return: rewrite only to an equivalent explicit return shape, or choose a
  different boundary.
- An application-local foreign or unknown component usually indicates import
  ownership is wrong.

Class components intentionally remain React islands; `forwardRef` units compile
natively and should report `native`. Do not suppress diagnostics. Record every
accepted compatibility path and why.

## Required verification

After each boundary change:

1. Run the consumer's typecheck, lint, relevant tests, and production Vite
   build. Compare warnings with the baseline.
2. Confirm the intended leaf and its local custom hooks report native, or
   document an explicitly accepted exception.
3. Run the development app and exercise every relevant behavior: local state,
   derived values, controlled inputs, parent-to-child props, child-to-parent
   callbacks, keyed lists, effects and cleanup, context, external stores,
   routing, errors, and loading states.
4. Verify the React parent and compiled child agree after every boundary update.
5. Under React Strict Mode, confirm only one committed bridged subtree exists.
   Strict Mode may replay initial setup, but it must not leave duplicate DOM.
6. Confirm local updates preserve the compiled subtree's DOM nodes and do not
   rerun component setup. Temporary console.count instrumentation is acceptable
   and must be removed afterward.
7. Test each accepted component or hook island and inspect browser console and
   network failures.
8. Disable logGraph after the audit; diagnostics remain enabled.
9. Make and revert one visible edit in a compiled leaf while the Vite dev
   server is running. The bridged subtree should update without refreshing its
   React parent, siblings, or an unrelated compiled root, and without leaving
   duplicate DOM. Compiled component-local state currently resets on HMR;
   surrounding React state must remain intact.

Report the exact file boundary, raw and bridged exports, mode of every selected
unit, accepted islands or bailouts, changed files, commands run, and browser
behaviors verified. Do not expand the include set while behavior, diagnostics,
or the production build is unresolved.

## Whole-root migration is a later, explicit step

Migrate the root only when explicitly requested and only after incremental
boundaries pass verification. Compile the entire application component and
custom-hook closure, keep transform ownership disjoint, and use a no-JSX entry:

~~~ts
import { render } from "react-fgr/runtime";
import { App } from "./App";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");

const dispose = render(() => App({}), root);
if (import.meta.hot) import.meta.hot.dispose(dispose);
~~~

Remove ReactDOM.createRoot for that element. Never mount React and react-fgr
into the same DOM root.

## Stop conditions

Stop and report the smallest reproducible boundary when:

- The consumer is neither a Vite React app nor a Next App Router app. Within
  those, SSR, hydration, streaming and RSC are supported; the pages router and
  the edge runtime are not.
- The private package cannot be accessed or the requested pinned release does
  not exist.
- Component, hook, root, import, or JSX-transform ownership is ambiguous.
- Closing a shared-hook dependency would unexpectedly convert a large or
  unrelated part of the application.
- A selected native unit changes observable behavior, reruns on local updates,
  loses context, leaks cleanup, duplicates DOM, tears across a boundary, or
  disagrees with its React parent.
- Development behavior, automated checks, or the production build regresses.
- Resolving the issue requires a product behavior change or accepting a
  semantic warning that the user has not approved.

Do not hide a failure by converting the whole application, removing Strict
Mode, suppressing diagnostics, or forcing a compatibility escape hatch.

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
