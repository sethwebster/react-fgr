# react-fgr

Keep the React programming model. Replace the React execution model.

`react-fgr` accepts idiomatic React source, statically recovers the reactive
dependency graph implicit in it, and emits code where state, derived values,
effects, conditions, attributes and rendered expressions update independently.
Components do not re-run. There is no virtual DOM diff for a local update.

For the complete architecture, semantics, and benchmark analysis, see
[ARCHITECTURE.md](./ARCHITECTURE.md). For what is proven today versus partial
versus not started — each claim tied to the test or benchmark that backs it —
see [reviews/STATUS.md](./reviews/STATUS.md).

```jsx
function Counter() {
  const [count, setCount] = useState(0);
  const doubled = count * 2;
  return (
    <button onClick={() => setCount(count + 1)}>
      {count} x 2 = {doubled}
    </button>
  );
}
```

compiles to this — verbatim `rfx` output, not a simplification:

```js
const _$tmpl0 = template("<button><!----> x 2 = <!----></button>");
export function Counter(props) {
  return scope(() => untrack(() => {
    const count = source(0);
    const doubled = () => readSource(count) * 2;
    return (() => {
      const _$r = _$tmpl0();
      const _$n0 = _$r.firstChild;
      const _$n1 = _$n0.nextSibling.nextSibling;
      delegate(_$r, "click", () => {
        return runEvent(() => {
          const _$count = readSource(count);
          return writeSource(count, _$count + 1);
        });
      });
      bindText(_$r, () => readSource(count), _$n0);
      bindText(_$r, doubled, _$n1);
      return _$r;
    })();
  }));
}
```

When `count` changes, `Counter` does not run again. The two text nodes update.

## Quick start

```bash
npm install
npm test            # 308 tests: core, compiler, semantics, ecosystem, React-vs-FGR differentials, browser passes
npm run demo        # the example app in a browser, with live component-call counts
npm run demo:ecosystem  # zustand + TanStack Query + react-router + RHF in one app
npm run bench:demo  # switchable browser stress lab with live framework telemetry
npx rfx examples/app.tsx --graph
```

## For agents

