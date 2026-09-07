# Consumer integration guide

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
gh release download v0.2.32 \
  --repo sethwebster/react-fgr \
  --pattern "*.tgz" \
  --dir "$REACT_FGR_RELEASE_DIR"
npm install --no-save "$REACT_FGR_RELEASE_DIR/react-fgr-0.2.32.tgz"
# A Next consumer installs both:
# npm install --no-save "$REACT_FGR_RELEASE_DIR"/*.tgz
npm ls react-fgr
~~~

For a dependency that should remain in package.json and the lockfile, use the
exact private Git tag:

~~~bash
npm install "git+ssh://git@github.com/sethwebster/react-fgr.git#v0.2.32"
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

Custom hooks must return an analyzable shape. The current release supports a
plain object with explicit properties, an array, or a single value. An object spread in the
returned object produces a hook-return bailout. Expand a spread to an explicit,
behavior-equivalent property list only after checking its full type and runtime
shape.

## Keep React-to-compiled bridges generated

Export the component normally from the compiled set. An ordinary React parent
imports and renders it with its existing name:

~~~tsx
// ExistingPage.tsx — owned by @vitejs/plugin-react
import { FastCounter } from "./fgr/FastCounter";

export function ExistingPage() {
  return <FastCounter initial={10} />;
}
~~~

The Vite plugin links this import edge before the React plugin runs. Generated
code aliases the raw compiled export and creates its bridge once at module
scope. A component that bails remains React. Consumer source must not import
`bridge` or rename the component.

The ownership rules are:

- An ordinary React parent renders the component through a direct relative JSX
  import. The generated module renders its bridged wrapper.
- A compiled parent imports and calls the original compiled component.
- The generated code creates one bridge at the outer React-to-compiled seam.
- A compiled tree always calls the raw compiled export.
- Do not bridge third-party React components. The compiler creates React
  compatibility islands for them.
- Namespace and member-expression JSX imports are not linkable. Use a direct
  named or default import so the generated linker can own the seam.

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

Report the exact file boundary, generated React import adapters, mode of every
selected unit, accepted islands or bailouts, changed files, commands run, and
browser behaviors verified. Do not expand the include set while behavior,
diagnostics, or the production build is unresolved.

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