The current pinned integration build is the private GitHub release `v0.2.32`.
It includes the completed Phase 6 React-owned slot work and the proven portion
of Phase 7A through controlled event-value restoration, plus field fixes for
`nativeEvent`, setter lexical scope, and guarded body-level data-prop
destructuring. The wider roadmap is not complete: propagation, the complete
13-event matrix, failure retirement, and the final Phase 7A benchmark remain open under
[#92](https://github.com/sethwebster/react-fgr/issues/92). Pin this exact tag
when evaluating the build; do not depend on a moving branch.

For a Vite React consumer, first authenticate an SSH key that can read the
private repository, then let npm clone and build the pinned package:

```bash
git ls-remote git@github.com:sethwebster/react-fgr.git HEAD
npm install "git+ssh://git@github.com/sethwebster/react-fgr.git#v0.2.32"
npm ls react-fgr
```

Use `--no-save` before the Git URL for a disposable evaluation. The unqualified
`npm install react-fgr` command is always wrong because there is no registry
package.

`@react-fgr/next` is a separate workspace package, and npm cannot address a
workspace subdirectory inside a Git dependency. For a disposable Next App
Router evaluation, build and pack both packages from one detached checkout,
then install both local artifacts without saving them:

```bash
REACT_FGR_SOURCE_DIR=$(mktemp -d)
REACT_FGR_PACK_DIR=$(mktemp -d)
git clone --filter=blob:none git@github.com:sethwebster/react-fgr.git "$REACT_FGR_SOURCE_DIR"
git -C "$REACT_FGR_SOURCE_DIR" checkout --detach v0.2.32
npm ci --prefix "$REACT_FGR_SOURCE_DIR"
npm run build --prefix "$REACT_FGR_SOURCE_DIR"
(cd "$REACT_FGR_SOURCE_DIR" && npm pack --pack-destination "$REACT_FGR_PACK_DIR")
(cd "$REACT_FGR_SOURCE_DIR/packages/next" && npm pack --pack-destination "$REACT_FGR_PACK_DIR")
npm install --no-save \
  "$REACT_FGR_PACK_DIR/react-fgr-0.2.32.tgz" \
  "$REACT_FGR_PACK_DIR/react-fgr-next-0.1.14.tgz"
npm ls react-fgr @react-fgr/next
```

Keep the detached checkout and tarballs outside the consumer repository. Do
not add them to source control. The following prompt is intended to be pasted
unchanged into an agent working at the consumer repository; replace only the
bracketed target.

```text
Integrate the private react-fgr GitHub release v0.2.32 into this existing
application. Use [COMPONENT_OR_ROUTE] as the first fine-grained boundary. This
is an evaluation of an experimental private release, not an npm-registry
package.

Read every applicable AGENTS.md before acting. Preserve the consumer's package
manager, lockfile conventions, Strict Mode setting, existing React root,
router, providers, unrelated plugins, and unrelated working-tree changes. Do
not edit, build from, or depend on a moving react-fgr branch.

Before editing, identify and report:
- the package manager and lockfile;
- React, framework, Vite or Next, and JSX-transform versions;
- the Vite or Next config, root entry, runtime, and SSR/hydration/RSC shape;
- typecheck, lint, test, build, and browser-test commands and their baselines;
- the selected component's complete relative component/custom-hook dependency
  closure and every ordinary React importer of that closure;
- whether the private sethwebster/react-fgr repository is accessible.

Supported consumers are Vite React applications (client-only, SSR, hydration,
or RSC through @vitejs/plugin-rsc or waku) and Next 15+ App Router applications
through @react-fgr/next under webpack or Turbopack. Pages Router, edge runtime,
and other frameworks are unsupported. Stop with the smallest concrete reason
if the application is unsupported or ownership cannot be made unambiguous.

For a Vite consumer, install exactly:
npm install "git+ssh://git@github.com/sethwebster/react-fgr.git#v0.2.32"
Never run npm install react-fgr. For a disposable evaluation, add --no-save.
After installation, run npm ls react-fgr and confirm package-lock.json resolves
the immutable v0.2.32 tag's commit, not a branch.

For a Next consumer, npm cannot select packages/next from a Git dependency.
Create a temporary detached checkout at the exact commit, run npm ci and npm
run build there, npm pack the repository root and packages/next into a temporary
directory, and install both generated tarballs with --no-save. Confirm npm ls
react-fgr @react-fgr/next. Keep the checkout and tarballs outside this consumer
and never commit them. Do not substitute a registry package or a moving branch.

Choose one small dependency-closed leaf. Follow every relative .js, .jsx, .ts,
.tsx, index, and barrel import recursively when it defines, wraps, or
re-exports a component or custom hook. Plain framework-free utilities may stay
outside. A compiled custom hook must not remain directly consumed by ordinary
React code: expand the closure, split adapters around a shared plain utility,
choose another boundary, or stop for a boundary decision. Never compile
node_modules.

For Vite, give every file exactly one JSX owner. Put reactFgr() before the React
plugin, use one include predicate for the dependency-closed set, and exclude
the identical set from @vitejs/plugin-react and every Babel, SWC, MDX, React
Compiler, or other JSX transform. Preserve unrelated plugins. Do not copy this
repository's demo-only runtimeModule or reactCompatModule overrides.

Keep source as idiomatic React and preserve public APIs, defaults, keys, refs,
events, controlled values, Effects and cleanup, context, stores, errors,
loading states, and accessibility. Do not rewrite components to signals,
accessors, h(), manual DOM operations, or internal runtime primitives. Do not
remove Strict Mode, suppress diagnostics, or broaden compiler coverage or a
bailout merely to hide a failure.

At an ordinary React-to-compiled seam, keep the existing direct JSX import and
component name. The Vite plugin inserts the module-scope bridge in generated
code before the React plugin runs. Consumer source must not import `bridge`,
rename the component for a wrapper, or bridge a third-party React component.

Temporarily enable logGraph and inspect every selected unit. Require the chosen
leaf and its local hooks to be native, or name and test every accepted compat,
bailout, foreign-component, hook-island, or diagnostic. An application-local
foreign component or cross-module-hook normally means the closure or ownership
predicate is incomplete; both are bailouts with named escapes — include the
module, pass its manifest, or useReactHook() — not prohibitions. The one hard
refusal runs the other way: ordinary React code cannot call a compiled hook,
because a compiled hook takes and returns accessors. Its closure is a connected
component of the hook-import graph; the census artifact's `hookGroups` names
each one. Disable logGraph after the audit; leave diagnostics
enabled.

After the boundary change, run the consumer's baseline typecheck, lint, tests,
and production build. Exercise every applicable behavior in a real browser:
local and derived state, controlled input, parent-to-child props,
child-to-parent callbacks, keyed lists, Effects and cleanup, context, external
stores, routing, errors, loading, SSR/hydration/RSC, and accepted islands. Under
Strict Mode, confirm one committed bridged subtree. Prove local updates preserve
DOM node identity and do not rerun component setup.

While the Vite development server is running, make and revert one visible edit
inside the compiled leaf. Confirm HMR updates that subtree without refreshing
its React parent, siblings, or an unrelated compiled root and leaves no
duplicate DOM. Compiled component-local state may reset; surrounding React
state must remain intact.

For a Next App Router evaluation, preserve the existing config and wrap it with
withReactFgr from @react-fgr/next. Use the narrowest serializable include policy
that owns the selected dependency closure. Run both the repository's normal
production bundler gate and the other supported bundler when practical. Keep a
stock React control using the same source and consumer configuration.

The candidate's Phase 7A work is incomplete. Do not claim general event parity
from controlled-input or unit-test success: propagation, all 13 frozen discrete
event types, checkpoint-failure retirement, later-event reuse, and the Phase 7A
performance comparison are still open in react-fgr issue #92. If the selected
boundary depends on one of those semantics, retain the React control, freeze a
minimal reproduction, and report it instead of widening a bailout.

Report the exact installed commit, changed files, raw and bridged exports,
compiled file boundary, mode and diagnostics of every selected unit, accepted
islands or bailouts, commands and baselines, production results, browser
behaviors, DOM/setup/HMR evidence, and any stop condition. Do not migrate the
whole root until the first boundary passes. Never mount React and react-fgr
into the same DOM root.
```

## Early integration testing

> [!IMPORTANT]
> Early builds are distributed from the private GitHub repository, not the npm
> registry. You need collaborator access to `sethwebster/react-fgr` and an
> authenticated GitHub CLI (`gh auth status`). Pin an exact release tag while
> the APIs are experimental.

### Install an early build

For a one-off test, download the packaged release and install it without adding
a persistent dependency to the application:

```bash
REACT_FGR_RELEASE_DIR=$(mktemp -d)
gh auth status
gh release download v0.2.32 \
  --repo sethwebster/react-fgr \
  --pattern "*.tgz" \
  --dir "$REACT_FGR_RELEASE_DIR"
npm install --no-save "$REACT_FGR_RELEASE_DIR/react-fgr-0.2.32.tgz"
npm ls react-fgr
```

For a persistent dependency, install the tagged private repository over SSH.
The package's `prepare` script builds `dist` after npm clones it:

```bash
npm install "git+ssh://git@github.com/sethwebster/react-fgr.git#v0.2.32"
```

Do not run `npm install react-fgr`: no package is published under that name in
the npm registry. The package is marked `private` and has a failing
`prepublishOnly` guard so an accidental `npm publish` cannot create a registry
listing.

### Start with one bridged leaf

In an existing Vite React app, keep React as the application root and compile a
dedicated directory first. Exclude those files from `@vitejs/plugin-react` so
each file has exactly one JSX transform:

```ts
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
    react({ exclude: fineGrainedFiles }),
  ],
});
```

Write and export the leaf as ordinary React source:

```jsx
// src/fgr/FastCounter.jsx
import { useState } from "react";

export function FastCounter({ initial = 0, onChange }) {
  console.count("FastCounter setup");
  const [count, setCount] = useState(initial);

  return (
    <button
      onClick={() => {
        const next = count + 1;
        setCount(next);
        onChange?.(next);
      }}
    >
      Count: {count}
    </button>
  );
}
```

Import and render the compiled leaf normally from the React-owned parent. The
Vite plugin creates the wrapper in generated code, converts ordinary React
props to reactive inputs, and keeps handler identities stable across parent
renders:

```jsx
// ExistingPage.jsx — still runs on React
import { useState } from "react";
import { FastCounter } from "./fgr/FastCounter.jsx";

export function ExistingPage() {
  const [reported, setReported] = useState(10);

  return (
    <section>
      <FastCounter initial={10} onChange={setReported} />
      <p>React parent saw: {reported}</p>
    </section>
  );
}
```

The source stays ordinary React. At build time, react-fgr aliases the raw
compiled import and binds `FastCounter` to the internal bridge. An imported
component that bails remains React. Direct named imports and default imports
are supported; namespace and member-expression JSX imports are outside this
linker.

Every relative component or custom-hook module used by a compiled leaf must
also match the plugin's `include` predicate. Relative imports are assumed to
share the compiler pipeline. Keep the first leaf self-contained, or move its
whole local component/hook dependency closure into `src/fgr`. Plain JavaScript
utilities can remain outside that directory.

Custom hooks must expose an analyzable return shape: a plain object with
explicit properties, an array, a single value, or an object whose leading
spread comes from a reactive object binding (`return { ...base, extra }`). A
spread of a non-reactive value, or one written after explicit fields, produces
a `hook-return` bailout; preserve behavior when expanding such a spread into
explicit fields.

A custom hook may also directly return another supported hook call. The
compiler forwards that hook's object, array, or value shape and preserves each
accessor, setter, and stable-value role; hook arguments keep the callee's
compiled calling convention. Hooks with no result, such as `useEffect`, cannot
be returned and refuse under `hook-return`.

Components imported from bare npm packages and local class components stay on
React through automatic islands. Unknown third-party hooks use hook islands.
Those paths preserve behavior but retain React's runtime and update costs inside
the boundary.

### Verify the boundary

1. Run the app in development and find `component FastCounter [native]` in the
   graph printed by `logGraph`.
2. Click the counter repeatedly. Its text and the React parent's `onChange`
   text should agree after every click.
3. Confirm `FastCounter setup` does not increase because of those local state
   updates. React Strict Mode may still mount the boundary more than once in
   development.
4. Review every compiler diagnostic. A graph mode of `compat` or `bailout`, or
   a warning such as `foreign-component` or `hook-island`, names code that did
   not take the fully native path.
   Two warnings are about the module rather than a unit, and both are worth
   acting on even when every component reports `native`.
   `react-import-unknown` means a React or react-dom export the compiler does
   not lower stayed imported: the call reaches React's own and may behave
   correctly, but React stays in the bundle, which for an otherwise compiled
   module is the whole saving. `react-import-inert` means the export resolves
   and does nothing, because it acts on React's tree or scheduler and compiled
   code never enters either.
5. Run the application's production build before expanding the `include` set.

Disable `logGraph` after the initial audit; diagnostics are still reported as
Vite warnings.

### Development HMR

The Vite plugin self-accepts updates to fully compiled modules. Editing a
compiled leaf or one of its compiled component or hook dependencies replaces
only the bridged fine-grained subtree; the surrounding React parent and its
siblings do not refresh. No additional HMR configuration is required.

The replacement disposes the old fine-grained graph before mounting the new
one, so component-local compiled state is reset. React state outside the bridge
is preserved. This is HMR, not React Fast Refresh state preservation.

For correctness, a module is not self-accepted when it also exposes a bailout,
class component, re-export, or other non-compiled runtime value. Vite propagates
those mixed-module updates normally so an importer never retains a stale export.
Split the compiled component into a dependency-closed module if leaf-local HMR
is important.

### Switch the application root later

After the component dependency closure has been tested, the application can
use the fine-grained root instead of `ReactDOM.createRoot`. Include application
JavaScript and TypeScript modules so custom hooks in `.js` or `.ts` files share
the compiler pipeline, and move the root setup to a no-JSX `main.ts` entry:

```ts
// main.ts
import { render } from "react-fgr/runtime";
import { App } from "./App";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");

const dispose = render(() => App({}), root);
if (import.meta.hot) import.meta.hot.dispose(dispose);
```

```ts
// vite.config.ts
import { defineConfig } from "vite";
import reactFgr from "react-fgr/vite";

const applicationFiles = /\/src\/.*\.[jt]sx?$/;

export default defineConfig({
  plugins: [reactFgr({ include: (id) => applicationFiles.test(id) })],
});
```

Do not mount React and the fine-grained runtime into the same root element.
Third-party React islands inside the compiled application are managed by the
compatibility runtime automatically.

### Current integration limits

- The supported build integration is Vite. That now includes a React Server
  Components graph through `@vitejs/plugin-rsc` — see
  [React Server Components](#react-server-components). The plugin also runs
  under Rollup unchanged and under esbuild through a small `onLoad` adapter
  (`test/non-vite.test.ts`); outside Vite there is no HMR, and the consumer
  supplies the TypeScript step and the `react-fgr` resolve condition.
- Source maps are emitted by the Vite transform, and by `rfx --source-maps`.
- The runtime renders on the client, to HTML on the server (`react-fgr/server`),
  and adopts that HTML again on the client (`react-fgr/runtime/hydrate`).
  A compiled subtree inside a React server render emits its markup inline.
  A compiled subtree that is not ready is streamed in behind React's fallback,
  and a compiled `Suspense` that suspends again on the client hydrates against
  the markup that arrived rather than rebuilding it.
- Transitions stage their state commit, preserve revealed Suspense content, and
  track React 19 async Actions, but an individual fine-grained commit is still
  synchronous rather than Fiber-style time-sliced and interruptible.
- A React island can produce a `flushSync` warning in development when a foreign
  library is already rendering. The update completes on React's schedule, and
  production builds do not log the warning.
- A React island or a bridge's children slot is hosted in `<fgr-island>` /
  `<fgr-slot>` with `display: contents`. Layout passes through, but the host is
  still an element for CSS selectors: a child combinator crossing the boundary
  (`main > header`), a sibling combinator, or a structural pseudo-class
  counting the host's slot (`li:nth-child(...)`) will not match the way the
  authored markup suggests. Use descendant or class selectors, or include the
  host (`main > fgr-island > header`). Development warns with the exact rule
  and a matching rewrite when a child combinator is defeated this way.
- This is an experimental `0.1.x` API. Pin the release tag and expand compiler
  coverage deliberately rather than enabling an entire production app at once.

## The pipeline

```
React source (JSX/TS)
        │
        ▼
   React semantic analysis        components, hooks, props, JSX
        │
        ▼
   Reactive dependency analysis   scope-aware free-variable analysis
        │
        ▼
      Reactive IR  ───────────────► the actual product
        │
        ▼
   Backend lowering               signals + DOM bindings
        │
        ▼
   Executable program
```

`src/compiler/ir.ts` is the centre of the design. A component is an ordered list
of reactive bindings plus a view tree whose leaves name what they depend on.
Nothing in the frontend knows about the DOM; nothing in the IR knows about
signals. `rfx <file> --graph` prints what was recovered:

```
component App  [native]
  signal      todos
  signal      query
  hook        useFilteredTodos -> visible, remaining
  event       toggle (snapshots todos)
  effect      tracked <- remaining
  view
    <main>
      <Stats/> remaining<-remaining total<-todos
      when <- visible
        <ul>
          each <- visible (keyed)
            <Row/> todo<-todo onToggle=fn
```

## What it decides

**Derived values are inferred, not declared.** `const doubled = count * 2` is
reactive because `count` is. Whether it earns a cache node is a compiler
decision: cheap scalar expressions are fused into their consumers, while
anything that allocates, calls, or feeds more than one consumer gets a `computed`
node. `useMemo` still works and is honoured, but it is now a hint — the compiler
reports when it is unnecessary.

**Effect dependencies are inferred from the body.** The dependency array is no
longer the source of truth. `[]` is still respected: it means React's mount
snapshot, and the compiler says so rather than silently making it live.

**Props are reactive inputs, not per-render snapshots.** A parent passes
accessors, so a child updates without the parent rebuilding anything. Handler
props (`onX`) stay plain functions on both sides of the boundary.

**Lists are keyed collections.** `items.map(item => <Row key={item.id} …/>)`
becomes a keyed collection: a row that keeps its key keeps its DOM nodes and its
reactive scope, so a reorder moves nodes and an unrelated edit touches nothing.

**Conditionals are reactive regions.** `{cond ? <A/> : <B/>}` re-creates content
only when the condition's truthiness flips. Nested conditionals get their own
slots, so an inner flip does not rebuild the outer branch.

**Custom hooks become graph fragments.** A hook is compiled once into signals
and derived nodes; the call site destructures accessors. The hook costs nothing
per update.

## Snapshot semantics

This is the hard part, and it is treated as a design constraint rather than an
edge case. React freezes props and state for the duration of a render, and every
handler closes over that frozen view:

```jsx
function handleClick() {
  setTimeout(() => console.log(count), 1000);   // logs the count from *this* render
  setCount(count + 1);
}
```

Naively rewriting `count` to `count()` changes the meaning. So every imperative
body — event handler, effect, callback — reads the reactive values it needs
**once, on entry**, and uses those locals throughout:

```js
const handleClick = () => runEvent(() => {
  const _$count = readSource(count);
  setTimeout(() => console.log(_$count), 1000);
  writeSource(count, _$count + 1);
});
```

This reproduces React exactly, including the parts people find surprising:
reading state after writing it in the same handler yields the old value, a `[]`
effect keeps its mount-time capture, and an `async` body sees the values from
when it started. It also makes tracked effects work across `await`, because
every read happens synchronously at entry.

## Compilation outcomes

Compilation is per-unit and granular. One incompatible component does not stop
the rest of the file.

| mode | meaning |
| --- | --- |
| `native` | the transformation provably preserves the relevant semantics |
| `compat` | lowered, with a warning about something that differs |
| `bailout` | not lowered; kept on React and mounted behind a compatibility boundary |

The compiler refuses rather than guesses — in both directions. A capitalized tag
must resolve to something whose execution model is known: a compiled component,
a runtime-provided one, a relative import (compiled by the same pipeline), a
declared React unit (a class component), or a bare package import
(islanded, with a warning). Anything else is a compile error, not a runtime
crash. Render props, JSX assigned to `const` locals, and local JSX-returning
helpers compile as views; JSX that escapes into positions the module cannot
see (opaque calls, mutated collections, handler captures), unknown hooks and
reassignable reactive bindings all produce diagnostics naming
the reason and the supported rewrite.
Spread and rest props compile: `function Field({ label, ...rest })` binds a
reactive remainder record, `<input {...rest} />` reconciles the merged
attribute set in source order (later-wins, as React merges), and a spread onto
a component forwards the record through the ordinary prop seam — an island
receives plain values. A statically keyed read off the binding (`rest.value`,
`rest["aria-label"]`) compiles too, reactive per key and `undefined` for a key
the record does not carry, so the common wrapper that reads one prop and
forwards the rest compiles whole. When a host element has no explicit child
list, a winning `children` key from the merged spread materializes at that host;
later spreads may add or remove it. Explicit JSX children keep their own insert
path and override a spread's `children`, as React does. The merged path also
keeps React's host invariants: void elements reject children or raw HTML, and a
non-null `dangerouslySetInnerHTML.__html` cannot coexist with either spread or
explicit children. What `rest-props` still refuses is where a remainder record
and a plain object differ: a computed key,
enumeration (`Object.keys`, spreading into an object), and handing the record
to an opaque call. JSX spread children keep their `spread-child` refusal since
`{expr}` renders an array identically.


### The compilation census

Every unit's mode and every deopt's diagnostic is computed on every build; the
census folds them into one artifact so a deopt regression cannot pass silently
(turning a native component into a bailout preserves behavior and fails no
test — the census is what notices). Both integrations emit a one-line summary
at build end:

~~~
react-fgr: 11 native, 1 compat · 1 island
~~~

Set `census` to also write the JSON artifact — counts by mode, islands keyed
by import specifier, React-fallback modules each with the diagnostic that
caused it, the per-module unit list, and `hookGroups`:

~~~js
// next.config.mjs
export default withReactFgr(config, { census: "react-fgr-census.json" });
// vite.config.ts
reactFgr({ include: ..., census: "react-fgr-census.json" })
~~~

`hookGroups` answers the question that otherwise costs one silent runtime
failure per edge: **which modules have to be included or excluded together.**
A compiled hook takes and returns accessors, so ordinary React code cannot call
one and compiled code cannot call React's — ownership travels across a hook
import in both directions. The unit you can move is therefore a connected
component of the hook-import graph, not a file, and each module's `hookEdges`
records the local modules it takes a hook from. A group names modules the build
never compiled too: an excluded sibling a compiled module needs is exactly the
file you have to decide about.

~~~json
{ "hookGroups": [["app/panel.tsx", "app/use-thing.ts"]] }
~~~

For CI, commit a known-good artifact and point `censusBaseline` at it. The
build fails when a unit that was native regresses or a compiled module falls
back to React; new files, removed files and removed units are development,
not regressions:

~~~js
export default withReactFgr(config, { census: "react-fgr-census.json", censusBaseline: "census-baseline.json" });
~~~

Console notes: diagnostics print once per file *content* — not once per
layer, environment, or watch rebuild — and `info:` advice stays out of the
console (it remains in the census). By default both integrations collect
advisory diagnostics during a compile and print one grouped block instead of
interleaving warnings with the bundler's own output: the Vite plugin prints
it at build end, and the Next integration appends events to a sidechannel
file that the main process watches, rendering a block after each dev compile
burst and exactly one at build end — under Turbopack and webpack alike, even
though a Turbopack loader worker's console is never forwarded outside a
loader call. Fatal diagnostics still fail the compile inline. Set
`diagnostics: "inline"` to keep per-transform warnings instead:

~~~js
// next.config.mjs
export default withReactFgr(config, { diagnostics: "inline" });
// vite.config.ts
reactFgr({ include: ..., diagnostics: "inline" })
~~~

## React semantics without React

React's semantics do not require React's runtime — they are contracts, and each
one is implemented natively on the graph:

| React construct | native implementation |
| --- | --- |
| `useReducer` | a signal folded by the transition function |
| `createContext` / `Provider` / `useContext` | dynamic scoping over the owner tree; the value crosses as an accessor, so consumers update fine-grained |
| `useSyncExternalStore` | a subscription writing a signal |
| `useTransition` / `useDeferredValue` | staged Transition commits, React 19 async-Action pending lifetimes, and a trailing signal |
| `useOptimistic` | an urgent overlay on its source, dropped in the Transition that settles the outstanding Actions (fulfilled or rejected) |
| `useActionState` | a serialized Action queue: dispatches run in order from the previous result, pending covers the queue, and the final state publishes when the Actions settle; failures reach the component's error boundary |
| `useEffectEvent` | an untracked function reading live state; the Effect that calls it never re-subscribes to it |
| `useId` | the component's position in the owner tree, so an unrelated mount does not shift it |
| `useImperativeHandle` | a layout-phase handle assignment — box or callback ref — cleared on dispose |
| `forwardRef` | unwrapped: the inner function compiles natively with `ref` read from props; a `ref = null`/`ref = undefined` default unwraps too, and remaining pattern shapes island with the shape named |
| `Suspense` / `use()` / `lazy` | the boundary owns its DOM range and evaluation; after reveal, an urgent suspension hides content in place (React's `display: none`), disconnects layout Effects and refs, keeps state and passive Effects, and retries only the sink that suspended; Transitions retain revealed content |
| `ErrorBoundary` | a persistent catcher scope owning its DOM range: setup, Effect, cleanup, ref, and Action failures in the subtree route to it, including failures raised while the subtree is being deleted |
| `createPortal` → `<Portal>` | insertion into a foreign parent, ownership retained; the call form lowers too, so `react-dom` leaves the bundle. Compat note (`portal-events`): portal children live in the container's real DOM tree, so their events bubble to the container's DOM ancestors — not through the component tree, as React's synthetic events do |
| `<form action={fn}>` / `formAction` | the submit is intercepted, the action runs as an Action with the form's `FormData`, and the form resets to its defaults when it settles; a `formAction` on the submitter overrides the form's, and then the submitter's own name and value stay out of the `FormData`, as they do in React |
| `memo` | the identity — there are no re-renders to skip |
| URL and handler-name protections | a `javascript:` URL in `src`/`href`/`action`/`formAction`/`xlink:href` is neutralized, and an attribute that looks like a handler but is not one (`onclick`, `ONCLICK`) is dropped with a diagnostic instead of becoming inline script — on the client, in static templates, and in server output |

Handlers are batched: effects observe only the final state of an event, exactly
as React batches. `forwardRef` is unwrapped to the plain component React 19
already accepts — ref is a prop — so those units compile natively. Class
components are React's execution model by nature; the compiler transforms their
JSX, rewrites their React API references, and mounts them as islands
automatically — legacy code keeps working without edits.

Structural work is owner-ordered. When one batch updates a child and removes its
ancestor, the ancestor disposes the branch before any queued child derivation,
Effect, or DOM sink can run. Commit work is phase-ordered: insertion Effects run
after DOM attachment but before refs, refs attach before layout Effects, and
passive Effects follow layout Effects. Commit-phase setups run in React's
commit traversal order — post-order over the owner tree, a host element's ref
after its subtree and before the owning component's layout Effects — and
deletion cleanup is parent-to-child, with layout cleanup before DOM removal and
passive cleanup after it. On a passive update, every old cleanup completes
before any new setup begins, and a state write from a layout Effect re-runs the
layout phase for the new state before any passive Effect observes it.

Failures are isolated the way React isolates commit-phase errors: a throwing
Effect, cleanup, or ref callback is offered to the nearest boundary; if none
handles it, the rest of the queued work still runs and the error is rethrown
once the flush completes (several uncaught failures surface as one
`AggregateError`). No dirty node is dropped from a queue by a sibling's failure.
A failure raised while a subtree is being deleted goes to the nearest boundary
above the deletion, and an Action's synchronous throw or rejection goes to the
nearest boundary of the component that called `useTransition` (dropped once
that component has unmounted), both as React 19 does.

These claims are checked differentially: `test/differential/` runs each fixture
under React 19 and under the compiled runtime and asserts identical Effect
traces and DOM. Known, deliberate divergences of the fine-grained model:

- an individual commit is synchronous, not time-sliced;
- passive Effects observe the latest committed state — where React re-renders
  for an intermediate state and runs the passive Effect for it too, the runtime
  runs it once with the final state;
- a hidden Suspense subtree defers its structural updates until reveal, as
  React does; a top-level node inserted into hidden content while it is hidden
  (only possible through a Suspense retry) appears immediately;
- across the React bridge seam, compiled subtrees mount from a microtask after
  the React commit that created their hosts: on mount, the React parent's
  layout and passive Effects precede the compiled children's, and Strict Mode
  does not double-invoke compiled Effects; update, deletion, remount, and root
  unmount match React's order (`test/differential/bridge.test.ts`);
- a thenable that escapes every compiled boundary inside a bridged subtree —
  a runtime `lazy` rendered by a bailed-out parent under React's `Suspense`,
  or a compiled `use(promise)` at the bridge root — suspends through React's
  nearest boundary: React shows its fallback and hides the host, and the
  subtree is rebuilt once when every pending thenable has settled
  (`test/react-island.test.ts`, `test/vite-bridge-suspense.test.ts`);
- a runtime `lazy` decides how to run what it loaded: the compiler marks every
  lowered component, so a compiled target is called in the compiled
  convention and an unmarked one — a bailout, or a module outside the include
  set — is islanded and rendered by React, hooks included. A pure-native
  application that lazy-loads a React component must import
  `react-fgr/runtime/react` once so islands can mount; `lazy` names that
  requirement in its error rather than calling the component;
- fixtures must be render-count-agnostic: React re-runs a no-dependency Effect
  and re-attaches an inline ref callback on every parent render; there are no
  re-renders here;
- a `useCallback`'s identity is stable for the life of the component, where
  React returns a new function when its dependencies change. An Effect keyed on
  the callback therefore runs once here and again in React. The reason React
  changes the identity is to stop a stale closure being called, and a compiled
  callback reads its inputs through the graph, so it is never stale: calling it
  gives the same answer either way, and only the Effect count differs
  (`test/differential/core-hooks.test.ts`);
- an argument guard (`if (typeof x !== "boolean") throw ...`) becomes a render
  effect: eager at setup, re-checked when its test changes. The guard's error
  reaches the same boundary React's would, and reaches it *first*, so the error
  a boundary sees is React's. What differs is how many times it hears about it:
  React abandons the render at the guard and never evaluates the lines below,
  while the guard here has no dependency edge to them, so a binding that reads
  the now-invalid argument still evaluates and can throw on its own. One bad
  update can therefore call `onError` more than once. The fallback and the torn
  down subtree are the same either way
  (`test/differential/compiler-coverage.test.ts`, asserted against React 19);
- adjusting state during render is not supported and will not be. React's idiom
  for reacting to a changed prop — compare it to state, call a setter in the
  body, and let React discard the in-flight render and start over — has no
  in-flight render to discard here, because a compiled body runs once. The
  `control-flow` diagnostic names it, in a message chosen by the shape the
  analyzer matched (`test/throw-guard.test.ts`, "what control-flow says").
  `usePrevious` and `useIsFirstRender` are the shape, and the second returns a
  render *count*, which follows from the entry above it. Both have a rewrite
  that compiles; the `JOURNAL.md` entry of 2026-08-19 gives it.

## Server rendering

`react-fgr/server` renders compiled components to HTML without a DOM:

```ts
import { renderToString } from "react-fgr/server";
const html = renderToString(() => App({}));
```

The same compiled code runs; only the document changes. `server-dom.ts` is an
object-tree implementation of the slice of the DOM the runtime uses (clone a
parsed template, walk it, insert nodes, set attributes and text), so there is no
second renderer to keep in step and no jsdom in the dependency list. Setup runs
exactly as in the browser — signals, conditionals, lists, context, Suspense
fallbacks — and nothing is committed: Effects, layout Effects and refs never
run, as in React's server renderer. `test/differential/server.test.ts` asserts
the markup against `react-dom/server` for elements, state, conditionals, keyed
lists, form controls, context, style objects, SVG and escaping.

A compiled component rendered *inside* a React tree needs one extra step, because
React's own server renderer never runs the layout effect a bridge mounts in —
without it the page arrives with a hole where the compiled part should be. Wrap
React's render:

```ts
import { renderToString as reactRenderToString } from "react-dom/server";
import { renderBridged } from "react-fgr/server";

const html = renderBridged(() => reactRenderToString(<App />));
```

Inside that window every bridge renders its own subtree to markup and hands it
to React, and the client adopts it on hydration. Outside it, a bridge behaves
exactly as before, so a client-only build is unaffected.

A framework that owns the call to `react-dom/server` needs no wrapper: the
window opens by itself, because the build says which realm it is. The Vite
plugin injects `declareServerEnvironment()` into every module it compiles for a
server environment, and that declaration — not a run-time guess — is what opens
the window. A realm with no `document` at all is still taken as a server, since
that can never be a browser; but the absence of a document is only *sufficient*
evidence, never necessary, and a server that has a DOM loaded used to be read as
a browser and emit an empty host with no error. `renderBridged` stays for a
bundle that deliberately holds both halves, and a hand-assembled server entry
can call `declareServerEnvironment` from `react-fgr/server` itself.

A `<form action={fn}>` rendered on the server carries an inert sentinel in its
`action`, as React's does, so a submit that arrives before the page has hydrated
cannot navigate away and lose the page. The markup also carries a small inline
script, once per render pass and only when that pass rendered a function Action,
which catches such a submit and parks it; the Action runs it when hydration
attaches it. The submitter's own name and value are in the `FormData`, and a
form whose action is a real URL is left alone.

The script deletes itself as it runs, so what hydration adopts — this runtime's
or React's, around a bridged subtree — is the markup the server wrote. React
does the same job by injecting into a document preamble it owns; this renders a
subtree inside someone else's document and has no preamble to write to.

Two options on the server renderer cover the awkward cases:

```ts
renderToString(() => App({}), { nonce });                  // strict CSP
renderToString(() => App({}), { formReplayScript: false }); // no inline scripts
```

With the script off, a submit before hydration is lost unless you place
`FORM_REPLAY_SCRIPT` — exported from `react-fgr/server` — yourself. Both options
also apply to every bridge inside a `renderBridged(render, options)` window.

A React island — a component the compiler could not lower — renders too, given
one import in the server entry:

```ts
import "react-fgr/runtime/react-server";
```

That is where `react-dom/server` lives, kept out of the browser bundle it would
cost a great deal and buy nothing. Its markup passes through untouched, and on
the client the island's container is handed to `hydrateRoot`, so React adopts
what it wrote. A compiled provider's context reaches the island during the
server render, as it does in the browser. Without that import an island is
refused by name rather than dropped: a page missing a section is worse than a
build that stopped.

A server render is one synchronous pass, so a compiled `Suspense` can only emit
its fallback there — nothing reveals it later. The renderer reports what the
pass waited on, and a bridge suspends outward to React's nearest boundary, which
does stream: the shell ships with React's fallback and the compiled markup
arrives behind it. Two consequences worth knowing. The fallback the browser sees
is React's rather than the compiled boundary's, and the retry re-renders the
whole bridged subtree rather than the one boundary that waited — the runtime
hands React a single string, so that is the finest seam available.

See `reviews/plans/2026-08-16-rsc-ssr-followup.md` for the rest.

## Hydration

`hydrate` adopts that markup instead of rebuilding it:

```ts
import { hydrate } from "react-fgr/runtime/hydrate";
hydrate(() => App({}), document.getElementById("root"));
```

### More than one root

`useId` numbers a component by its position in the owner tree, and nothing sits
above a root to tell two of them apart. Two roots rendering the same component
at the same position therefore generate the same ids, and a `<label htmlFor>`
ends up activating the other root's input. Give each root its own prefix:

```ts
render(() => Cart({}), cartEl, { identifierPrefix: "cart" });
render(() => Search({}), searchEl, { identifierPrefix: "search" });
```

`renderToString` and `hydrate` take the same option, and the two sides of a
hydrated root must be given the same value or the ids the client computes are
not the ones the server wrote. Nothing refuses that — hydration compares tags
and text, not attributes, so the client's own bindings quietly replace both the
`id` and the `htmlFor`, which stay consistent with each other but no longer
match the markup.

A single-root application needs none of this: the default is empty and the ids
are what they have always been.

## Hydration options

It needs the build compiled `hydratable` — `reactFgr({ hydratable: true })` in
Vite, or `rfx --hydratable` — which numbers the anchor comment behind every
dynamic slot. That number is what lets the client tell the server's *content*
from the template's own markup, and a build without it is refused by name
rather than misaligned.

The mechanism follows from how compiled output is shaped. Generated code pins
every node reference before any slot is filled, walking the pristine clone,
because an insert would shift the positions it is about to use — so a filled
server tree cannot be walked by that same code. Hydration therefore restores the
shape the code expects: it claims the server's node, lifts each slot's content
out of it, and hands back the emptied node; whatever fills that slot then claims
the very same nodes. Nothing is created and nothing is parsed. Text that the
HTML parser merged across an anchor is split apart on the way.

Everything after that is an ordinary mount: Effects, refs and commit ordering
run as they do on the client, event delegation attaches to the server's own
elements, and updates stay fine-grained — reordering a keyed list moves the rows
the server sent rather than rebuilding them. A mismatch throws, because a
renderer that quietly rebuilds turns a server/client divergence into a page that
merely renders slowly, which is how such bugs survive.

## React Server Components

RSC is not one module graph but three, and the whole integration is the question
of which graph owns which file. `@vitejs/plugin-rsc` gives Vite those graphs as
environments, and that is what makes this work: the answer no longer has to be a
property of a file, which it never could be.

```ts
// vite.config.ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import rsc from "@vitejs/plugin-rsc";
import reactFgr from "react-fgr/vite";

const compiled = /\/src\/client\/.*\.[jt]sx?$/;

export default defineConfig({
  plugins: [
    reactFgr({ include: (id) => compiled.test(id), hydratable: true }),
    react({ exclude: compiled }),
    rsc(),
  ],
});
```

Three rules follow, and the plugin applies all of them itself:

**Server Components are React's.** Any environment that resolves with the
`react-server` condition is left completely alone — nothing in it is compiled,
no resolve condition is added to it, and no server-rendering import is injected
into it. A Server Component is never a candidate for compilation, so a broad
`include` predicate costs nothing there. The condition is React's own name for
that graph, so this holds for any RSC integration, not just this plugin's
environment naming.

**`"use client"` is the seam React resolves across.** In the rsc graph the
directive makes the module a set of client references; in the ssr and client
graphs it is loaded for React to render. A compiled component returns DOM rather
than a React element, so a compiled module carrying the directive publishes its
components through `bridge` instead:

```jsx
// src/client/Counter.jsx — you write this
"use client";
import { useState } from "react";

export function Counter({ label }) {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{label} {count}</button>;
}
```

```js
// what the ssr and client graphs load
"use client";
function Counter(props) { /* compiled */ }
export { _$bridge_Counter as Counter };
const _$bridge_Counter = bridge(Counter);
```

The raw function keeps its name, so a compiled component *inside the same
module* still calls it directly — the seam is the export, not every reference.
An importing module is told the export is React's, so a compiled parent
elsewhere islands it rather than calling it. This is on exactly when the build
has a `react-server` environment, because only there does the directive divide
one graph from another; `clientBoundary` overrides the detection, and `rfx
--client-boundary` does the same for the CLI.

**The server pass emits markup, and the client adopts it.** React's server
renderer never runs the layout effect a bridge mounts in, so the bridge renders
its subtree itself and hands React the result as raw HTML. Build with
`hydratable: true`; the mount then claims the server's nodes instead of
rebuilding over them. Both registrations — server rendering and hydration — are
injected into the modules the plugin compiles, so a framework that owns its own
entries (waku owns both) needs nothing from the application.

What this buys is worth stating plainly. A Server Component's props cross into a
compiled component and change it, while the compiled component keeps its own
state, keeps the DOM nodes the server sent, and does not re-run — including
across a whole fresh RSC payload, where React re-renders the entire tree above
the seam. `examples/rsc` is that arrangement end to end, and
`test/rsc.test.ts` asserts each of those claims against a real dev server in
Chromium.

```bash
npm run demo:rsc
```

Not yet: `"use server"` functions declared inside a compiled module
(they are plain async functions and work through `useActionState`, but the
directive-in-a-compiled-module case is untested), and a compiled module that
re-exports a component from a sibling across the `"use client"` boundary.

## Next.js

Next 16 App Router works end to end — Server Components, SSR, hydration,
server actions — on both of Next's bundlers, Turbopack (the default) and
webpack. Install from the pinned release (two commands, no clone):

```bash
gh release download v0.2.32 --repo sethwebster/react-fgr --pattern "*.tgz" --dir /tmp/fgr
npm install --no-save /tmp/fgr/react-fgr-0.2.32.tgz /tmp/fgr/react-fgr-next-0.1.14.tgz
```

Then one wrapper in `next.config.mjs` — the only change the app needs:

```js
import { withReactFgr } from "@react-fgr/next";

export default withReactFgr({
  // your Next config
}, {
  // Optional. This exact constraint is serialized into the loader's
  // ownership plan, so sibling resolution and both bundlers agree.
  include: /\/src\/.*\.[jt]sx?$/,
});
```

Next include constraints must be serializable: use a `RegExp`, path string, or
path string array. A callback cannot run in Turbopack workers and is refused
instead of producing a different ownership decision in each graph. Both
bundlers send every client module through the ownership audit; excluded files
return unchanged on React, while invalid hook-convention edges are refused.

The integration is its own package, `packages/next` in this repository, with
`react-fgr` and `next` as peers. Separate on purpose: it is the piece that
would be upstreamed once react-fgr ships as a default, and a coherent package
is what an upstream can absorb.

The application itself contains no react-fgr code at all. Server Components
stay React's; each included `"use client"` module compiles, and what it exports
is already a bridge under the original name, so React's RSC payload renders it
untouched. Set `REACT_FGR=0` and the same source is a stock Next app on
mainline React — `test/next-store.test.ts` runs one purchase flow through both
builds of `examples/next-store` and holds every observable equal.

The rules that fall out of Next's constraints:

- **Both bundlers, differently informed.** Under webpack the loader reads the
  module layer directly. Turbopack gives a loader no layer — instead the
  wrapper installs rules whose *conditions* split the browser graph from the
  node one and match only files that open with `"use client"`. The rsc-graph
  copy of a client module compiles too, harmlessly: Turbopack's
  client-reference proxy takes only the directive and the export names, and
  compiled output preserves both.
- **`useRouter`, `usePathname`, `useSearchParams`, `useParams` and the
  selected-layout-segment hooks compile natively.** Next's
  own hooks are context reads of plain values, so `@react-fgr/next/navigation`
  re-expresses them through the bridge's React-context seam — seeded during
  React's render on the server and the client, kept live by a real consumer, so
  a navigation re-renders exactly the compiled computations that read the
  router. The loader ships the manifest and rewrites the import in compiled
  output only; the application keeps importing `next/navigation`.
- **A module holding any other hook island stays on React, whole.** Next
  server-renders every client component, and a hook island is client-only, so
  the loader leaves such a module to SWC in both graphs, with a warning. It
  behaves exactly as it does in the stock app.
- A module left on React for any reason that imports a compiled sibling's
  *hook* is refused before fallback code can return. Include and exclude feed
  the same immutable plan as sibling resolution, so excluding the complete
  shared-hook convention closure is deterministic rather than a silent calling
  convention mismatch.
- Editing a compiled module under `next dev` hot-swaps it through Fast
  Refresh, on both bundlers: the bridge remounts its subtree when the compiled
  function's identity changes. Sibling components and React state survive;
  the edited component's local state resets, as under Vite HMR.


### The `next/link` adapter

`Link` is the most common island in any compiled Next app. When a module's
only `next/link` binding is the default import, the loader compiles `Link`
natively and rewrites the import to `@react-fgr/next/link` — a
compiled-convention shell around Next's own internals: the prefetch
scheduling (`mountLinkInstance`, `onNavigationIntent`) and navigation
dispatch (`dispatchNavigateAction`) are Next's code, imported and executed
unchanged, so click semantics (modified clicks, `target`, `download`,
external URLs, `replace`/`scroll`, `onNavigate`) and prefetch policy match by
construction. The example store's purchase flow drives a real `Link` click
through both bundlers and mainline React and requires identical behavior.

Stated limits: `legacyBehavior` throws (deprecated in Next; its
child-cloning contract has no compiled equivalent), and a module importing
`useLinkStatus` keeps the real `next/link`, whole.

### The `next/image` adapter

Same treatment, same gate: a module whose only `next/image` binding is the
default import compiles `Image` natively via `@react-fgr/next/image`. All of
Image's real logic is Next's pure `getImgProps` plus the default loader,
imported and executed unchanged — srcset math, `sizes`, `fill` styles, blur
placeholders and the priority preload (`ReactDOM.preload`, emitted into the
server stream during SSR exactly as Next's own component does). The image
config resolves through the same chain (`__NEXT_IMAGE_OPTS` define, then the
bundler's `ImageConfigContext` instance supplied by the loader preamble,
then the defaults). The example store renders an `Image` through the adapter
and the real component and requires identical output across all three arms.
A module importing `getImageProps` keeps the real `next/image`, whole.

## Third-party libraries

A dependency's relationship to the compiler depends on what it exports, and
each kind has a defined path:

| kind | examples | path | cost |
| --- | --- | --- | --- |
| plain JS | lodash, date-fns, zod | works as-is; calls are opaque, results reactive if their inputs are | none |
| framework-agnostic stores | zustand vanilla, query-core, xstate | `useSyncExternalStore` → a signal; updates flow fine-grained | none — better than in React |
| hooks with a **manifest** | any package shipping shape metadata | compile natively, accessors in and out | none |
| hooks in the **built-in adapter table** | `useQuery`, `useStore`, `useForm`, `useSelector`, `useAtom`, react-use, usehooks | compile natively; info diagnostic names the adapter | none |
| hooks with **unknown shape** | anything else from a bare package | **hook island**: runs inside a hidden React root, re-runs when its arguments change, result published as one signal | React in the bundle; the hook's own React cost |
| packages shipping a **compiled build** | any package published with `rfx build` + the `react-fgr` export condition | components and hooks compile natively | none |
| component libraries | MUI, Radix, react-select | auto-islanded, with a warning | React in the bundle; a pocket of React's model |
| runtime-coupled | react-router, framer-motion, DevTools | island only; not portable in principle | same |

The compiler resolves an imported hook in that order — manifest, adapter
table, island — and always says which it chose. `useReactHook(hook, ...args)`
is the explicit form for anything you want islanded on purpose (no warning).
Unknown hooks stop being a compile error and become a stated cost; the escape
hatch is named in every diagnostic that still refuses.

**Manifests are generated, not written.** The compiler already recovers the
shape of every hook it compiles and the mode every component compiled to; that
*is* the manifest. `compile()` returns it, `rfx <file> --emit-manifest --as
<package>` prints it for one file, `rfx build` writes a package's, and the Vite
plugin's `onManifest` hands you every compiled module's hook manifest keyed by
path:

```json
{ "counter-lib": {
    "hooks": { "useCounter": { "shape": "object", "fields": { "count": "accessor", "increment": "value" } } },
    "components": { "Counter": "native" } } }
```

The existing `manifests` option also accepts optional `sources` policies beside
`hooks`. They let a state library register native stores for compiled, owned
path reads without requiring a consuming hook. The library retains its writes,
equality, batching and cleanup semantics. See the packaged
[external source contract](docs/external-sources.md) for configuration, adapter
obligations and the supported scope.

Consumers pass manifests as `manifests` to the plugin, or `--manifests` to
`rfx`.

### Publishing a compiled build

A manifest alone cannot un-island a component: the consumer needs the
component's *compiled* code, which means the library ships one. `rfx build`
produces it, and a standard export condition delivers it:

```bash
rfx build src --out dist/fgr --as @acme/ui --strict
```

```json
{ "exports": { ".": { "react-fgr": "./dist/fgr/index.js", "default": "./dist/index.js" } },
  "react-fgr": "./dist/fgr/manifest.json" }
```

`rfx build` compiles the whole tree (keeping file names, so the package's own
tsc/bundler step runs after it) and writes `manifest.json` describing the entry
module's exports, following re-export barrels. `--strict` fails the build when
any unit stays on React, so a library can gate the compiled artifact in CI.

The manifest carries an `abi`: the calling convention the artifact was compiled
against — accessor props, hook field roles, the component call shape. A consumer
whose compiler speaks a different one refuses the package with a fatal
diagnostic rather than calling it with arguments it cannot understand, which
would corrupt silently instead of failing. A manifest with no `abi` is the first
convention, which is what every manifest written before this field existed is.

The consumer changes nothing: the Vite plugin adds `react-fgr` to
`resolve.conditions` and reads the `react-fgr` field of every installed
dependency, so a package that ships a compiled build is called directly and one
that does not resolves to its React build and islands, exactly as before.

### Compiling a dependency that ships no compiled build

Most packages never will. `rfx compile-deps` compiles what is actually
installed — the transpiled ESM build in `node_modules` — and writes the result
to `node_modules/.fgr`:

```bash
rfx compile-deps usehooks-ts zustand
```

```
usehooks-ts -> node_modules/.fgr/usehooks-ts (1 file(s)); 7 of 32 unit(s) compiled, 25 stayed on React
  react   hook useEventListener — reactive-statement
  react   hook useLocalStorage — hook-params, reactive-statement
  …
  reasons: 19 reactive-statement, 16 hook-params, 5 control-flow
```

The result is partial, and the report is the deliverable: every export that
stayed on React, the diagnostic that kept it there, and a ranked tally. A
package used to have to be all-or-nothing here, because a seam inside a
dependency would sever the context its exports share; that is no longer true,
so a package compiles as far as it can and the rest islands.

**The redirect is per importer, and that is the point.** A compiled hook takes
and returns accessors, so React code in the same application has to keep
resolving the package it always did. The plugin sends only a *compiled*
importer to the vendored build; an export condition could not express this,
because a condition is a property of the graph rather than of who is asking.
Only the package's own entry is redirected — a subpath import resolves to the
installed package and islands, which is what it is.

Nothing is compiled during the bundle. A dependency is someone else's code, and
changing how it executes should be something you can see, diff and revert;
`node_modules/.fgr` is a directory you can delete. If any part of a package
would emit code that cannot execute, none of it is written — half a vendored
build is strictly worse than the React package it replaced.

**Inside one application, none of this is needed**: the Vite plugin resolves
`import { useThing } from "./hooks"` automatically — a sibling module that has
not been transformed yet is analyzed on demand, so cross-module hooks compile
natively regardless of build order. `examples/xmod` is a two-file demonstration
that ships 15.1 KB raw / 5.0 KB brotli with no islands and no React.

## Ecosystem libraries, proven

`test/ecosystem-state.test.ts`, `test/ecosystem-ui.test.ts` and
`test/ecosystem-guarantees.test.ts` build sample apps against the real
packages — zustand, jotai, valtio, Redux Toolkit + react-redux, immer,
TanStack Query, TanStack Table, SWR, react-hook-form, react-router,
react-select, Radix, react-hot-toast, framer-motion, react-use, usehooks-ts,
react-i18next, date-fns — and assert three things for each: it works, the
compiled units stay `native`, and values that cross the boundary agree.

`examples/ecosystem` is a runnable composite: zustand + TanStack Query +
react-router + react-hook-form + date-fns in one app. Its on-page counter shows
compiled components running **once** (`App 1 · Nav 1`) across navigation, cart
updates and form submission.

The guarantee tests are adversarial: two independent readers of one store (a
native subscription and a hook island, or two islands) record what every
effect observed during an update, and assert no observation ever disagreed.
That found and fixed real tearing — hook islands published on React's
schedule while native subscriptions ran synchronously. The runtime now drains
React's sync lane before our effects observe, holds effect flushing across a
React commit, and renders every top-level island into one shared root so hooks
woken by one notification commit together.

One dev-mode wrinkle: when a foreign library render is already in flight,
React refuses our synchronous mount and logs a `flushSync` warning. It does
not throw; the value arrives on React's schedule and the optional reads cover
it. Production builds do not log it.

## The compatibility boundary

A bailed-out component keeps React's execution model. The compiler transforms its
JSX to `React.createElement` — so the emitted module is still valid JavaScript —
and wires it to the graph at a defined seam, in both directions:

```
fine-grained application
        │  island(Legacy, { count: () => count() })
        ▼
 React compatibility island
        │  bridge(Leaf)
        ▼
fine-grained application
```

`island()` mounts a React root and reads its props inside an effect, so the
island re-renders exactly when a value it was given changes — which is what a
React component expects. `bridge()` goes the other way: each prop becomes a
signal written on every React render, and handlers get a stable identity, so a
compiled subtree keeps updating fine-grained even though its React parent
re-renders wholesale. When analysis proves that incoming bridge children reach
mixed compiled host topology, lowering marks the raw component with
`react-fgr.react-owned-slot` without changing its native execution mode. The
bridge runs the compiled graph against an object DOM and projects that snapshot
as ordinary React elements. React therefore owns the exact host closure in the
outer server render, during hydration, and on later commits; compiled state and
effects stay active but mutate only the object graph. A committed external store
publishes those mutations, another publishes later React children, and commit-
phase effects wait until React has attached projected refs. The client prepares
that graph once during hydration and commits the same instance. Opaque Suspense
fallbacks, reveals, errors, and retries stay in React, and later RSC children do
not reset compiled shell state or setup. The older hosted
portal remains only for child positions that lack this proven mixed projection.

Context crosses too, in both directions and live. A context created here is also
a React context, so a bailed-out component reads it with `useContext` and
provides it with `<Ctx.Provider>` exactly as it always did, while compiled code
reads the same object through the owner tree. Wherever a provider and its
consumer end up on opposite sides of the seam, the nearer provider wins — the
same rule React applies within one tree. Generated bridges carry statically
known context identities (including identities used by imported compiled
hooks) and read their fixed list with public `useContext`. React 19's loop-safe
`use(Context)` handles a context first discovered during a server pass; React
18 requires that server identity to be statically named or passed directly.
React-provider updates
publish to compiled consumers only from layout commit, so an abandoned render
cannot leak a speculative value. Server bridges use the same public read rather
than React renderer-private value slots.

JSX that escapes through a foreign render callback crosses as a React value.
Ordinary helper/API functions emit `React.createElement`, while compiled
components referenced by that JSX remain compiled behind one stable bridge. A
compiled component or hook can contain the foreign callback and stay lowered
(`compat`) with a `callback-adapter` diagnostic; unrelated declarations remain
native. A compiled view calling an ordinary JSX-producing helper adapts only
that returned React value through a narrow island.
Promise/timer/event callbacks that return JSX are refused until their invocation
phase is explicit, and an opaque DOM sink must declare a DOM contract.

On the server, a stateless client component whose complete stable view is one
linear all-foreign React descriptor chain composes directly in the outer React render.
This covers provider wrappers and compound package wrappers such as a Portal
around Content: exact forwarded children keep Flight and context identity and
hydrate in place without `fgr-slot`, a nested root, or detached rendering.
Components with compiled DOM, sibling or conditional topology, transformed
children, state, effects, or other bindings keep the ordinary bridge path.

The demo carries one class component. Its counter climbs on every prop change
while its fine-grained neighbours stay at one call:

```
component function calls since load: app 1 · stats 1 · row 4 · legacy (React) 3
```

React is only imported by modules that actually contain a bailout, and only from
a separate runtime entry — an application with no bailouts never pulls it in.
Measured on the examples in this repository: `examples/xmod`, which has no
boundary, ships 15.1 KB raw / 5.0 KB brotli; `examples/app`, whose one class
component drags React in, ships 212.4 KB / 58.4 KB. That gap is the real cost of
keeping a component on React.

## Performance

Browse the committed interactive dashboards and their raw inputs in the
[benchmark report archive](https://sethwebster.github.io/react-fgr/). The
archive is regenerated and deployed by GitHub Pages whenever benchmark results
land on `main`. A successful `npm run bench` also generates that run's HTML
dashboard and refreshes the local archive automatically; use
`npm run bench:archive -- bench/results/<timestamp>` to finish an imported run.

To watch the workload rather than run the controlled suite, start the live lab:

```bash
npm run bench:demo
```

Open the printed URL, then switch between React on FGR, React 19, React Compiler,
and the SolidJS reference arm. The live workload is a dense market grid with
quote, bid/ask, spread, volume, range, velocity, and signal columns. It remains
idle until the stress test starts, then the lab can drive market churn, full
immutable-snapshot replacement, fan-out sweeps, or mount/teardown cycles at 1k,
10k, and 50k rows, optionally under controllable main-thread pressure. It exposes Long Animation Frame
blocking where supported, rolling frame health, heap, DOM writes, component
calls, raw action history, quantiles, and an ECDF. An all-framework mode
randomizes target order within each block. A decision view ranks only matching
operations, states the observed p95 leader and absolute gaps in plain language,
and leaves the raw telemetry in a collapsible evidence panel. These live numbers
are intentionally exploratory—there is one implementation per engine—so publishable comparisons
still come from `npm run bench`, which uses the correctness gate, CDP traces,
interleaved sampling, and statistical analysis described below.

Measured by `bench/` — a js-framework-benchmark-style keyed-rows app compiled
from identical React source through four toolchains (fgr, React 19, React 19 +
React Compiler, and an idiomatic SolidJS port), correctness-gated so every
target produces byte-identical normalized DOM, timed click→paint from CDP
traces, Holm-corrected, with an A/A harness control.

The standing numbers are the most recent run at native CPU speed, n=25 on an
M5 Max (`2026-08-17T06-33-12`, `d2412bf`): six significant wins against React,
four operations without a significant difference, zero significant losses.

| op | vs React | mechanism |
| --- | ---: | --- |
| select row, 10k | **0.53×** | selector: O(changed) wakes |
| append 1k | 0.83× | existing rows retained; new rows cloned from templates |
| replace 1k | 0.85× | template cloning, no diff of the discarded tree |
| partial update 10k | 0.88× | keyed identity and direct text sinks |
| create 1k rows | 0.88× | template cloning + event delegation |
| swap rows | 0.89× | 4 DOM mutations vs React's 1994 (swap-aware reconcile) |
| select 1k, remove row, clear 1k, partial update 1k | tie | all arms sit at the compositor frame boundary |

Slowing the CPU widens every gap, because the work fgr does not do is the work
that scales: at 4× throttle (`2026-08-14T23-50-34`, an older commit) swap ran at
0.19× and 10k selection at 0.19×, with every operation significantly faster than
React. Throttled numbers describe low-end hardware, not this machine, so they
are quoted as a second profile rather than the headline.

The compiler earns this, not the runtime alone: comparison-shaped props become
equality-cutoff memos, `rowKey === signal` in a keyed list becomes a hoisted
selector, static structure becomes one `<template>` cloned per row, bubbling
events delegate to one document listener, and handlers batch. DOM mutation
counts match React's exactly on every step — except swap, where React records
1,994 childList mutations and fgr records 4, moving two nodes.

Against **SolidJS** (an idiomatic port held to the same gate-verified DOM
contract, so it gets its own Holm family rather than the identical-source
control) in that same run: nine of ten operations are a statistical dead heat,
and the one significant difference goes to fgr — **0.87× on the 10k keyed
update**, because React's `key` semantics preserve row identity where Solid's
reference-keyed `<For>` recreates changed rows. Creation is the standing gap in
the other direction: nominally 1.10× and not significant here, but consistently
positive across runs, and its cause is known — Solid's array-based reactive core
allocates less than our Set-based one.

Bundle and memory, current run: fgr 5.9 KB brotli, Solid 4.3 KB, React 51.7 KB,
React Compiler 52.4 KB. Heap used after creating 1,000 rows: fgr 1.56 MiB, Solid
1.36, React 2.08, React Compiler 2.35 — and at 10,000 rows fgr holds 1,234
bytes/row against React's 1,715. `reviews/STATUS.md` tracks the bundle series;
the runtime roughly doubled between 2026-08-14 and 2026-08-16 as React's
semantics were filled in.

Honest edges: at 1k rows every fine-grained arm sits at the compositor frame
boundary, so four of ten operations show no difference at all; Solid still
allocates less per row and far less per create/clear cycle (1.3 KB against our
3.9); and one operation, `partial-update-10k`, ran 2-3% slower than the previous
baseline in both runs of the 2026-08-17 branch — inside the machine's noise, but
the direction repeated.

## Layout

```
src/runtime/signal.ts     reactive core: signals, lazy glitch-free computeds, effects, scopes
src/runtime/dom.ts        DOM backend: bindings, keyed collections, reactive branches
src/runtime/semantics.ts  React constructs on the graph: Suspense, Actions, context, form Actions
src/runtime/server.ts     renderToString
src/runtime/server-dom.ts the slice of the DOM a server render needs, over plain objects
src/compiler/ir.ts        the Reactive IR
src/compiler/ast.ts       scope-aware traversal, free-variable analysis, read rewriting
src/compiler/analyze.ts   React semantics -> IR
src/compiler/lower.ts     IR -> JavaScript
src/runtime/react.ts      React compatibility boundary: island(), bridge(), useReactHook()
src/compiler/manifest.ts  external hook shapes: manifests + built-in adapter table
src/compiler/react-api.ts  the one table of React constructs the compiler understands
src/compiler/react-compat.ts  JSX -> React.createElement for bailed-out components
src/vite.ts               Vite plugin
src/cli.ts                rfx
```

The compiled keyed-rows benchmark app ships at 17.6 KB raw / 5.9 KB brotli,
runtime included, against React's 191.5 KB / 51.7 KB.

## Supported today

Every first-party React 19 hook and construct compiles natively: `useState`
(including function-valued lazy initializers), `useEffect`/`useLayoutEffect`/
`useInsertionEffect`, `useEffectEvent`, `useMemo`, `useCallback`, `useRef`,
`useReducer`, `useContext`/`createContext`/`Provider`, `useSyncExternalStore`,
`useTransition`, `useOptimistic`, `useActionState`, `useDeferredValue`, `useId`,
`useImperativeHandle`, `use()`,
`Suspense`, `lazy`, error boundaries, portals, `memo`, custom hooks, destructured
and object props, prop defaults, `children`, guard ladders of early returns
(with branch-local `const`s and `if`/`else` returns, in components and in
hooks), `switch` over a literal-labelled discriminant, `for...of` loops that
accumulate a keyed list rendered once, conditionals, keyed
lists, event handlers, dynamic attributes, fragments, and SVG — bare or through
the `React.` namespace. A conditional hook call stays a refusal, under its own
`conditional-hook` code — React's rules of hooks draw that line, not the
compiler.

React itself is needed for exactly two things, both auto-islanded: local class
components, and components imported from uncompiled npm packages. An application
with neither never ships React.
