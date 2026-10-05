# Journal

Running diary for react-fgr. Newest entries first. See "Keep a running journal"
in AGENTS.md for what belongs here.

## 2026-10-04 — Forwarded source contract and hook metadata

- Learned: prop boundaries hid unsupported writes and optional access from the known-source pass. Guard their receivers before consumption, preserving ordinary JavaScript and native API fields; destructured source factories must diagnose instead of freezing a native getter result.
- Decided: ship the adapter contract and retain the corpus package-file identity check; only its package JSON hash changes because the npm file list includes that document. Dependency inputs and historical timed artifacts are unchanged.
- Learned: a source hook handle is a stable reference with reactive identity. Native metadata reads must retain that identity dependency after removing the handle from the accessor set; they need no store-value binding. `external-local.test.ts` covers handle replacement and zero bindings.

## 2026-10-04 — Mutation propagation is a graph decision

Supersedes the direct-getter shortcut in the previous entry. Recognizing a
`.get()` by method name breaks ordinary hook parameters, while skipping only
atomic getters still suppresses mutable objects behind fallback expressions.
The runtime knows when a dependency actually publishes the same object;
generated memos opt into propagating that mutation for object outputs. The
pending flag is cleared after a successful evaluation, so unrelated later
updates retain identity cutoffs. No value tagging or extra subscriptions are
needed. A read can pull a mutated dependency after its old edge was removed;
`readNode` also passes that publication directly to the evaluating consumer.
The mixed scalar/external batch regression reproduced the otherwise lost update.
Compiled argument containers preserve source-valued fields; computed
keys and native hook arguments remain consumed.

## 2026-10-04 — External paths across compiled hook boundaries

The readiness probes found that component-only source analysis left imported
store reads in custom hooks untracked, and consuming compiled hook arguments
turned observable handles into snapshots before the hook read them. Share unit
body analysis and forward references through compiled hook arguments and returns;
native React hook arguments keep their value contract. Dynamic reference readers
also count as hook-return dependencies. Direct external getters keep the
adapter's equality policy instead of an extra object identity cutoff; the real
Legend mutable-object return probe exposed that suppression. Regressions cover leaf-only
forwarding, dynamic retargeting, hook-local factories, Strict Mode and manifests.

## 2026-10-03 — Local factory handles and reentrant bridge teardown

A hook manifest describes execution independently of a source factory policy;
no return-source annotation is needed. React hook results can publish after
setup, so their path references resolve the actual handle lazily without a
whole-store native subscription. Real Legend `useObservable` probes cover
native computed callbacks, writes, forwarding and Strict Mode leaf cleanup.

The new Strict Mode regression found a reentrant bridge mount cancellation
before `createRoot` assigns its disposer. Disposing after assignment when that
mount was cancelled releases the otherwise orphaned first graph. This also
prevents leftover client DOM from being mistaken for server markup on replay.

## 2026-10-03 — Source policies share package manifests

Source metadata describes exports like hook metadata, so a separate compiler
option duplicated the package boundary. `PackageManifest.sources` replaces it;
`hooks` is optional for store-only modules. Published metadata follows the
existing Vite manifest discovery and application override precedence. Native
registration and consumption remain unchanged.


## 2026-10-01 — Share external-source analysis with lowering

- Learned: lowering repeated import provenance already resolved by analysis. Carry that policy in the IR instead; a resolver-count regression fails with two calls before the change and passes with one. The policy map also replaces the redundant root-name set.
- Decided: static and dynamic reference readers share a `.read` operation. Lowering needs one reader declaration per dynamic source, not a second reader and a name-or-boolean map. Keep resource ownership and the prepared static fast path intact; remove accessor wrappers and duplicate descriptor lookups rather than redesign binding lifetimes.

## 2026-10-01 — Opt-in external state sources

- Learned: forwarding needs unbound path references; only final consumption may retain a library binding. Consumer-owned resource scopes preserve subscriptions across executions and release paths no longer read. Canonicalize value aliases before binding identity, and keep native methods/metadata separate from value paths.
- Decided: source-only provenance follows ordinary store modules and barrels without claiming their JSX ownership. Watch those metadata dependencies even when discovery fails so source edits can recover compilation.
- Deferred: a selector-binding contract. Forwarded `||` / `??` requires explicit reads on external left operands; a runtime guard rejects unconsumed references before subscribing because their object/primitive/null shape is unknown. This preserves the narrow path contract. Native selectors isolate their own tracking at the library boundary; adapters own notification batching and mutation semantics.

## 2026-09-07 — `lazy` dispatches on what it loaded (#107)

Learned: #105's fix covered suspension only. The runtime's `lazy` always
*called* its target in the compiled convention, which is wrong the moment the
loaded module is a bailout or was never compiled: its React hooks then run
inside a reactive scope with no dispatcher, React #321. Nothing at runtime
distinguished a lowered function from a React component, and the compiler
cannot see through a dynamic `import()` to decide statically.

Decided: the compiler marks every lowered component with
`Symbol.for("react-fgr.compiled")` at the module tail — after the hot-export
reassignment, so the mark lands on the stable proxy under Vite dev — and
`lazy` calls a marked target while islanding an unmarked one. The island
descriptor moved from `runtime/react.ts` to `runtime/dom.ts` so `lazy` can
create one without pulling React in; `react.ts` re-exports `island`. A
bridged lazy wrapper returning a descriptor is already composed by
`ReactiveChildren` (`containsDescriptor`), and a native parent mounts it
through the registered island hook, so no seam code changed. Rejected:
resolving the loader's `import()` specifier statically — only the common
loader shapes are analyzable, and the mixed native/bailout case needs the
runtime decision anyway. Rejected: dynamically importing the compat runtime
from `lazy` when an unmarked target arrives — it would emit a React chunk for
every pure-native consumer; instead `lazy` throws a named error telling the
user to include the module or import `react-fgr/runtime/react` once.

Learned: a hand-written compiled-convention stub in a test is now a React
component to the runtime. `test/semantics.test.ts` "suspends on a lazy
component" had to build its target with the compiler instead.

Deferred: `dynamicTag` still islands every non-string tag, including a
compiled component passed as data; it could now dispatch on the same mark.

## 2026-09-07 — A bridge suspends through React's Suspense (#105)

Learned: the bailout path already resolves `Suspense` and the hooks to React,
but `lazy` is rewritten module-wide to the runtime's, and the runtime's `lazy`
suspends by throwing from `use(promise)`. Under a bridge that throw happens in
the mount microtask after React's commit, where no React render can catch it
and no compiled boundary exists: `Uncaught [object Promise]`, empty host, no
retry. `test/vite-bridge-suspense.test.ts` reproduces the issue's exact shape
(cross-module-hook bailout, `lazy` under React's `Suspense`) in a production
Vite build under Strict Mode and times out waiting for the fallback without
the fix.

Decided: fix the seam in the runtime, not the compiler. `ReactiveChildren`
installs a thenable catcher on the compiled root — the runtime Suspense's
register/settle protocol — and holds one gate promise per episode in React
state that the render re-throws with `React.use`. React shows its fallback and
hides the host by tearing the bridge's layout effect down, which disposes the
attempt; the gate settles once every sink has and the effect's replay on
reveal rebuilds the subtree with the thenables resolved. This also covers any
compiled `use(promise)` at the root of a bridged subtree, not only `lazy`.
Rejected: resolving `lazy` per consumer to `React.lazy` in bailouts — a
`React.lazy` over a compiled module would still need the bridge, and a module
consumed by both a native and a bailed unit needs two values one binding cannot
hold. Rejected: a compiled-side `hideOwner`/`revealOwner` in the bridge — React
disposes the mount on hide, so the first cut deadlocked with a gate the
cancelled attempt never released; the settle now releases React regardless.

Deferred: a compiled `lazy` whose loaded module is not in the include set
still receives accessor props it cannot read; the compiler assumes lazy loads
compiled code. Also deferred: a bridged subtree that suspends while adopting
server markup retries without re-claiming the server's nodes. Neither is on
#105's path.

Learned: `test/ecosystem-ui.test.ts` "headless table hook (island)" failed in
two of four full-suite runs with `table` undefined at setup, only while the
new Chromium regression ran alongside; the unpatched runtime, the patched
runtime without that file, and eight later full runs with it all passed. The
top-level hook island path (`sharedRoot().mount` under `flushWhenAllowed`)
is untouched by this change, so this is a pre-existing load-sensitive flake
in that test, not a regression. Deferred: instrumenting why the shared
root's synchronous first render is skipped under load.

## 2026-09-06 — Ship automatic explicit-edge linking as v0.2.32

Decided: release the Vite linker correction in `react-fgr` 0.2.32. Keep
`@react-fgr/next` at 0.1.14 because the failure and repair are in the Vite
plugin. App source keeps its direct component imports; `bridge()` remains a
generated implementation detail at those edges.

## 2026-09-06 — Explicit include edges need automatic React linking

Learned: `linkReactModule` already implements the no-source-change contract,
but `src/vite.ts` ran it only with `experimentalTransparentIntegration`. Crew
main at `a087fd2` supplied an explicit include predicate, so its React-owned
`conversation-viewport.jsx` imported compiled children without generated
adapters. Its production bundle reproduced React error #31 with an
`HTMLButtonElement` from `AsyncButton`.

Decided: run React import linking for every ordinary JSX/TSX module that imports
a compiled export from a file selected by the explicit include predicate. Ask
the sibling manifest for each imported export's mode so a bailout remains a
plain React component. Keep automatic dependency claiming behind
`experimentalTransparentIntegration`; known export ownership does not need
that experiment. The abandoned Crew workaround added four source-level
`bridge()` calls and was closed as PR #480.

## 2026-09-06 — Ship the local-helper compiler fix as v0.2.31

Decided: release the direct-local-helper calling-convention fix in `react-fgr`
0.2.31. Keep `@react-fgr/next` at 0.1.14 because its integration code is
unchanged. The private release includes both packages built from the release
commit; render props crossing another component keep their existing convention.

## 2026-09-06 — Local-helper arguments can update without rebuilding views

Learned: passing one live argument tuple to a generated helper implementation
fixes #101 without runtime changes. Resolving the original parameter list in a
computed preserves destructuring, rest and defaults referring to earlier
parameters. Keep the original-name `renderProp` adapter for plain-value callers.

Learned: Vitest's `NODE_ENV=test` also affects programmatic Vite builds. The
production regression must select both production React and `jsxDev: false`;
changing only React's define leaves a `jsxDEV is not a function` startup error.
React development StrictMode can replay effects on keyed reordering, so the
differential test measures refresh cleanup separately from reorder cleanup.

Deferred: argument-driven rematerialization for render props crossing other
components remains unchanged. #101's direct local call has known compiler
ownership; expanding the calling convention across that other boundary needs
separate design and compatibility coverage.

## 2026-09-06 — Local view helpers replace keyed descendants (#101)

Learned: `test/local-helper-refresh.test.ts` reproduces #101 in 640 ms: the
keyed row survives an equivalent object refresh, but its identical image does
not. `test/render-props.test.ts` explicitly expected this rematerialization for
render-prop arguments, so that coverage could not detect the local-helper bug.

Decided: investigate a stable local-helper invocation with live arguments.
Keep the plain-value calling convention for render props handed to other
components, where the caller does not know the helper's compiler ownership.

## 2026-09-05 — Keyed rows need stable DOM boundaries

Learned: a keyed row whose compiled component returns a dynamic child slot is
initially represented by that slot's end comment. Its rendered nodes sit before
the comment, so moving only the comment leaves the row behind; multi-node rows
whose endpoints later change can instead hit `keyed row range became
discontinuous`. The Crew-shaped regression in `test/compile.test.ts` inserts a
causal message before an existing live-turn component row.

Decided: `packRowNodes` now brackets dynamic-comment and multi-node rows with
stable comments. Single concrete-node rows keep the compact direct-node form.
This preserves current row membership across nested reactive updates; retaining
the endpoint-only representation was rejected because its continuity assumption
is invalid once a nested owner updates the DOM.

Decided: ship the correction as `v0.2.30`. `@react-fgr/next` remains at
`0.1.14` because this change affects only the root runtime package.

## 2026-09-05 — Verify has been red since August, in `npm ci`

Learned: every Verify run on main since at least 2026-08-23 failed, always
before the first check, always `npm ci` with `Missing: webpack@5.110.3 from
lock file`. `react-server-dom-webpack` was an unused devDependency — nothing in
the repo imports it, `@vitejs/plugin-rsc` marks it an *optional* peer and
vendors its own copy under `dist/vendor/react-server-dom/` — and its `webpack`
peer is absent from the lock. Whether that is fatal depends on the npm: 11.9.0
(Node 24.14) accepts it, the npm in Node 24.20 does not, and `node-version: 24`
floats. A clean-room `npm ci --dry-run` over just package.json and the lock is
the way to reproduce it; the same command in a populated tree does not.

Decided: removed the dependency rather than pinning `node-version` to an npm
that declines to enforce the peer, or passing `--legacy-peer-deps`. Both would
leave `npm ci` broken for anyone on current Node. `npm run demo:rsc:build` and
the suite are unaffected. The stale comment in verify.yml that described this
trap as npm 10's overreach is rewritten.

Learned: test/next-store.test.ts is `skipIf(!installed)` on
`examples/next-store/node_modules/next`, which CI never installs — so its stale
census pin ("15 native, 1 compat") has never gated Verify and only fails for
someone with the store installed locally. The 2026-09-01 deferral stands.

Learned: re-pinning `packageJsonSha256` / `packageLockSha256` in
test/corpus/fixtures/foundation-lock.json is routine, not evidence tampering —
every version bump since v0.2.24 does it. Worth knowing before treating that
test's failure as a reason not to touch package.json.

## 2026-09-04 — cross-module-hook is a bailout, and #48's third bullet

Learned: `cross-module-hook` is never a compile-order problem. The message said
the sibling "has not been compiled yet … resolves automatically once compiled",
which reads as a race and sends readers looking for one; `manifestFor`
(compiler/manifest.ts) reads and analyzes a relative sibling on demand, so the
only gates are `include(path)`, a missing file or export, and an import cycle.
An agent reading the old text concluded "the React compiler forbids
cross-module hooks" and started deriving which modules *must* compile — the
wording earned that. Reworded, and pinned in test/external-hooks.test.ts.

Learned: a hook import cycle bails only when the return shape cannot be
recovered through it. The resolver registers a module empty before analyzing
it, so the innermost repeat reads `{hooks:{},components:{}}` — a cycle over
scalar-returning hooks still compiles `native` (both members recover a scalar
from nothing), while hooks whose object shape is built from each other's fields
bail. First fixture I wrote asserted the wrong one and passed clean.

Decided: implemented #48's third bullet rather than only rewording. #71 closed
#48 having threaded `include` through resolution, but nothing surfaced the
hook-edge connected component, so a consumer still derives the include set one
runtime failure at a time (21 of 57 client modules in `vercel/chatbot`). The
census now carries `hookEdges` per module and folds `hookGroups`; both Next
refusals that demand "the complete shared-hook closure" now name it. Rejected
adding groups to the summary line — it would churn every pinned summary string
for a fact only a consumer mid-boundary-decision needs.

Learned: `SiblingResolver.fileFor` is the one resolver that answers for
*excluded* modules. Every other one is gated by `include`, which is right for
compilation and wrong for the graph: the excluded sibling a compiled module
takes a hook from is precisely the file the consumer has to decide about, so it
has to be a node.

Deferred: no Next-side test for the `hookEdges` wiring — the three record sites
are one-line and the Vite end-to-end test in test/census.test.ts covers the
fold. test/next-store.test.ts still fails as the 2026-09-01 entry describes;
verified unchanged with this work stashed.

## 2026-09-01 — #96 bailout renders raw native sibling import

Learned: a bailed-out component rendering a *sibling module's* native
component emitted `React.createElement(Modal, ...)` with the raw compiled
function — React invokes it and gets a DOM node ("Objects are not valid as a
React child (found: [object HTMLDialogElement])"). `lowerModule` built
`compatContext.compiled` from local lowered + lazy units only; imported
siblings that `resolveLocalComponent` reports native/compat never entered it,
so `targetOf` (react-compat.ts) skipped `requireBridge`. Found by a Crew
integration; minimal topology in test/bailout-sibling-bridge.test.ts.

Decided: added `CompatContext.compiledImportOf` consulted only at React-side
JSX call sites (mirrors `compiledHookOf`), bridging native *and* compat
siblings; rejected widening the `linked` set itself, which would leak into
client-boundary export bridging and alias propagation. Native units in the
same module keep the raw direct call (asserted in the test).

Learned: test/next-store.test.ts fails on pristine v0.2.27 — the census pin
"15 native, 1 compat" is stale because Expandable's in-body
`const { children } = props` now bails under `props-destructure`
(react-owned-slot topology). Verified identical failure with the fix stashed;
not caused by #96. Deferred: re-pin or graduate Expandable separately.

Deferred: a bailout rendering a *manifest-native package* component (bare
specifier with a react-fgr manifest) has the same raw-call shape;
`compiledImportOf` only consults `resolveLocalComponent`, so that path still
emits the raw import. Needs manifest data in lower options. Filed as #97.

## 2026-08-31 — #95 nested early returns fold inside guard branches

Learned: customer feedback attributed a `control-flow` bailout ("branch that
returns … contains an IfStatement") to *React Compiler* — our
`branchStatementMessage` doesn't name react-fgr. The shape was the common
`if (!ready) { if (error) return A; return B; }`. `guardBranch`
(src/compiler/analyze.ts) required the branch tail to be exactly one `return`
after plain consts; it now folds a tail of `return`s and fully-returning `if`s
into one conditional expression (`foldReturnTail`), so the whole family lowers
onto the existing guard-tree `when`/`match` machinery with no lowering change.
All three callers (body walker, inline-IIFE guards, switch cases) get it free.

Decided: null-vs-blocked semantics preserved via `branchTerminates` — a branch
control can fall out of still answers null so callers keep trying the inverted
else-guard and narrowing readings; only terminating-but-unfoldable branches
block. Deferred (noted on #95): consts *inside* a nested arm stay blocked —
they need their own lazy scope, which an expression cannot hold, and hoisting
them to branch bindings would evaluate them when the nested test is false
(observable via throw; see the lazy-const test). Also deferred: `throw` guards
inside branches, and branding diagnostics so consumers stop misattributing
them.

Learned: baseline `npm test` on this machine fails 6 files (puppeteer can't
find Chrome ver. 152 in ~/.cache/puppeteer) — identical set before and after
the change; not a regression signal. Coverage added in
test/control-flow.test.ts ("nested early returns inside a guard branch").

## 2026-08-29 — #93 ships the selector-transparency warning

Learned: the ecosystem demo showed the entry below undercounted the hosts —
islands nest their compiled children as `fgr-island > fgr-children`, so a
defeated child combinator can cross *two* `display: contents` elements, and
`fgr-children` (a bridge's compiled subtree host) defeats selectors with no
island involved at all. `src/runtime/selector-transparency.ts` therefore admits
up to two host hops per combinator across all three host tags, and the check
runs from four sites: `mountIsland`, the portal island, the bridge slot, and
the bridge's `attachHost`.

Decided: the check is exact, not heuristic — a rule is reported only when a
variant with hosts admitted at its child combinators matches an element under
the checked host that the original misses; the warning prints that matching
variant. Sibling combinators and structural pseudo-classes have no equivalent
rewrite and stay unreported (noted in the module header and README limits).
Gated by `process.env.NODE_ENV !== "production"` inside try/catch — the first
env-conditional branch in the runtime; an environment with neither bundler
replacement nor a `process` global stays quiet, which is the production
behavior.

Learned: browser-verified against the ecosystem demo — zero warnings on the
untouched app; a probe rule `main > section` produced exactly one warning
(dedup across the four call sites) naming the rule and the two-hop rewrite,
which matched when applied. Unit coverage in
`test/selector-transparency.test.ts`; false-positive guard: a rule broken by a
non-host element does not warn.

Learned: the 5 `test/next-loader.test.ts` "ownership-plan tracer" failures on a
fresh checkout of this line are a stale `@react-fgr/next` dist, not a
regression — `npm run build` clears them. `test/hmr.test.ts` times out
intermittently under parallel load on a busy machine and passes serially and in
isolation. `test/next-store.test.ts` is different: its purchase-flow census
asserts `15 native, 1 compat` but reports `14 native, 1 compat, 1 bailout`
deterministically — in isolation and on a clean checkout of the v0.2.25 commit
itself — so the drift predates #93 and shipped with v0.2.25 (filed as #94).

## 2026-08-29 — Island host is layout-transparent but not selector-transparent (#93)

Learned: from FleetView/CrewApp feedback — `<fgr-island style="display:contents">`
passes layout through but stays in the DOM tree, so `main > header` never
matches a header hosted inside it. The consumer's thread header sat at browser
defaults silently; a class selector fixed it. Sibling combinators and
`:nth-child`-style pseudos are also off wherever an island occupies a child
slot. Filed as #93 with a dev-mode warning design (relax `>` to descendant,
compare `matches()` results at island mount).

Decided: wrapperless hosting rejected — the host is React's root/hydration
container, portal target, and claim marker (`mountIsland`,
`src/runtime/react.ts`); ReactDOM has no fragment-range mount, and a
node-relocation shim breaks React's insert/remove bookkeeping.

Learned: positive composition evidence from the same consumer — module-level
JSX constants, a plain React hook defined in a non-compiled module and called
from a compiled component, and props/state threading through a compiled root
all worked with no compiler workarounds. Also, the effect-flush AggregateError's
`writeSource` attribution correctly pointed at an app-side bug (Vite SPA
fallback serving `index.html` as 200 for an API route), not at fgr.

## 2026-08-28 — v0.2.25 pins the three field corrections

Decided: the root package advances to `0.2.25`; `@react-fgr/next` remains
`0.1.13` because its package did not change after v0.2.24. The release contains
`nativeEvent`, setter lexical-scope, and guarded body-data-prop corrections from
the v0.2.24 successor line. The unfinished fgr-native spike is outside this
worktree and outside the tag.

## 2026-08-28 — body-level props destructuring keeps input semantics

Learned: a component taking a plain `props` parameter could still leak compiled
input sources through `const { bot, shares } = props`. The props record is
deliberately not reactive as a whole, so generic dependency discovery emitted
the destructure unchanged; `if (!bot)` then tested a truthy source function and
`shares.filter(...)` called a value method on that function. The real-project
parent/child reproduction now lives in `test/control-flow.test.ts` and fails on
the old output before the child can mount.

Learned: guard lowering was not a second independent fault. Once the destructured
fields become lazy per-key reads, the existing derived binding is a `computed`
and does not execute until the selected `when` branch reads it. The regression
starts with `bot = null`, proves no guarded filter runs, then populates `bot` and
updates `shares` to render 1 then 2 matches.

Decided: top-level flat, statically named in-body data fields and aliases use
the same input roles as parameter destructuring. Defaults stay on React because
their eager source-order semantics are not preserved by a lazy derived binding;
handler fields stay there because a bridge forwarder cannot represent prop
absence. A whole-body check admits only direct member reads, JSX spreads,
custom-hook arguments, and the normalized top-level destructure. Every other
whole-props escape plus defaults, mutable bindings, rest, nested, and computed
patterns now bails explicitly under `props-destructure`. Dynamic member keys,
syntax-wrapped record spreads/hook arguments, `children` slot bindings, props
writes, hidden reads through `arguments`/direct eval, computed method keys, and
a body binding that shadows the props parameter (including a nested
function-scoped `var`) fail closed for the same reason. Existing static handler
member calls and the established bare
whole-props-to-custom-hook convention remain unchanged; #80 stays open for
their wider bridge/consumption semantics and the default/rest acceptance not
proved by this correction.

Learned: fail-closed whole-record validation also has to distinguish erased
type space and nested JavaScript ownership. `typeof props` in a TypeScript/Flow
type is not an escape, and a `var props` inside a class static block or private
method cannot shadow the component parameter. Conversely, component
`arguments[0]`, direct eval, a computed method key, or a props write can bypass
ordinary per-key read analysis. `test/control-flow.test.ts` now keeps both the
accepted type/class cases and the refusal cases in the same matrix.

Learned: lexical scope has two more record-ownership edges. Function body
bindings do not exist while parameter defaults evaluate, and a named class
expression owns its name throughout the class body. Whole-props hook forwarding
also requires a resolved, unshadowed module hook; spelling a nested ordinary
helper `useValue` is not a calling convention. Scope-aware regressions now pin
all three distinctions.

Learned: a bare imported `useX` is not proof of the compiled calling convention;
an unknown package hook is a React island and must not receive the source-backed
record. Whole-record forwarding now requires a local signature, a compiled
sibling resolution, or a compatible compiled manifest. Nested `var` hoisting
and TypeScript parameter properties are also represented in `ScopeChain`, so
class-local `props` remains local without hiding real component-record escapes.

Learned: mutation-target patterns need binding-position analysis rather than
read-position analysis: `[props] = value` and `for ([props] of values)` are
writes even though their identifiers are not reads. Relative compiled manifests
need the same ABI gate as package manifests, and a second component parameter
cannot be accepted because native code generation emits only the props input.
All three now fail closed with dedicated regressions.

Learned: switch cases share one lexical scope even though they are stored as
separate consequent arrays in the AST. `ScopeChain` now collects their direct
bindings at the `SwitchStatement`, preventing a safe case-local `const props`
from being mistaken for the component input record.

Learned: the switch discriminant evaluates before that shared case scope is
entered. `walk` now visits the discriminant first, then pushes case bindings for
case tests and consequents; otherwise `switch (consume(props))` could hide a
real record escape behind a later case-local `const props`.

Learned: context-alias metadata had encoded the walker's old duplicate
function/body representation as `scope.count(alias) === 2`. Parameter-default
correctness removed that duplicate frame; direct aliases now count once and a
nested shadow counts twice. `test/foreign-context.test.ts` pins both outcomes.

Decided: v0.2.25 is cut from the v0.2.24 successor line so it includes the two
post-release Crew corrections and this #80 slice, while excluding the unfinished
fgr-native spike on `t3code/validate-fgr-native-plan`.

## 2026-08-27 — Setter rewrites retain the enclosing lexical scope

Learned: the Crew optimistic-message failure did not come from async lowering
itself. When `rewriteNode` recognized a state setter, it recursively walked each
argument with a fresh `ScopeChain`; that discarded the named handler and block
frames already surrounding the call. A same-named handler local could therefore
be rewritten as the component's outer reactive accessor. Passing a cloned
enclosing scope into the recursive walk fixes the binding-identity error for the
shared setter path. The named async handler fixture in `test/compile.test.ts`
fails on v0.2.24's `readSource(now)` output and now preserves the local ISO
string at compile time and runtime. This supersedes the compiler deferral in the
entry below.

## 2026-08-27 — Crew exposes two independent v0.2.24 field regressions

Learned: a valid React composition guard in Crew reads
`event.nativeEvent.isComposing`, but compiled handlers supplied only the native
event plus a temporary `currentTarget`. The throw occurs before
`requestSubmit()`. A React/FGR differential now covers the `nativeEvent`
surface for both a delegated keyboard event and a directly bound load event;
the minimal runtime compatibility shape is a persistent, non-enumerable alias
to the underlying event rather than a second event wrapper.

Deferred: Crew's separate optimistic-message failure comes from a compiler
scope loss while recursively rewriting a setter argument: a handler-local name
that shadows component state can be rewritten as the outer source. It receives
its own regression, fix, verification, and Consensus commit so the two causes
remain independently bisectable.

## 2026-08-26 — v0.2.24 packages the roadmap candidate for field trials

Decided: the user requested a new pinned GitHub release after the agent guide
landed, superseding that guide's temporary `25ad9a8` candidate pin. `v0.2.24`
contains the same reviewed runtime plus the guide, and bumps the materially
changed Next adapter to `0.1.13`; the prior release's unchanged-adapter pattern
is not valid because `packages/next` changed by 402 lines since `v0.2.23`.

Decided: the release notes and agent prompt continue to name #92's open Phase
7A gates. Packaging a field-trial build does not convert partial propagation,
event-matrix, failure-retirement, reuse, or benchmark evidence into a roadmap
completion claim.

## 2026-08-26 — Agent installs distinguish the root and Next workspace

Learned: npm can clone and prepare the repository root as the `react-fgr`
package from an immutable private Git SHA, but it cannot select
`packages/next` as `@react-fgr/next` from that same Git dependency. A disposable
Next evaluation therefore needs one detached checkout and separately packed
root and adapter artifacts; those artifacts stay outside the consumer and its
lockfile.

Decided: README agent instructions pin the last fully reviewed candidate
`25ad9a8` rather than the moving issue branch and name #92's still-open
propagation, event-matrix, failure-retirement, reuse, and benchmark gates. This
prevents a field trial from turning the partial Phase 7A evidence into a general
event-parity claim.

## 2026-08-25 — Controlled input restoration closes synchronously

Learned: #92's provisional controlled-value wording was too narrow. In repeated
real-Chromium React 19.2.8 development runs, an `input` event whose `onChange`
queues `typed.toUpperCase()` has already committed `TYPED`, its output mutation,
layout Effect, and passive Effect when `dispatchEvent` returns; it does not
briefly expose the old `seed` state at that caller boundary. A write-free
controlled event separately restores the committed `fixed` value before return.
Production and compiled repetitions now pin both cases, handler order, one
`onInput` plus one semantic `onChange`, one output mutation, and no later
microtask replay. Entering the same write-free value twice remains observable
twice because restoration uses the tracked property setter, and removing a
spread `value` prop deletes the committed-value record so the same host becomes
uncontrolled. The runtime therefore flushes only a scheduled controlled-text
event checkpoint before restoring from that record. Both immutable browser
arms now run the existing three-handler click afterward and retain its old DOM
until the microtask; focused caught layout/passive and uncaught layout failures
also retire before a later ordinary click.

Learned: a controlled-input checkpoint cannot key off a process-global pending
batch. Back-to-back dispatches can put an ordinary click's work in that batch
before a write-free controlled event runs; flushing merely because work is
scheduled would pull the click across its React-observed microtask boundary.
The controlled event now snapshots the urgent batch's write version and a
write-free event does not flush it.

Learned: this supersedes the stronger event-isolation wording above. A new
React 19.2.8 development/production arm queues an ordinary scripted click and
then dispatches a writing controlled input before the microtask. React flushes
the whole accepting batch: both DOM values and both pairs of Effects are done
before the input dispatch returns. The compiled arm preserves that behavior;
only the write-free case leaves the earlier click pending. A later document
listener on a trusted input also sees the newly committed controlled DOM,
which requires recapturing the checkpoint when trusted capture and bubble use
different batches. Restoration runs in `finally`; focused caught-failure tests
retain the batch-retirement control, while real-browser checkpoint-failure
delivery remains deferred and is not a roadmap claim. Removing `value`
preserves the live host value while deleting react-fgr's ownership record.

Learned: delegated handlers normally report their own throws and continue, but
the reporter can itself throw. That exceptional capture exit used to discard
the saved controlled checkpoint before bubble and therefore restored stale
text. Capture now finishes the checkpoint before closing and rethrowing; a
focused control makes the reporter throw, observes the committed `BOOM` value,
and proves a later ordinary event still uses a fresh batch. Ordinary events use
a shared no-op checkpoint rather than allocating a closure on the click path.

Learned: trusted controlled capture has its own React boundary. When native
`onInputCapture` writes unrelated state, React commits `CAPTURED`, restores the
typed host from `seedX` to its committed `seed`, and therefore suppresses the
semantic `onChange` before a later document listener. react-fgr must finish the
capture checkpoint and reclassify `onChange` before trusted bubble to match;
merely recapturing the bubble batch leaves the user edit live. The same focused
candidate dispatches a second writing input immediately after the first
synchronous commit, proving the sealed batch cannot orphan later work. A guard
that fails during derived publication still observes `BOOM` on the detached
input because controlled host sinks publish before the routed failure; the map
therefore records the new committed value. This supersedes the earlier
uncaught-failure wording: no real-browser checkpoint-failure channel is claimed.

Learned: the happy-dom write-free interleaving initially froze the wrong React
rule. A new immutable development/production arm queues an ordinary click,
then dispatches a write-free controlled input before the microtask. React
flushes the earlier click's DOM and Effects before the input dispatch returns,
then restores `fixed`; react-fgr now does the same. The checkpoint therefore
uses this event's write version only to decide whether trusted capture needs an
early restoration, not whether final semantic text handling flushes already
pending work. An uncontrolled text `onChange` also receives that synchronous
semantic flush. A separate trusted write-free row proves capture does not
restore early when it wrote nothing: `onInput`/`onChange` see `fixedX`, and the
later document listener sees restored `fixed`. This supersedes every earlier
statement in this entry and the audit that a write-free controlled event leaves
an earlier accepting batch pending.

Learned: trusted capture's microtask finisher needs its own exceptional-exit
guard even though ordinary scheduled publication normally precedes it. A
direct controlled-host regression forces that finisher's flush to throw and
proves restoration still runs; the microtask now also closes its dispatcher in
`finally`. Claude's separate concern that the immutable later error row had not
run was disproved by both Chromium development and production repetitions:
`window-error:event-boom` was recorded while `pageErrors` stayed empty because
the frozen listener prevented the expected error's default handling.

Learned: replacing the original trusted `onChange` arm with the capture-write
arm removed proof of the common trusted bubble-only controlled path. A distinct
`#trusted-bubble-controlled` input now keeps those questions independent: real
React development and production transform `seedX` to `SEEDX` in semantic
bubble, and the document listener sees both committed output and restored host
as `SEEDX`; the compiled repetitions match. Scripted controlled cases cannot
stand in for this arm because their capture microtask has not interleaved before
document bubble.

Learned: controlled ownership alone does not justify a synchronous flush. When
an ordinary click is pending and a scripted `input` event arrives without any
native value change, React fires `onInput` but not semantic `onChange`, leaves
the click's DOM at `0` through dispatch return, and publishes it at the original
microtask. The development/production compiled arm now matches by passing the
event's `semanticChange` classification into final checkpoint flushing; host
restoration still runs independently. This narrows, rather than contradicts,
the changed write-free arm where semantic `onChange` does flush the pending
click.

Learned: the non-semantic arm also needs a handler write to separate two
conditions hidden by the earlier evidence. React leaves both that new write and
the earlier click pending; only trusted capture may force its own write at the
midpoint. The checkpoint therefore takes a second `flushWrites` decision:
semantic final handling ignores `wrote`, trusted capture uses it. Also, a
capture microtask queued by scripted dispatch is obsolete once document bubble
deleted its entry; letting it run restored over an imperative value write made
after dispatch returned. The live-entry guard now makes that callback a no-op.
Uncontrolled controls now put an earlier click on both sides, proving semantic
change flushes it and unchanged input does not.

## 2026-08-25 — Equality needs written dependency identity

Learned: the compiled equality arm initially matched source publication but
missed React's layout/passive work for a same-shape new object. The effect body
read only an equal memo projection while its written dependency was the new
object, and lowering had treated dependency arrays as diagnostics rather than
runtime identity inputs. Generated Effects now track equality-preserving
readers for every written dependency in addition to the compiler-inferred body
reads. A dependency expression such as `count % 2` therefore remains inert when
its projected value is equal and reruns when parity changes, while `[state]`
observes a new object even when the effect body's projection is equal. The same
readers now protect `useMemo` factories that do not themselves read a written
dependency, so identity cannot disappear one hop before an Effect; an omitted
factory read reports `memo-deps-inferred`/`compat`, because inferred tracking may
change the compiled value where React retains a stale memo. Only a direct
identifier or direct prop member is the same dependency identity: a projection
such as `[n > 3]` does not cover a factory's direct `n` tracking and therefore
warns. Effect and
imperative-handle `[]` arrays instead retain their existing mount-snapshot rule
and do not track or report omitted reads. A projected Effect dependency still
reports an inferred direct body read, because compiled Effects rerun on that
source where React gates on the projection. Effect, memo, callback, and
imperative-handle spreads refuse with the hook-neutral `deps-shape` diagnostic
instead of silently dropping entries whose identities cannot be enumerated.
`useCallback` retains its existing documented stable-identity limit: no
dependency array, a reactive dependency, or a dependency whose stability
cannot be proven produces `useCallback-identity`/`compat`, while `[]` has no
identity divergence. A reactive body read omitted from any written array
reports `callback-deps-inferred`/`compat`: React retains the mount closure for
`[]`, and with a nonempty array refreshes the omitted value only when a written
dependency changes, while compiled callbacks read it live throughout. Only an
empty array with no omitted reactive read retains the
`useCallback-redundant` note; a nonempty literal array stays silent rather than
claiming more stability than the compiler proved. Projected callback entries
are described as dependency-expression values, not as every reactive source
the expression reads, so a direct source read in the callback also receives
the omission warning; a direct prop member is named directly. Sharing the
dependency resolver also means a callback's
reassignable, imported, opaque, or spread array now refuses under `deps-shape`
instead of having its entries ignored.

Learned: the stale-closure warning needs asymmetric React controls, not only
compiled observations. `test/differential/core-hooks.test.ts` now proves that
React calls an empty-array callback with the mount value after an unrelated
state change where compiled code reads the live value, and that a nonempty
partial array refreshes an omitted capture only after a written dependency
changes. The same panel found that the synthesized `void 0` used for an array
hole was classified as unproven identity; that narrow form is now statically
stable, so `[1, , 2]` stays native and silent.

Learned: dependency identity must have one spelling across all four supported
hooks. `dependencyEntries()` now resolves direct identifiers and direct prop
members once for Effect, memo, callback, and imperative handle. Direct tests
for both value hooks cover unit-local and module-level `const` arrays plus the
`let`, imported, unresolvable, and non-array refusal branches, matching the
existing Effect/imperative evidence. This removed
the prior Effect/imperative shortcut that suppressed every omitted prop read,
not only a declared one. The compiled equality arm now also returns and asserts
its eight mount-time setup increments before resetting the per-event counter;
deleting the setup instrumentation therefore fails instead of leaving the
zero-reentry assertion vacuously green.

Learned: making `useCallback-identity` a warning correctly changed `[n]` and
`[id]` units from `native` to `compat`; the first full replay therefore rejected
nine differential cases whose harness still required every compiled unit to be
native. Those fixtures already pin the stable-identity divergence. Their
expected unit and exact `useCallback-identity` warning are now named through the
differential harness's `compat` option, which rejects an unapproved bailout, a
silently native unit, and any different or additional warning code.

Learned: Phase 7A's direct-call row must invoke a generated handler, not expose
the component's raw callback through a global. Only generated handlers own the
`runEvent` entry contract, so the fixture calls the auxiliary button's compiled
`$$click` handler directly. The first fixture spelling also made `revert`'s
auxiliary ID collide with `revert-direct`'s primary ID; distinct `equality-direct-*`
IDs and an all-ID failure report now prevent that false missing-instance signal.

Learned: dependency-reader locals must include both the memo binding and entry
index. `Emitter.local()` is intentionally stable per prefix, so a generic
`_$memoDep` prefix emitted duplicate declarations for `[a, b]`; the compiled
oracle loaded no module and timed out before `__ready`. `_$memoDep_<binding>_<index>`
keeps names unique within a component while still reusing safe spellings across
separate component scopes. The oracle's readiness failure now includes collected
page errors on every observer, which distinguishes a silent module-load failure
from an assertion. This depends on two checked implementation contracts:
`rewrite()` deep-clones its input through `t.cloneNode(node, true, ...)` before
rewriting either dependency-reader copy, and `Emitter.local()` returns one
stable unique spelling per binding-and-index prefix in the module.

Learned: dependency readers inherit `computed()`'s default equality. The runtime
`isEqual()` path uses `Object.is`, not `===`; the compiled equality oracle's NaN
and minus-zero rows are therefore direct parity controls rather than incidental
coverage.

Decided: `effect-deps` was too narrow once `useMemo` and `useCallback` shared
the resolver. The consumer-facing code is now `deps-shape`, the identifier test
was renamed to `test/deps-shape-identifier.test.ts`, and a repository-wide `rg`
found no current source, test, README, STATUS, or diagnostic-catalog reference
to the old code. The sole surviving text is an older journal entry describing
the historical #46 behavior; this entry supersedes that code name without
rewriting the diary. There is no advisory-code registry: the only code set in
`src/compiler/diagnostics.ts` is `FATAL_CODES`, and neither the old nor new
nonfatal shape diagnostic belongs there.

Learned: the default parallel full suite can turn a nearly full APFS volume into
dozens of unrelated `ENOSPC` failures because concurrent Vitest/Vite workers
materialize separate temporary dependency caches. With only 166 MiB initially
available, the first run failed 44 files; the same HMR test passed alone and the
first `--maxWorkers=1 --minWorkers=1` replay passed 110 files and 1,086 tests.
The first panel's controls brought the next corrected replay to 1,089; the
callback negative control plus memo-omission control brought the second-panel
candidate to 1,091; the third panel's attribution/scope controls brought its
complete packet to 1,096; the fourth panel held that count while tightening
exact-code checks; and the fifth panel's projected-dependency controls brought
the candidate to 1,098 tests across the same 110 files.
The sixth panel's callback stale-closure controls brought that candidate to
1,100 tests without changing the file count; the seventh panel then required
nonempty omission, opaque-identity, prop-identity, and setup-counter positive
controls. The corrected candidate passes 1,105 tests across 110 files; the one
`test/next-store.test.ts` test remains the pre-existing skip.
The ninth panel added fifteen resolver, array-hole, and React callback controls;
the corrected candidate passes 1,120 tests across the same 110 files.

Learned: the first full replay after treating opaque callback entries as
identity-sensitive correctly moved the three throwing-cleanup/ref `Bomb`
fixtures in `test/differential/async.test.ts` to `compat`; their exact expected
cause is now `useCallback-identity`, and their React/FGR behavior still matches.
That replay also hit transient `ENOSPC`, and the next hit a Puppeteer profile
singleton left by the aborted browser run. No profile or unrelated temp state
was deleted: the RSC storefront passed alone, then the third sequential replay
passed all 110 files after the process-owned profile cleared.
`test/next-store.test.ts` and its one test are the pre-existing skip. The
sequential gate is the reliable proof under disk pressure; it changes no test
or runtime behavior.

Learned: the React and compiled equality fixtures contain deliberately parallel
`useMemo` spellings, so a context-free patch first added instrumentation deps to
the immutable React producer. The pre-review `git diff HEAD` check caught it;
the React `APP` block is unchanged, while only `COMPILED_APP` names its stable
`stats` instrumentation object beside the logical dependency.

## 2026-08-25 — React equality work is not one equality rule

Learned: React 19.2.8 development and production repeat the same scripted
event matrix, but source equality and work attribution remain distinct. Direct
`EqualityCase`'s `setValue(0)` and `setValue(v => v)` at entry `0` perform no
render, Effect, or mutation while the functional updater still executes once.
Its `setValue(1); setValue(0)` sequence attempts one component render at `0` but reuses its memo, runs no
Effect, and mutates no DOM. The compiled equality target is therefore no
recomputation or publication, not parity with React's discarded render attempt.

Learned: the checkpoint created by `1 -> 0` remains accepting even though its
final value equals the committed entry. A direct callback invoked synchronously
after scripted `dispatchEvent` sees the entry closure, composes its functional
update, and React commits only `2`. `Object.is` is independently visible:
`NaN -> NaN` is inert, `0 -> -0` commits, and a same-shape new object runs
memo/layout/passive work without a text mutation. In `TwoSourceEqualityCase`,
`setA(1); setA(0)` contributes no independent publication while `setB(1)`
drives one shared recompute, layout/passive pair, and host mutation.

## 2026-08-25 — Urgent dispatch reaches the immutable React checkpoint

Learned: delegating capture handlers is necessary but not sufficient. For a
scripted dispatch that keeps propagation in one JS stack, the DOM dispatcher
must capture both phase queues at document capture time; otherwise a capture
handler that removes a node or replaces a handler changes which target and
bubble callbacks run. One `WeakMap<Event, DispatchEntry>` carries that captured
queue through the native target listener to document bubble.

Learned: the document bubble listener's capture-miss branch is not unreachable,
and it is not specific to mixed React paths. A pure compiled Chromium
`page.click` reaches a microtask checkpoint after document capture: React and
react-fgr both publish capture's `1` before the native target, then publish
bubble's `3`. Scripted `dispatchEvent` keeps the original nine-step single-
checkpoint trace. Queue lifetime is therefore separate from transaction
lifetime: the trusted checkpoint seals and commits capture but retains the
native path and `onChange` classification for bubble's fresh transaction. The
two trigger shapes stay separate immutable oracle rows rather than being
normalized into a false one-transaction claim.
This supersedes the unqualified "one urgent transaction spanning capture,
target, and bubble" decision in the entry below for trusted browser dispatch.

Learned: React refreshes bubble handler identity after the trusted capture
checkpoint while preserving the native path. A capture state update changes
the button's live handler and text to `replacement`; React then invokes that
replacement even though removing a different target's parent during capture
still runs the original target, parent, and ancestor path. The dispatcher keeps
the entry path and change classification, but rebuilds bubble handler entries
from those nodes only when the inter-listener microtask ran. Scripted dispatch
continues to use its fully frozen queue.

Learned: `onChange` tracking is destructive evidence: `firesChange()` consumes
the tracked native value. Calling it independently while constructing capture
and bubble queues made only the first phase eligible. Each path node is now
classified once into `changeNodes`, then both queues use that frozen decision,
including a trusted input whose bubble handler is refreshed after capture.

Learned: a microtask queued before the first state write is still inside React's
pending discrete update window. The frozen trusted row queues a functional
increment, then replaces `0` with `5`; React and react-fgr commit once at `6`.
This supersedes #92's provisional statement that every deferred callback is
outside Phase 7A. The urgent batch is sealed by its first-write commit, not at
dispatcher entry; a callback queued after that write remains ordered after it.
When a previously bound callback joins that queue, only its writes join: its
original `reads` map remains the closure snapshot rather than being replaced by
the current event's map.

Decided: event queue lifetime remains weakly keyed but is also task-bounded. If
a non-compiled listener prevents document bubble, the next task clears the
retained native path and detached nodes; that cleanup timer never schedules or
delays source publication.

Deferred: cross-document portal error reporting remains Phase 7C. Handler
failures currently use `activeDocument().defaultView`; a portal whose event
belongs to another window may need the event path's `ownerDocument.defaultView`
instead. The Phase 7A ordinary compiled DOM scope has one document, so changing
that routing here would claim an untested portal/window surface.

Learned: scripted and trusted handler identity differ exactly where the browser
checkpoint falls. Scripted React dispatch removes the parent but runs the
original handler against the original DOM text before committing replacement;
trusted React preserves the native path but runs the replacement handler after
capture commits. Both dev/prod rows now bind that distinction independently of
the internal `$$click` regression control.

Decided: keep the existing synchronous `mount().click()` unit-test convention
through an explicitly test-only urgent-checkpoint drain. Raw `dispatchEvent`
tests and the real Chromium compiled arm do not call it and prove the production
microtask boundary. Converting 270 legacy convenience calls to async would mix a
mechanical harness migration into the scheduling semantics without adding
browser evidence.

## 2026-08-25 — Phase 7 starts at the native-dispatch transaction (#92)

Learned: the `dougbot-agent` collaborator grant existed as a pending repository
invitation, so Git/SSH could still read and push the branch while every `gh
issue` query returned `Could not resolve to a Repository`. Accepting invitation
`330439069` restored write/triage issue access; this supersedes the transfer
blocker without changing repository credentials.

Decided: Phase 7 begins with one urgent transaction spanning the compiled
capture/target/bubble path, not by extending the existing per-handler
`runEvent` frame. React 19.2.8 observes one entry snapshot and one microtask
commit for the minimized three-handler event, whereas `413f732` publishes after
each handler. Consensus-vetted child #92 freezes the 13 discrete delegated event
types, equality and controlled-value exceptions, error routing, nested dispatch,
and the Phase 7B/7C limits before runtime implementation begins.

Learned: separate dev-server and production-build launch paths are not enough
to make an oracle provenance claim. The browser observation now carries the
actual `react` export version, Vite's statically replaced build mode, the
`react-dom` export version that owns dispatch/commit, and the same boolean that
structurally selects the Strict Mode wrapper. React's own dev-only element
`_store` marker independently distinguishes the loaded development and
production branches instead of trusting the app module's Vite mode. That check
immediately found the first production fixture was still executing React's
development branch after the dev server ran in the same Vitest process;
`productionObservation` now scopes and restores `NODE_ENV=production` around
the build. The caller
microtask remains the asserted boundary rather than a DOM-stability wait:
waiting for the DOM would erase the very checkpoint ordering #92 must prove.

Decided: #75 is complete at immutable evidence commit `413f732`; #60 remains a
comparison arm and Phase 0B remains open. The tracker closure records the paired
candidate/control production results and does not promote the matching webpack
consumer failure into a package pass.

## 2026-08-25 — Immutable field replay clears the mixed server boundary (#75)

Learned: a fresh detached `c744187` package and fresh `c2f8235` chatbot
consumer reproduce the provisional mixed-projection result without overlays.
Two maintained runs have identical stable fields: HTTP 200, semantic digest
`9aea41a9…`, prompt present in server HTML with an interactive input at the
first query after settled navigation, zero empty slots, ordered prompt then
weather, no error page, and
only #81's canonical key warning followed by #80's body-props source error.
The full canonical hash remains intentionally per-run, as the runner's stable
comparison already records; the semantic digest and every behavioral field
agree.

Decided: preserve the React, #50, #60, and composed-reference arms verbatim and
move the cumulative consumer blockers from #75 to #80 and #81. Phase 0B cannot
pass until both field semantics and later roadmap phases are complete.

Learned: both the immutable candidate and its `REACT_FGR=0` control pass the
default Next 16 Turbopack production build through TypeScript and 18 routes.
Webpack is a pinned-consumer
baseline failure: both `REACT_FGR=1` and `REACT_FGR=0` compile, then Next rejects
the route's `getStreamContext` export identically. The integration does not
repair that consumer source.

Learned: the first evidence review correctly challenged the active arm's
`93c79b…` normalized lock against historical arms at `13dc2b…`. A fresh
`e51c563` package and fresh consumer installed today also produce `93c79b…`
and retain semantic digest `ee8deb40…` with `inputInServerHtml: false`.
`c744187` under that same resolution produces `9aea41a9…` with the input true.
The current-recipe predecessor arm now makes that causal comparison
machine-readable; frozen historical arms keep their original lock identities.

Learned: two final maintained-runner replays per same-lock arm preserve every
stable field. `e51c563` remains `ee8deb40…` with no server input; `c744187`
remains `9aea41a9…` with an interactive input at the first query after settled
navigation. Both finish the ordered turn with no empty slot or error page and
only #81 then #80. The predecessor's final recorded pair differs by one raw
Fizz byte while every semantic and browser field agrees, so raw bytes and the
canonical hash remain per-run observations outside the cross-run stability key.

Learned: `test/react-slot-feasibility.test.ts` could see all four expected DOM
changes while reporting zero observer records in a loaded full-suite run. The
records were still queued when the test disconnected the observer; draining
`takeRecords()` first makes the measurement deterministic without changing or
relaxing the four-mutation contract.

Decided: the matching-lock `e51c563` arm is a `predecessor`, not a stock React
`control` or immutable `reference`. Its two final observations and the two
`c744187` observations retain complete server/browser fields; validation
requires every semantic and browser field to match the canonical arm while
preserving raw bytes and canonical hashes as per-run observations. Each repeated
observation carries and validates the consumer lock, package commit, core
artifact digest, and Next artifact digest. Production evidence is likewise
bound to the active core and Next artifact digests.

Learned: a document-start diagnostic observer saw the pinned Next development
page replace the first parsed PromptInput node before `networkidle0`, despite no
hydration warning and an interactive result at the first post-navigation query. The field evidence
therefore does not claim DOM identity; minimized bridge/RSC/HMR tests remain the
Phase 6 identity and setup proof. The runner makes the field boundary explicit
by allowing a 30-second selector wait only for the client-only predecessor and
requiring the server arm's input at the first query after settled navigation.

Learned: after a detached Next process group had fully exited, macOS could reuse
its numeric group id and make the runner's zero-signal probe return `EPERM`.
Treating that as the original group still being live risks signalling an
unrelated group; the cleanup now treats `EPERM` like `ESRCH` and stops.

## 2026-08-24 — Prepared projections publish one isolated graph (#75)

Learned: the first abandoned-render correction used a global statistics
snapshot. A second review showed that restoring that snapshot could erase
unrelated committed work from a nested or interleaved render. This supersedes
the counter-delta description below: each prepared graph now owns its pending
statistics, ownership roots, and detached source dependencies. Commit publishes
that graph alone; disposal before commit leaves the global graph unchanged, and
a later commit of the disposed preparation is a no-op.

Decided: stop this session at the tested Phase 6D implementation boundary. The
user waived the outstanding consensus requirement for this handoff. Immutable
consumer replay, canonical evidence, and Phase 0B remain for the next agent.

## 2026-08-24 — Mixed projections stream and survive later RSC payloads (#75)

Learned: the first real RSC shell tracer counted `SlotShell` setup twice. The
client hydration render built a disposable object projection, then the layout
phase built the live graph. Markup and identity were correct, but that was not
fine-grained setup semantics.

Decided: the client prepares one graph during React render. At that point it can
mutate only its detached object DOM and keeps commit-phase work queued. React
renders and hydrates that snapshot, attaches the real refs, then activates the
same graph. The storefront now records one `SlotShell` setup. Client-only Strict
Mode required replay-safe deferred disposal so the prepared store survives the
layout-effect setup/cleanup/setup cycle.

Learned: the first Phase 6D review found two lifecycle claims the happy path did
not prove. Clearing the live-store ref during an HMR render was not rollback-
safe, and an abandoned initial render left its graph reflected in global runtime
counters. Accessor replacement now keeps the current store through render and
prepares its successor only after commit. Initial prepared work records counter
deltas privately and publishes them only if React commits it; the discarded-
render test proves live owners, computations, links, and edges do not change.

Learned: the mixed shell ships in the first Fizz chunk with the opaque React
fallback, then the opaque content arrives in a later chunk with no FGR host or
slot. In the real Vite RSC app, four later page/category payloads preserve the
server shell node, local `shell 1` state, and one setup while replacing its RSC
children. The cart and streamed recommendation remain live.

Learned: the error leg stays in React too. A rejected opaque thenable reports
once through Fizz's `onError` while the mixed shell and fallback remain in the
stream. On the client, an opaque React error boundary can replace its failed
child and retry without replacing the shell or resetting its local count.

Deferred: immutable chatbot/storefront replay, canonical corpus evidence, and
the Phase 0B gate still stand between this implementation and closing #75.

## 2026-08-24 — Mixed server slots need a committed React projection (#75)

Learned: a stateful compiled `<section>` with an opaque context-reading React
child reproduces the remaining server seam locally. The outer render enters
`ReactiveChildren`, the compiled host reads bridge children, and the detached
legacy renderer throws React's invalid-hook-call before it can emit the child.
The red differential also requires exact author host topology, ambient context,
zero hydration recovery, retained server shell/child/ref identity, and a live
compiled counter update.

Decided: the next implementation target is the accepted ADR 0002 model, not an
extension of the client portal. The compiled graph must publish a React-owned
host projection that the outer render can server-render and hydrate; opaque
children cannot pass through `islandHtml`, and compiled code cannot later
mutate the projected host nodes.

Learned: the existing server object DOM is sufficient as the compiled side of
that projection when it retains events, refs, properties, and mutation
notifications. React converts its snapshot to the exact author element tree;
the live graph mutates only the object tree and notifies `useSyncExternalStore`.
Commit-phase effects remain prepared until React has attached the projected
refs. The synthetic matrix now preserves ambient/package/compiled context,
server and child identity, Strict Mode, controlled input, local computation,
parent children updates, deletion, cleanup, and compatible Vite HMR.

Learned: stable per-object keys fixed keyed row moves but initially regressed a
hot revision: disposing the old object graph before React committed its
replacement remounted the opaque child at `slot=0`. Projection stores now
retire across accessor replacement and dispose only after the compatible
replacement commits. The Vite fixture retains the same child at `slot=1` while
still moving keyed projected rows by identity.

Learned: two provisional dirty-package chatbot runs both produced 84,445-byte
server responses with semantic digest `9aea41a9…`, zero empty slots, and
`inputInServerHtml: true`. Hydration kept the prompt live and completed the
ordered weather turn; only #80/#81 remained. This is diagnosis, not canonical
evidence: the maintained runner correctly rejected it against the frozen
`e51c563` artifact, and immutable replay waits for a reviewed commit.

## 2026-08-24 — Host-spread prompt mounts; body props leak bridge sources (#77/#80)

Learned: Puppeteer's text for React's parameterized `key` warning preserved an
unsubstituted `%s` while appending `Bridged`, so freezing it confused capture
format with semantics. The field runner now canonicalizes only that recognized
React warning to `react-warning:key-special-prop:Bridged`; unexpected console
text remains raw and therefore still fails the exact ordered gate.

Learned: matching a runner's hand-written outcome-name set to the manifest
vocabulary did not prove that each outcome had a behavioral assertion. The
final #77 evidence review caught that false exhaustiveness claim. Outcome
validation now dispatches through an exhaustive switch whose `never` arm makes
a newly admitted outcome fail typecheck until its field gate exists.

Learned: a fresh `c2f8235` consumer built from clean package commit `e51c563`
advances through the full ordered weather turn. The server response has semantic
digest `ee8deb40…` and zero empty slots; Chromium mounts the prompt, submits it,
observes the prompt before the complete weather text, and keeps the page live.
Two maintained reruns reproduce the same stable fields. #77 is no longer the
field blocker.

Learned: `Toast(props)` then executes `const { type } = props` inside its body.
The compiler leaves that declaration plain, so a React bridge's compact source
reaches `data-type`; #80 records the general body-destructuring role gap. A
separate rest-props bridge enumerates React's reserved `key` and triggers its
special-prop warning; #81 records that boundary. `rfx --graph` keeps `Toast`
native and labels `data-type` static, matching the emitted source leak.

Deferred: the prompt is still absent from server HTML even though it mounts on
the client, so #75's mixed server representation and hydration handoff remain
open. #79 keeps the pre-existing non-spread raw-HTML/explicit-child invariant
separate. #50/#60 reference arms remain byte-for-byte unchanged.

## 2026-08-24 — Whole-props host spreads must materialize structural children (#77)

Learned: the `b17b4be` client slot existed, but compiled `InputGroup` never put
its `fgr-slot` target in the DOM. Its source is `<div {...props} />`; lowering
emitted only `spreadProps`, whose runtime merge deliberately skipped
`children`. The resulting form and input-group host were healthy while every
React child stayed in a detached portal target.

Decided: lowering gives a spread operation structural ownership only when the
host JSX has no explicit child list. `spreadProps` publishes the merged
`children` winner through one source and `insert`, so source order remains
later-wins. Explicit JSX children keep their existing insert path and cannot
duplicate spread children.

Learned: the first exact-diff Consensus returned two approvals but also exposed
three reachable regressions: `dangerouslySetInnerHTML` could coexist with
spread children, every structurally eligible spread allocated a child effect
even when no `children` key existed, and a dynamic child gained an observable
comment node. Red tests measured all three. Child state is now allocated only
when a winner exists, the HTML/children conflict throws as React does, and a
same-owner child accessor shares the wrapper's tracking effect.

Decided: an approval does not waive a concrete finding. The first panel is
evidence that the candidate needed hardening, not permission to commit it. Its
Claude arm was also unpinned and took 833 seconds; remaining panels name
`claude:opus` explicitly and cap a reviewer at five minutes.

Learned: the pinned-Opus panel found two more reachable ownership conflicts.
Spread children could be inserted into void elements, and changing raw HTML to
children inserted the child before clearing the old `innerHTML`, erasing the
new node. Four red tests cover client void hosts, server serialization, both
transition directions, and `{ __html: undefined }` beside children.

Learned: Opus's third wording was stricter than React 19. React throws the
children/HTML conflict only when `__html` is non-null; its installed source and
a live React sequence both confirm that `{ __html: undefined }` is a no-op.
The actionable gap was still real: react-fgr treated undefined as empty HTML
and erased children. `setProp` now validates the wrapper but writes only a
non-null `__html`, while a previous raw-HTML owner is released before the next
child reconciles. Void detection uses the shared `VOID_ELEMENTS` table in the
runtime so template, builder, browser, and server paths agree.

Learned: the next exact panel found that key presence was still the wrong raw-
HTML owner. Re-reconciling `{ __html: undefined, children: "text" }` cleared
the child because `previous.has("dangerouslySetInnerHTML")` stayed true even
though no HTML had ever been written. The same review promoted explicit JSX
children, a compact-source seam guard, and cross-owner comment stability into
the #77 proof. Five red tests reproduced each claim; a sixth exercises a
nullable explicit child moving both directions across raw HTML.

Decided: raw HTML and an uncertain explicit child use a two-way reactive
handshake only on spread hosts that need it. The child publishes presence
before the deferred spread effect validates; raw-HTML release wakes a blocked
child slot so it inserts only after `innerHTML` ownership is gone. Statically
non-null children need no sources, and ordinary non-spread children pay only a
WeakMap miss. A child accessor whose slot owner changes now runs in a tracked,
disposable scope under the new owner, removing the comment without leaking the
old subtree. No component or host falls back to React.

Learned: the implementation-only panel exposed one last owner-lifetime bug.
The wrapper effect was parented to the first tagged child owner; after the
child switched owners, disposing the first branch silently killed the still-
needed wrapper. A red test now switches owners, disposes the first, then updates
the second. The wrapper belongs to the stable spread owner; every tagged child,
including the first, runs in its disposable tracked scope.

Decided: explicit-child registrations are created once outside their effects,
so reruns do not publish a false absence. A spread child discarded by explicit
JSX is not guarded or watched, and definite explicit children allocate no
coordination sources. The remaining non-spread raw-HTML/explicit-child conflict
reproduces without #77 and is tracked as #79 for Phase 8; the maintained
`late-explicit` spread test proves the changed path already throws correctly.

Learned: the next 2/2 approval still surfaced a real fused-sink hole. Fusion
skips non-insert operations, so two sibling spread hosts with direct nullable
children and the same dependency share one effect even though each host has
only one child. Removing tracking from `updateChild` therefore bypassed both
hosts. The first conditional repro used `when` slots and did not fuse; direct
nullable state produced the failing generated shape.

Decided: every uncertain-child spread host is watched before any fused effect
is created. Only fused sinks whose parent path is one of those hosts receive a
stable registered token; ordinary fused sinks keep the old call shape and cost.
The regression asserts both generated token calls and the runtime conflict.

Decided: supersedes the token decision above. A per-parent raw-HTML dependency
inside one fused effect still couples sibling hosts, and registering tokens
outside that effect obscures their lifetime. Watched uncertain-child inserts
now break fusion and use their existing `bindText` effects; every parent tracks
only its own raw-HTML source. Ordinary inserts remain eligible for fusion, and
the temporary token API was removed. The same regression now asserts two
independent `bindText` calls and no token helper.

Learned: the mixed-provider identity misses were test-flush races. Those tests
called `React.act` while leaving `IS_REACT_ACT_ENVIRONMENT` unset, then asserted
after fixed microtask counts. A cleanup-safe `withActRoot` now gates the full
render and unmount; ten concurrent package-provider runs pass.

Learned: the builder-path regression first used a compiled `<circle>` child and
exposed a pre-existing namespace gap. A child authored below a component call
lowers in the call site's HTML namespace even when the component later inserts
it below `<svg>`. The same failure reproduces through explicit `{children}`, so
#78 records it independently and the #77 builder test uses namespace-neutral
text.

Deferred: clean chatbot replay waits for a Consensus-approved implementation
commit. The provisional `slot-child-missing` corpus edits remain uncommitted;
the next replay will decide whether that outcome survives this fix. #78 does
not block the chatbot's HTML host-spread field case.

## 2026-08-24 — Mixed client slots originate in the nearest React host (#75)

Learned: a separately bridged compiled child under a compiled provider read the
default because the ordinary bridge created its portal as a sibling of the
compiled host. A package provider failed for the same reason. The portal's DOM
target was correct, but React context follows the portal fiber's ancestry.

Decided: the child host is not portal-ready until compiled placement reads it.
At that point, the runtime captures the compiled provider frame and asks the
nearest `REACT_HOST` to mount the portal. The package provider remains above
that host, compiled provider values publish through `useSyncExternalStore`, and
React child changes publish only after the parent commits.

Learned: mounting the hosted portal below the keyed compiled root initially
reset the React child's state on a compiled HMR edit. An early two-microtask
retention check worked but depended on scheduler timing. `ReactiveChildren` now
survives hot revisions, its host updates the existing portal entry, and the
scheduler releases replacements only after pending mounts can retain them. The
real Vite test keeps the child's `slot=1` state and DOM node through parent,
dependency, and hook edits.

Learned: the next Consensus pass found that a composed-provider to native-DOM
edit left the old composed React tree selected. Clearing that state was not
enough because React mounted a new empty host while rebuilt DOM remained in the
detached compiler container. A stable ref now moves those nodes into the newly
committed host. The HMR test removes the provider, observes the new native view
and default context, then proves later dependency and hook edits stay live.

Deferred: the ordinary bridge still uses the detached child renderer on the
server. The first server form of this tracer fails with an invalid hook call,
so mixed server composition, hydration from that representation, streaming,
and later Flight payloads remain open. Clean chatbot replay waits for a
Consensus-approved client-slice commit.

## 2026-08-24 — Direct hook roles cleared; mixed bridge slots lost provider scope (#75/#76)

Learned: a fresh chatbot at `c2f8235` with clean package commit `3d41cd2`
removes the old `attachments.files` exception. Both attachment hooks remain
native with accessor roles. The arm instead reaches the hook's intended
missing-provider error plus Radix's `AlertDialogCancel` missing-content error,
with zero empty server slots and semantic digest `5f3860d3…`.

Learned: both errors share one topology. `multimodal-input.tsx` and
`chat/shell.tsx` stay on React, so their compiled children enter separate
bridges. The ordinary bridge portals those React children as its own sibling,
outside the compiled `PromptInput` and package `AlertDialogContent` provider
closures. Phase 4's context adapters work inside the topologies they cover;
the missing mixed-slot closure belongs to #75 Phase 6C.

Decided: freeze `slot-context-failure` as the active outcome, keep #50/#60
unchanged, and treat #76 as complete only after this evidence commit passes.
The next implementation must compose or adopt mixed React children inside the
provider closure. It cannot solve the field errors by moving either module back
to React.

## 2026-08-24 — A direct hook return had no binding to carry its role (#76)

Learned: `useOptionalProviderAttachments` compiled `return useContext(...)`
but advertised a plain value because signature inference saw only a call
expression. Its caller therefore emitted `local() ?? provider`, returning the
provider accessor function; `attachments.files` then read a property from that
function. `rfx --graph` exposed the cause as “no reactive fields” in one
command.

Decided: direct hook-call returns reuse the existing hook-call resolver and
lowering policy. Compiled and built-in results pass through whole with their
shape/roles; specialized state/ref/memo/callback hooks reuse their normal
declarations; React-owned hooks use one island and reconstruct only a closed
known shape. No component, hook, or module falls back to React.

Deferred: a React hook island with an open-ended object-rest signature cannot
be forwarded without enumerating unknown fields and refuses by name. Clean
chatbot replay waits for a Consensus-approved implementation commit, so the
active artifact remains the pre-fix uncaught context failure.

## 2026-08-24 — Clean field replay clears #58 and stops at context (#75)

Learned: a fresh consumer at `c2f8235`, built from clean package commit
`e63c6dc`, emits an 80,175-byte server response with semantic digest
`ee8deb40…` and zero empty slots. The browser's frozen error changes from the
inline-script warning to one uncaught `attachments.files` exception before the
input mounts.

Decided: preserve the reference arm's caught `context-failure` semantics and
name the active shape `context-failure-uncaught`. The harness does
not weaken the old outcome: the new state requires non-empty/zero-slot output,
no prompt or error-page observation, and the exact context exception.

Learned: the active package changes the normalized pnpm lock recipe from
`13dc2b…` to `93c79b…` even in a fresh consumer using the manifest's exact
`pnpm add` command. The arm records that hash independently; reference locks
stay immutable.

## 2026-08-24 — The #58 closure was a provider chain, not one provider (#75)

Learned: composing only spread-only roots exposed two more detached seams in
the real layout. Radix `DropdownMenuContent` is Portal → Content; leaving that
wrapper on the old bridge rendered MenuItem outside MenuContent context.
`ThemeProvider` explicitly forwards `{children}`; leaving it detached produced
the final empty `fgr-slot` below next-themes' inline script.

Decided: `outerComposable` follows a stable linear all-foreign descriptor chain and
requires proof that the exact incoming child reaches a leaf, either through a
non-overridden props spread or a direct, non-defaulted children reference.
Compiled DOM, transformed/defaulted children, conditional topology, and spreads
overridden by structural children remain ineligible. The runtime marks the
forwarded child at any depth rather than assuming it belongs to the root
descriptor.

Learned: the first Phase 6B Consensus found that multiple foreign siblings
lower behind one array-producing thunk. The runtime could mark the outer thunk
but not the nested child accessor, turning the React child into `[object
Object]`. Eligibility now requires one child-carrying path, rejects direct
fragment children, and tracks spread order so an unknown later spread cannot
invalidate the child-carrier proof.

Learned: the temporary real chatbot arm now has full non-empty SSR and no empty
slot, Radix compound-context error, or script warning. It stops at the frozen
PromptInput `attachments.files` context failure, so #58 no longer hides #50's
capability gap. Clean provenance evidence must follow the implementation commit
before #58 is closed.

## 2026-08-24 — Stateless foreign provider closures compose outside (#75)

Learned: an opaque child reading ambient context makes the detached server
render fail with an invalid hook dispatcher, a stronger local #58 repro than
the empty RSC markers. The field provider wrapper is narrower than a mixed DOM
slot: its view is already entirely a foreign React Provider and it has no graph
bindings or effects.

Decided: analysis marks only that stateless all-foreign shape as
`outerComposable`. Its bridge invokes the raw descriptor factory with current
accessor-shaped props and a foreign-marked opaque child, then returns the real
React tree directly. Synthetic SSR/hydration has no FGR wrapper/slot, adopts the
server child, preserves provider context, and keeps child state/identity live.

Deferred: mixed compiled host DOM around an opaque child still needs the full
Phase 3 host-closure split; extending `outerComposable` to state/effects would
hide speculative-work and dual-ownership problems. Streaming, later Flight
payloads, the real chatbot arm, and Phase 0B remain open. #58 is not closed by
the synthetic slice alone.

Learned: the first Phase 6A Consensus showed that “foreign root” did not imply
“all-foreign subtree.” `<Provider><div>{children}</div></Provider>` hid compiled
DOM in the island child thunk, and a bare props-object parameter was mistaken
for child forwarding. Eligibility now requires an actual rest/whole-props JSX
spread and an island descriptor with zero explicit children/JSX/render props.
Negative client coverage proves mixed DOM keeps its live `fgr-slot` path and
no-child wrappers keep their prior diagnostics/mode.

Learned: local class and sibling islands share the generic `island` bit with
bare-package components. The Phase 6A decision is package-provider-specific, so
IR now records island provenance and eligibility requires `foreign`; a local
class spread wrapper stays on the ordinary island/slot path.

Learned: conditional/match foreign views lower to fresh accessor thunks, so
marking them outer-composable remounted the opaque child on unrelated parent
renders. An explicit `children=` prop also duplicated the spread-only carrier.
Eligibility now accepts only direct descriptor/stable-fragment topology and
rejects explicit children props; conditional, explicit-child, and sibling
fixtures pin the exclusions.

Learned: the approved slice still had a dev-only hook-order hazard if HMR
changed an export between eligible and ineligible shapes. `canPortal` now runs
before the outer-composable branch, so the same bridged fiber sees an invariant
hook list across that edit.

## 2026-08-24 — Escaping JSX follows the callback value edge (#74)

Learned: the #51 module had two execution owners even though it had no bailout
unit. `Toast` lowered natively, while lowercase `toast()` remained ordinary JS;
its residual JSX was later transformed by React/SWC and called raw `Toast`,
producing an `HTMLDivElement` as a React child. Ordinary JSX-producing functions
now emit React values and bridge only their compiled component references.

Decided: inline JSX callbacks to unknown foreign calls default to
`callback-adapter`. A compiled caller remains lowered as `compat`; only its raw
callback statement becomes React JSX. The same callback/key retains the bridged
DOM and one compiled setup, while an unrelated declaration remains native.

Learned: “callback” alone is not evidence of a render sink. Collection methods,
promises, timers, microtasks, and event subscriptions are known non-render or
deferred phases and now refuse JSX with `callback-phase`. Direct JSX at an
opaque call refuses with `jsx-expression`; a DOM sink needs an explicit
contract rather than receiving a React value by accident.

Deferred: stored async callback scheduling/error routing, opaque DOM
materialization, and errors thrown later during compiled bridge setup remain
unsupported. The real weather-toast result is B-class behind #58; #50/#60 stay
comparison arms.

Learned: the first focused Consensus found the same edge missing in compiled
hooks and found compiled view calls into lowercase React-value helpers falling
through as dynamic DOM text. Hooks now share the raw-escape classifier.
React-value helper calls in view position become a single reactive island
descriptor; the compiled parent, reactive source, and bridged child each retain
one setup across updates. Reactive state and prop reads inside the supported
synchronous foreign callback are evaluated at invocation and pinned by test.

Learned: the second focused Consensus found module-wide producer ownership was
broader than direct call-site adaptation. A local holding `renderBadge()` could
reach `bindText` as a React object, and a deferred `.then()` nested inside an
unknown render callback bypassed the phase refusal. React-value locals now
carry a claimed-use count and adapt only in child position; attributes and
other escapes refuse. Deferred-sink detection is transitive through the outer
callback. `compiled-view` is now an explicit tested plan role.

Learned: the final focused gate found the local claimed-use verifier was inert
because it counted only free references from the declaring block, and found
host-only callback transforms missing a React ESM import. React-value locals now
use the same consumer counter as JSX locals; arrays, opaque arguments, and
attributes fail by name unless the value is a direct adapted child. Any raw
callback transform marks React as required even when it bridges no compiled
component. Host-only ESM output is pinned.

Learned: the final prop check still matched only direct calls/identifiers, so a
ternary could hide `renderBadge()` one level down and reach a compiled child as
`[object Object]`. Props now use the same recursive producer/local scan as
child expressions and declarators; the exact nested ternary refuses.

Learned: spread props and hook return shapes were the last two independent
sinks. `{...{ content: renderBadge() }}` never entered the named-attribute
branch, and hooks never ran claimed-use verification, so both could publish a
raw React object. Spread arguments now use the recursive scan and hooks verify
every React-value local before producing a signature.

Learned: `return renderBadge()` in a hook bypassed local claimed-use accounting
because it declared no local at all. The merged hook return expression now runs
the recursive producer/local scan before signature construction; direct and
bound hook return shapes both refuse once, with the same diagnostic.

## 2026-08-24 — Context identities seed publicly; values publish on commit (#73)

Learned: holding fine-grained flushes did not make a render-phase context write
safe. A React transition that rendered a new provider value and then suspended
changed the compiled DOM to the abandoned value once the task-boundary hold
released. `ContextTap` now stages the render value and publishes it in layout
before releasing the shared hold. Evidence: the transition/Suspense regression
in `test/foreign-context.test.ts` failed with `abandoned` before the change.

Learned: React DOM Server keeps its active context value in a different internal
slot than the client. The bridge rendered `default` under a provider when it
read `_currentValue`. Generated bridge metadata now reads its fixed identities
through public `useContext`; React 19 server discovery uses loop-safe public
`React.use(Context)`, while React 18 refuses only a late dynamic server
identity. Metadata propagates through imported compiled hooks and direct
context props; its facts are collected by analysis and only projected by
lowering.

Learned: a Consensus worker's temporary probes separated two superficially
similar failures. `const alias = Ctx; useContext(alias)` was a real metadata
gap and produced a transient default on every bridge mount; analysis now
resolves direct immutable aliases before projection. The chained-stream probe
was not a runtime failure: it searched raw HTML for `one:two`, while correct
hydratable output is `one<!--slot-->:two`. Only the valid alias case became a
maintained regression.

Learned: the focused follow-up Consensus found two ways metadata could stop
being a module identity: `CONTEXTS[index]` hoisted the component-local index,
and a nested parameter named like an outer context alias inherited that alias
by spelling. Analysis now accepts only identifier/noncomputed-or-literal-member
module expressions and resolves a direct alias only at the walker's exact
function-body binding depth. Imported compiled components propagate their
symbol metadata too; client capture is retained for unrelated nested contexts
and public seeds are reapplied afterward.

Decided: `context-adapter` is a known-identity value-edge contract, not a module
mode. Compiled→compiled stays owner-scoped and fine-grained; compiled→React
uses a real Provider around the consumer; React→compiled seeds publicly and
publishes on commit. The mixed package fixture keeps `Unrelated` native and does
not rerender its React consumer for an unrelated compiled update.

Deferred: opaque computed identities and context-prop defaults do not receive a
context-adapter claim. PromptInput field success remains B-class behind #58;
#50 stays a comparison arm rather than active fallback.

## 2026-08-24 — React owns the narrow slot-bearing host closure (#72)

Learned: public React composition is feasible without a nested root or detached
child render when ownership moves at the host closure, not at the component.
The real fine-grained signal/effect runtime can keep computation compiled and
publish a committed snapshot through `useSyncExternalStore`; React then renders
the exact author topology and opaque child in the outer server/hydration tree.
The spike retained the server region and keyed child across a compiled update,
preserved context and ref, kept compiled setup at one, and recorded zero
compiled DOM mutations. Evidence: `test/react-slot-feasibility.test.ts`.

Decided: a `react-owned-slot` transfers host ownership for the smallest closure
containing the opaque value. React alone mutates that closure; the compiled
parent and unrelated declarations remain compiled. Rejected detached rendering,
nested roots, raw-HTML fragment wrappers, portal-after-hydration replacement,
and whole-component fallback. See ADR 0002.

Deferred: the spike is test-only by design. Production compiler projection,
context adapters, RSC/Flight representation, streaming, and later payloads stay
in Phases 4–6. The active chatbot remains `blocked-by-#58` B-class evidence.

## 2026-08-24 — Deferred local edges relink through one Next ownership plan (#71)

Learned: #52 was not a statement-hoisting problem. `surveyModule` already read
every declaration before unit analysis, but `ModuleScope.locals` omitted
identity aliases such as a later `const HitboxLayer = memo(PureHitboxLayer)`.
Collecting those aliases to a fixed point resolves earlier JSX while leaving
the AST in source order, so the runtime TDZ is unchanged. Evidence:
`test/later-memo-binding.test.ts`.

Decided: the Next incremental mechanism is deferred local-edge resolution in
the process-wide sibling registry. The serialized include policy, source text,
and package cache tag determine a decision; every sibling read remains a
bundler dependency. A changed source or include fingerprint relinks instead of
reusing a path-only manifest. Evidence: `packages/next/src/ownership-plan.ts`
and the edit/order cases in `test/next-loader.test.ts`.

Learned: module fallback reason and fatal hook-edge validation must be computed
before either `adapted-bailout` or `hook-island` returns. Hoisting one shared
validation closes #49 without making the fallback cause itself policy.

Learned: the first Phase 2 Consensus pass found that reconstructing hook edges
from named-import regexes omitted `import * as Hooks; Hooks.useThing()` and
that the plan constructor accepted blank provenance identities. Hook edges now
come from the compiler's scope-aware parsed call collector (including lexical
shadowing), and every exposed cause, contract endpoint, and dependency identity
fails closed when blank. Evidence: the namespace/shadow cases in
`test/next-loader.test.ts` and invalid-input cases in
`test/next-ownership-plan.test.ts`.

Learned: the focused follow-up review exposed a third import/export identity
gap: a default-imported hook was recorded as public name `default`, while the
sibling manifest was keyed only by its local declaration. Manifests now carry
an explicit public-hook-export map (including named re-export aliases), so both
native compilation and React-fallback refusal resolve the same exported
binding. An empty map is meaningful for new manifests; absence retains legacy
manifest compatibility. Evidence: the native/fallback default-hook case in
`test/next-loader.test.ts`.

Learned: a timed-out Consensus worker left `test/zz-hookprobe.test.ts`, which
showed `transformForNext` compiling a module that its serialized policy marked
excluded. The temporary probe was removed after promotion into the excluded-
importer regression. Both Next bundlers now audit every client module and let
the serialized plan return excluded source unchanged; this also makes the
symmetric excluded-importer → compiled-hook edge visible and fatal. Refusal
errors carry consulted dependencies back through `loader.cjs`, so fixing the
sibling retriggers the failed module instead of leaving a stale error.

Deferred: Phase 2 exposes only the plan slice consumed by binding resolution,
hook edges, and canonical manifest diagnostics. Context, callback, and RSC slot
contracts remain in their later phases.

## 2026-08-24 — Ownership resolution accumulates facts; it does not join modes (#70)

Learned: a pairwise conflict table was insufficient. A complete SCC can carry
`compiled-required`, `explicit-exclude`, and `compiled-unsupported` together,
which produces two minimal refusal pairs. Semantic impossibility now wins the
tie deterministically, and projected causes are stable fact IDs rather than
constraint names. `test/ownership-plan.test.ts` preserves both same-kind fact
IDs through its cyclic fixture and exercises the triple conflict.

Decided: reject a mode lattice. It would make an opaque value look React-owned
and let a projection smuggle policy into a join. Facts accumulate to a finite
fixed point; owner, knowledge, and crossing strategy remain independent.

Deferred: Phase 2 chooses whole-program pre-analysis, optimistic relinking, or
deferred manifest linking. Whichever mechanism it chooses must implement the
same invalidation relation and byte-identical plan; Phase 1 does not select a
mechanism by accident. `docs/ownership-plan.md` records that boundary.

## 2026-08-24 — Phase 0A passes with failures preserved, not averaged away (#69)

Learned: #50 and #60 are orthogonal interventions, not independently green
applications. #50 alone has the same empty RSC slot as the active candidate;
#60 alone restores complete server output and then reaches #50's
`undefined.files` context crash. Composing the two pinned implementations is
the only reference arm that observes the submitted prompt followed by the
complete weather text, but it then hits #51's
`HTMLDivElement`-as-React-child failure. Stock React is the only fully passing
arm.

Learned: the active candidate signature is structural and stable across the
same integration boundary: HTTP 200, no input, and one empty
`fgr-slot:&:/&`. The browser also reports React's script-tag warning, but that
is supporting fallout rather than the #58 identity.

Decided: Phase 0A can pass because every runnable and failing arm consumed the
same provenance-backed input artifact and every failure is first-class. The
canonical corpus digest freezes the apparatus and reference identities. The
consumer gate remains blocked: only post-#58 candidate success can close it.

Learned: the first composed-reference green result was false. The consumer's
reused `.next` cache mixed prior package installs; after the Consensus dissent
forced the runner to verify installed artifacts and clear that cache, a clean
composition observed prompt-before-weather, then failed at #51. The
runner now owns server/browser cleanup and rejects any live result that differs
from the stable fields of the exact frozen arm record. Next dev assigns a new
Turbopack module identity on each clean compilation, so the stored canonical
hash identifies one build; the runner separately requires two requests against
that build to normalize byte-identically. A separate cross-build body digest
excludes framework resources and volatile IDs but gates authored tag, text,
class, stable-attribute, and structural-marker changes exactly.

Learned: the consumer speaks AI SDK UI-message SSE while the upstream fixture
records provider events. The replay preserves event order and the terminal
finish reason/usage but adds the UI start/step/finish envelope. It does not
sleep the fixture's nine 10 ms clock advances; `recorded-inputs.test.ts` proves
that schedule separately, while the browser arm proves rendered order and
content. The exact Next integration config is committed as a text fixture so
its frozen hash is independently checkable.

## 2026-08-23 — Bundle totals are exact; post-minification ownership is attributed (#68)

Learned: Rollup exposes per-module `renderedLength` before Vite's final
minification, while the emitted chunk has the exact shipped byte length after
minification. There is no honest exact module boundary in minified output.
Method v1 therefore apportions each chunk's exact UTF-8 bytes by those weights,
using deterministic largest-remainder rounding; category shares are estimates,
but React + compiled + adapters + application always equals the exact emitted
JS total and every shared chunk is visited once.

Decided: wrapper/minifier overhead has no surviving module boundary, so method
v1 distributes it proportionally with the rest of the exact chunk bytes;
application means attributed bytes from unclassified modules or all bytes in a
zero-weight chunk. React, compiled-runtime, hydration, React-interop, and Next
adapter classifications are scoped to explicit react-fgr checkout roots or the
installed package roots, never generic consumer `src/` or `packages/` names. Real
minified Vite builds pin both sides: React has React bytes and zero compiled
bytes; the compiled arm has compiled bytes and zero React bytes.

## 2026-08-23 — A green measurement gate must have rejected a mutant (#67)

Learned: the compiled-shell control had proven repeatability but had not run a
negative control. A report with one invented compiled recomputation now proves
that field participates in same-arm canonical identity; it does not detect an
instrument consistently biased to the same wrong value. A report attributing
the observed React text mutation to compiled execution does fail an independent
observer-total gate. The registry evidence states that difference.

Decided: the registry now carries distinct `phase0Foundation` and
`consumerGate` states plus a class on every gate. Consumer success additionally
requires a passed foundation. Candidate success remains a
consumer obligation; real runnable reference replay, monitored #58 failure,
bundle attribution, and aggregate identity freezing remain foundation work.

## 2026-08-23 — The corpus registry makes incomplete gates executable (#66)

Learned: closing #50 and #60 as reference did not preserve their code. Both
worktrees still pointed at `126171e` with uncommitted changes. They are now
immutable local branch commits (`124dfb5` and `a14d152`), each full-gated and
Consensus-reviewed. Both first review passes found a convention leak that the
original behavior checkpoint had hidden, so a reference arm still needs to be
safe enough to serve as an oracle.

Decided: Phase 0 remains `partial`. The compiled-shell control, input recording,
and current-artifact normalizers pass, but the chatbot recording has only
reserved labels—not real runtime arms—and #58 still empties the candidate's
server output. Production bundle-byte partitioning is also not connected to a
corpus build. The registry validator refuses to call Phase 0 complete while
either gate is open.

Decided: corpus entries name paths and immutable upstream/reference identities;
required gates name evidence and blockers separately. A runner existing is not
the same fact as a phase gate passing.

## 2026-08-23 — Canonical server output must not become repaired output (#65)

Decided: normalize server HTML into a versioned token artifact, not another
HTML string and never a browser DOM. Browser parsing could close, reparent, or
drop the malformed structure the corpus is meant to catch. The tokenizer
preserves text and meaningful whitespace, tag/attribute case, raw Flight
scripts, ordinary comments, Suspense markers, and FGR slot/empty markers in
order; only attribute order and quote representation normalize.

Learned: the modern-web guidance catalog has no server-serialization guide;
its nearest results concern document semantics and form UI. The repository's
no-repair requirement is therefore the controlling standard for this seam.

Decided: canonicalize the current `ManifestSet` now, including checkout-root
replacement and discovery-order independence, but do not invent an ownership
plan shape. Plan/cause normalization remains blocked until Phase 1 defines
`ownerOf`, `contractFor`, `causesFor`, stable identities, and their ordering.

## 2026-08-23 — The first chatbot trace records inputs, not a lucky live turn (#64)

Learned: the surviving clean `vercel/chatbot` clone is pinned at `c2f8235`, and
its own `lib/ai/models.mock.ts` supplies a better first replay source than the
earlier gateway run: weather text, token usage, stream IDs, word boundaries,
trailing spaces, and one 10 ms delay after each of nine deltas are all in one
Git blob (`efcc7a1`). No network request occurs in that flow, so the artifact
records `network: none` instead of silently omitting network evidence.

Decided: replay is a strict cursor over unstable inputs. A cursor under each
reserved arm label must ask for
the same channel, operation, and canonical request at the next sequence; every
event must be consumed exactly once. Clock advances are returned as data and
never slept, so the 90 ms upstream schedule is verified without introducing
90 ms of test timing or scheduler variance.

Deferred: these are three independent cursors through one shared consumer, not
three runtime integrations. The labels reserve the eventual React-control,
candidate, and reference roles and make failures attributable; binding the
recording to those real arms belongs to the later full-app corpus child.

Decided: the artifact identity is SHA-256 over validated canonical bytes, while
upstream provenance carries repository, commit, path, and Git blob. The content
identity answers whether arms used the same recording; the blob answers whether
the recording still names the source it claims.

## 2026-08-23 — The compiled-shell control measures the owner that worked (#63)

Learned: the real `compiled-shell-react-app` control needs no artificial
bailout. `CompiledShell` imports `ReactApp` from a bare package, so the compiler
keeps the shell on compiled execution (`compat` for its named island) and React
owns only the app. The mount-update trace enters `ReactApp` twice under both arms;
only the React control also enters `CompiledShell` through React. The candidate
sets up `CompiledShell` once and records zero compiled graph evaluations after
initial settle.

Learned: React 19 changes the button's existing text node for the click. The
update-window observer reports one `characterData` mutation and retains the
button identity. In the candidate, the target sits inside the explicit
`fgr-island` host, so the collector attributes it to React and checks the React
plus compiled totals against the independent observer total. This is valid for
the one-boundary control; it is not a general substitute for the call-site
attribution required by later ownership sandwiches.

Decided: keep the control and collector under `test/corpus/`. They prove the
measurement contract without adding a production instrumentation API or
runtime branches before the wider corpus shows where those hooks belong.

## 2026-08-23 — Runtime work is evidence, compiler mode is not (#61/#62)

Decided: the Phase 0 report counts executed React component entries and
compiled setup attempts because replayed or abandoned work still costs work;
commit outcome is a separate scheduling classification. Compiled reactive
recomputations start only after the initial settle point, so component setup
and initial graph construction cannot inflate the update score.

Learned: the existing `stats.computations`/`stats.effects`, RSC `setupRan`, and
benchmark `MutationObserver` each measure a useful fragment, but none can
attribute a mixed React/compiled run. In particular, an observer can validate
mutation totals but cannot say which runtime called the mutation. The Phase 0
contract therefore marks mixed attribution invalid until call-site counters
and observer totals agree.

Decided: zero, unavailable, unsupported, and invalid are separate observation
states. Portals keep their logical ownership path for alternating-depth counts
while DOM writes follow the physical runtime that performed them. The
`compiled-shell-react-app` control pins the consequence: one native shell, one
React island, and zero compiled recomputations for the useful update.

Learned: the first pre-commit Consensus pass rejected an ambiguous window: the
run envelope included mount and cleanup while the shell's DOM numbers described
only its update. The frozen contract now gives every update-work metric the
same first-settle-to-final-update-settle interval. That review also caught
locale-dependent sorting and sparse arrays, both of which made purportedly
canonical JSON environment- or representation-dependent.

## 2026-08-23 — React-fallback sibling truth survives resolution (#59)

Learned: the Next loader correctly decided that a hook-island module stayed on
React, then deleted its sibling-registry entry. That deletion erased the final
decision. A later compiled importer re-analyzed the source without the loader's
module-level fallback rule, saw the component's native unit, and emitted an
import for `__fgr$raw$X` even though the fallback module emits only its ordinary
React export.

Decided: a React-fallback registry manifest has no compiled hooks, exposes its
public components as bailout/React components, and has no client-boundary raw
map. The loader records that manifest when it falls back, and on-demand sibling
analysis derives the same result when the importer is transformed first. Both
orders are pinned in `test/next-loader.test.ts`; the importer islands the
ordinary export and never names `__fgr$raw$Reasoning`.

## 2026-08-23 — Recovered the parallel spec work and chatbot fix together

Decided: preserved the uncommitted `<X.Provider>` package-member fix as
`a18eb22` before combining it with the already-merged #55, #56, and #57 work on
`seth/integration`. The only merge conflict was the journal prefix; both sets of
entries remain. `src/compiler/analyze.ts` merged automatically, so the combined
gate, not conflict editing, decides whether the compiler changes compose.

Learned: `/private/tmp/fgr-pending-work-20260823-1249.patch` exactly matched the
live three-file diff (SHA-256 prefix `7139631a`). A second copy lives outside
temporary storage at `../react-fgr-recovery-20260823/current-primary-worktree.patch`.

Learned: the first combined full-suite run passed 943/944 tests but the Next
store assertion saw a partial sidechannel summary (`11 native`, then `9 native`
when rerun), while both `react-fgr-census.json` and the sidecar finished at the
expected `15 native, 1 compat`. An untouched-main control passed, and a clean
combined rerun passed the full Turbopack, webpack, and React purchase flow. This
is the existing build-exit summary race, not a compiler deopt; the artifact is
the reliable coverage result.

## 2026-08-23 — Narrowing a set of `let`s, and why purity is the gate (#56)

Learned: the single-`let` fold generalized without a single new runtime
primitive. `guarded(init, test, () => value)` composes, so an `if`/`else if`
ladder is just the same marker built from the last branch outwards — the first
`if` ends up the outermost test, because an earlier guard must win where the
sequential-guard form let the later one win. Every value the fold emits is what
a hand-written ternary chain per name would be, which is why the emitted hook
reads `computed(() => guarded(guarded(0, c >= 100, () => 1), c >= 300, () => 2))`
per narrowed name and nothing else moved.

Learned: the purity gate cannot be unconditional without regressing #43.
Duplicating a condition is only forced when *two or more* names narrow over it,
and `let x = 0; if (check(n)) x = 2;` compiles today with `check` called once.
So `isPureExpression` gates the test only when `order.length > 1`; a single
narrowed name keeps evaluating an opaque condition exactly once, as React does.
Pinned both ways (`test/control-flow.test.ts`, "still folds a single `let`
behind an opaque condition").

Learned: the initializer is the fall-through *and* the stand-in for any branch
that leaves a name alone, so the fold counts how many times it materializes.
Used once it is carried as-is; used zero times (an `else` assigns on every path)
or more than once (some branch skips this name) it has to be duplicable, which
is the same purity predicate. That is why `let tier = seed()` with a skipping
branch refuses by name rather than dropping or double-calling `seed`. The
folder's own `guarded`/`defaulted` markers count as pure functions of their
arguments, so a value this folder built stays duplicable for a following chain.

Decided: a mixed chain resolves as the guard tree, and what the guard tree says
about an assignment in it stands — `if (on) return <p/>; label = "second";`
still refuses with the post-view-reassignment message, now for a set as for one
name. Making an outer `let` writable from inside a returning branch would need
the binding to be branch-scoped after it may already have entered a view; the
composition that *is* real and now compiles is a set narrowed entirely inside a
returning branch (`guardBranch` runs the folder over its body).

Decided: "nested chains" means the `else if` ladder, not an `if` inside a
branch. A nested conditional needs each branch's contribution to compose against
an arbitrary prior value rather than the declared initializer, which pushes the
duplication gate onto branch values and roughly doubles the builder. It refuses
with the flattening spelled out (`if (a && b)` … `else if (a)` … `else`), which
is a mechanical rewrite the author can make.

Deferred: nested conditionals inside a branch, per above. Loops assigning to
`let`s and non-returning `switch`es stay out of scope, as the spec listed. No
fuzzer plan segment for narrowing — the differential arm in
`test/differential/compiler-coverage.test.ts` compares every branch and both
effect traces against React 19, which is the bar the spec set.

Noted for the fixture lesson: nothing in the suite used a multi-`let` `if` as
its bailout trigger, so nothing needed rotating. The two `if`-based bailout
fixtures that remain (`if (value) { void 0; }` in `test/cross-module.test.ts`)
refuse on a non-assignment statement and are unaffected by this or any
narrowing-shaped spec.
## 2026-08-23 — An inline IIFE is a named helper without the name (#57)

Learned: the feature was almost entirely wiring, as the spec guessed. #42's
`analyzeViewCallback` and #43's `guardBranch`/`analyzeSwitchTail` already do
the work; what was missing was a syntactic recognizer in
`analyzeChildExpression` ahead of the `jsx-expression` bail, and an env
parameter on `buildView`/`branchViewOf` so a guard tree can resolve against
something other than `ctx.env`. The IIFE's own statements never touch the
unit's binding list, which is what makes an IIFE inside a `.map()` row work
unchanged — row bindings are just the env it forks from.

Learned: the claims accounting needed nothing. Reads of a unit-level JSX
`const` inside the IIFE body resolve through the same `viewLocals` records
(`Env.fork` copies the map but shares the record objects), so `uses` still
aggregates and `verifyUnitViewClaims` balances. The double-refusal the spec
warned about does not appear: the refusal path returns a placeholder view
instead of falling through, so an escaping JSX `const` declared *inside* the
IIFE reports exactly one `jsx-expression` (pinned by a `toHaveLength(1)`).

Decided: leading `const`s become a new `ScopeView`, not branch bindings. A
`when`'s `bindings` are emitted inside the consequent thunk, and the field
shape reads `count` in the guard *test* — so those bindings have to outlive
any one branch. The scope lowers to a wrapper arrow that runs exactly once,
where the view it carries would otherwise have been built; claim order is
therefore the view's own, and `isSlotView` judges a scope by what it wraps so
`deferEagerAfterSlot` still defers it correctly behind an earlier slot. "The
frame disappears" is true in the sense that matters: nothing re-invokes it per
update — the branches inside are `when`/`match` slots reading the bindings
live.

Decided: an IIFE with *declared parameters* refuses alongside one called with
arguments, even though a zero-argument call would bind them `undefined`.
Same message, and the shape is vanishingly rare; the alternative is unbinding
names for a frame that does not exist.

Decided: a non-literal callee stays refused as a syntactic rule, pinned with
`(0, () => <b/>)()` and `(() => <b/>).call(null)` — both are the same
semantics as the claimed shape and both keep the old message. This is a shape
claim, not an inlining pass, and the tests say so by name.

Noted, pre-existing and not touched: `{helper()}` where `helper` is a
module-level lowercase function returning JSX compiles `native` as a plain
dynamic slot and emits the raw call — `containsJSX` sees no JSX in the call
expression, so no gate fires. Unrelated to this change (v0.2.23 does the same),
but it is the hole a future "module-level view helper" spec should close.

Deferred: guard ladders inside a render-prop body still refuse with #42's
single-trailing-return message. The machinery now exists in a reusable shape
(`analyzeInlineIIFE` is `analyzeViewCallback` with a guard tree instead of one
return), so folding them together is a smaller job than it was — but no field
sighting asked. Deferred: a fuzzer plan segment for IIFEs; the differential
suite (`test/differential/inline-iife.test.ts`) is the React-as-oracle bar
here, and the fuzz suite stayed green over the building blocks.
## 2026-08-23 — Rest reads normalize onto the props path (#55)

Learned: the whole feature is a pre-pass. `rest.defaultValue` and
`rest["aria-label"]` are rewritten to reads off the props parameter *before*
`analyzeBody` runs, so reactivity, handler snapshots and effect dependencies
all arrive by construction — `restProps` hands out exactly what the props
record hands out for a key, so nothing downstream can tell the two apart. No
runtime entry point was added; `readInput(_$props.defaultValue)` is the entire
lowering. A key the pattern destructured folds to `undefined` at compile time
(the proxy hides it, which is also React's answer).

Learned: routing through that path exposed two live holes nothing had reached.
`props["aria-label"]` was never normalized — `applyProp` received the accessor
and the DOM got `aria-label="() => ..."`. And a handler's snapshot prelude
emitted `props.x()`, which throws for a bridged parent, because bridge props
are compact sources, not accessors; it now emits `readInput(props.x)`. Both are
pinned in test/rest-reads.test.ts ("the props-object path the rest reads
share") — the bridge one fails against v0.2.23.

Learned: mutating the source AST in the pre-pass leaked into the React
fallback. A unit that bails for an unrelated reason is re-emitted from the
program AST by react-compat, so a normalized body emitted `_$props.x` naming a
parameter React never passes. The pre-pass now normalizes a clone, and the
props parameter takes a `fresh("_$props")` name so a source-level `const props`
in the same body cannot be captured. Pinned by "hands React the source it wrote
when a reading unit bails for another reason".

Decided: `Ctx.rest.uses` stays a pure count. Because normalization removes every
static read before the check runs, the surviving-reference test is unchanged —
what changed is only the message, which now names the class it found (computed
key, enumeration, write, escape) instead of one generic sentence. Writes
(`rest.x = 1`, `delete rest.x`) are deliberately *not* normalized so they fall
into that check rather than emitting `readInput(...) = 1`.

Deferred: the fuzzer's `spread` segment does not generate reads; the
differential fixtures in test/differential/spread-props.test.ts are the React
oracle for now. `props.x = 1` on a props-object unit still emits an assignment
to a rewritten read — it refuses today for an unrelated reason
(`reactive-statement`), so no shape reaches lowering, but the hole is real if
that refusal ever narrows. Rest patterns in hook parameters keep `hook-params`,
per the spec's out-of-scope list.
## 2026-08-23 — The chatbot integration, re-measured on main: spread was already fixed, and fixing it exposed three bugs

Supersedes the entry below on one point: its census (12 native / 111 bailout)
and its "spread-props is the ranking item" conclusion were taken against the
`v0.2.22` release tarball, which predates `24a23f7` (#41) by 26 commits.
Spread and rest props already compile. Re-measured on `main` (0.2.23), same
app, same boundary: **89 native, 81 compat, 12 bailout**. Every
`components/ui/*` module reports only `foreign-component` warnings about radix.
Issue #53 closed as already fixed.

Learned: **pin `main`, not a release, when hunting compiler gaps.** CLAUDE.md's
consumer preflight pins an immutable tag, which is correct for a consumer
integration and exactly wrong for this. A whole issue list was aimed at work
already done. The two modes want different instructions.

Learned: **`<X.Provider>` was matched on the property name alone.** radix
exports `TooltipPrimitive.Provider`; `analyzeJSX` read it as dynamic scoping,
emitted `provide TooltipPrimitive <- static`, and dropped the real component
along with every child it was handed. `TooltipProvider` wraps `{children}` in
the chatbot root layout, so the whole page rendered empty with no diagnostic.
Fixed: a binding imported from a bare package is a component member; anything
module-local or from a relative sibling keeps the provider path. A context that
genuinely arrives from a package loses only the optimization — it islands, and
React scopes it. Three regression tests in `test/react-island.test.ts`; 877 pass.

Learned: **more native coverage is what made these reachable.** All three bugs
found this session sat behind modules that used to bail out on `rest-props`.
#41 did not introduce them; it stopped hiding them. Expect the same shape from
every future coverage win — the census going up is also a claim that more
runtime paths are now live.

Learned: **a bridge's React children cannot server-render through a nested
`renderToString`** (#58). `react-server.ts` registers
`registerIslandHtml(view => new ServerRaw(renderToString(view)))`, and
`createBridgeState`'s `childHost` getter fills the slot with it. In the App
Router those children are an RSC subtree — client references and `<Suspense>`
over async Server Components — and a detached synchronous pass with no flight
context renders nothing. Silently: an empty string is a valid result. The
instrumentation that pinned it, worth repeating rather than re-deriving:

    [fgr-trace] bridge TooltipProvider childrenDefined= true serverHtml= true
    [fgr-trace] childHost read, serverChildren defined= true claimed= false
    [fgr-trace] slot fill, html= "<!--&--><!--/&-->"

Every wiring step succeeds and the render itself returns empty. This is the
one blocker still standing between the chatbot and a working compiled page.

Learned: **sibling resolution reads the directive, not the mode** (#59). A
compiled module importing a component from a react-fallback sibling emits
`__fgr$raw$X`, which a fallback never exports — a hard build failure. I first
recorded this as evidence for #48 and was wrong: it fails identically when the
loader processes the sibling normally, so `include` is not involved.
`resolveLocalBoundary` already knows the real mode.

Decided: fixed only the `<X.Provider>` bug here. #58 wants the bridge to
compose children into the *outer* React render rather than string-rendering
them detached — a design change to the server seam, not a patch, and not
something to attempt in the same pass as an unrelated fix.

Deferred: the app still renders empty on `main` because of #58, so nothing
downstream of it is verified — no live chat turn, no artifact panel, no
hydration check at 89 native units. The 0.2.22 arm of this work did verify a
full chat turn (tool call, streamed response, native Weather card); that
evidence does not carry forward to 0.2.23.

Learned (method): `npx rfx <file> --graph` on the real file found the Provider
bug in one command. I wrote five speculative unit tests first, two of which
failed on my own harness mistakes — a missing `declareServerEnvironment()`,
then two React copies — and neither told me anything about the product. Reach
for the graph of the actual failing module before authoring a fixture.

## 2026-08-23 — vercel/chatbot: the include set and the compiler disagree about who compiles

Integrated `@react-fgr/next` 0.1.12 + react-fgr 0.2.22 into a clone of
`vercel/chatbot` (Next 16.2.10, Turbopack, React 19.2.7, `reactCompiler: true`,
`cacheComponents: true`) at config level only — no application source touched.
Dev and `next build` are both green; census reports 33 modules compiled,
13 native units, 2 compat, 112 bailout, 3 React-fallback modules.

Learned: **the `include` option is not consulted by cross-module resolution.**
Every place the compiler decides whether a local sibling "compiles" it calls
`isClientSource(file)` — reads the file, looks for the `"use client"`
directive. The loader's `include` predicate never enters that decision. So
excluding a module makes it React at runtime while every compiled importer
still generates accessor-convention calls into it. The refusal message
"...or exclude the hook's module from compilation" therefore names a remedy
that the option cannot deliver: excluding `hooks/use-artifact.ts` left both
refusals firing verbatim.

The practical consequence: exclusion propagates across a hook edge in *both*
directions, so the unit of exclusion is the connected component of the
local-hook-import graph, not a file. For this app the component containing the
React-fallback modules was 21 of 57 `"use client"` modules. Computing it from
the census up front is far cheaper than discovering it one runtime crash at a
time, which is how I found it.

Learned: **`adapted && bailout` returns before the compiled-hook-import
refusal.** `hooks/use-active-chat.tsx` imports `usePathname` (adapted) and
holds a `useSWRConfig` island, so it takes the `adapted-bailout` early return
at `packages/next/src/index.ts` — and never reaches the `hook-island` block
that would have refused its compiled `useDataStream` import. It shipped, and
the browser threw `useDataStream must be used within a DataStreamProvider`
from React's `renderWithHooks`. The refusal exists and is correct; it is just
unreachable behind the earlier return. That ordering is a bug.

Learned: **a native provider and a bailout consumer of one context in one
module is silently wrong.** `components/ai-elements/prompt-input.tsx` compiles
`PromptInputProvider` and `usePromptInputController` native while `PromptInput`
and `useOptionalPromptInputController` bail out. The compiled provider writes
an accessor-shaped context value; the React consumer reads it as a plain
object and gets `undefined.attachments.files`. `code-block.tsx` has the same
shape. The `adapted-bailout` rule already states the principle — "No
half-conventions in one module" — but only enforces it for `next/navigation`
modules. It should be a general rule for any module that both creates a
context and lands mixed-mode.

Learned: `unknown-component` fires on a `const X = memo(...)` used above its
own declaration in the same file (`HitboxLayer`, `DocumentHeader`,
`AttachmentPreviewItem` in document-preview.tsx / multimodal-input.tsx).
The message says "not defined in this module or its imports" — but it is
defined, just later. Hoisting order in the module scan, not a real gap in
what the compiler could support.

Learned: Turbopack's `path` rule condition accepts a JS RegExp with negative
lookahead. That is what made a config-only exclusion set possible at all —
`withReactFgr`'s `include` only builds `{ path: regexp }` for Turbopack, and a
function predicate is silently dropped there (webpack-only).

Decided: kept `reactCompiler: true` untouched. React Compiler runs after the
fgr loader on output that has no JSX and no React hooks left, and it no-ops.
Turning it off would have been a behavior change to the baseline, not a
config-level integration.

Deferred: the payoff here is thin — 13 native units against 112 bailouts —
because the app is shadcn-shaped and nearly every `components/ui/*` component
is `({ className, ...props }) => <Prim {...props} />`. `rest-props` and
`spread-props` are the whole story. Any real-world Tailwind/Radix codebase will
look like this, so the spread-props work is what decides whether react-fgr is
usable on an app someone actually has, not more hook adapters.

Learned (once a gateway key arrived and a live turn ran): **a compiled
component handed to a foreign package's render callback escapes the bridge.**
`components/chat/toast.tsx` does `sonnerToast.custom((id) => <Toast id={id}/>)`.
Inside a compiled module that JSX lowers to a DOM node, sonner passes it to
React as a child, and React throws `Objects are not valid as a React child
(found: [object HTMLDivElement])` — from `Toaster.useEffect`, nowhere near the
compiled module. The whole page died on the first toast.

`foreign-component` covers a component *imported from* a package. This is the
inverse — a compiled component *escaping into* a package — and nothing
diagnoses it. Grepping the same shape found three more sinks in this app:
`createPortal` in `text-editor.tsx`, `renderToString` in `lib/editor/functions.tsx`
and in `diffview.tsx` (that one is not `"use client"`, so it never compiled).
`react-dom`'s own `createPortal`/`renderToString` are the tractable case — the
compiler already knows those specifiers and could refuse or bridge at the call
site. An arbitrary package method taking a render callback is not detectable
by import analysis; it needs the escape to be caught where the JSX is lowered
into a non-JSX call argument.

With those four excluded, a full turn works end to end on `openai/gpt-oss-20b`:
user message, reasoning disclosure, `getWeather` tool call, the Weather card
(`weather.tsx:Weather` and `message-reasoning.tsx:MessageReasoning` are both
native units), streamed text, sidebar persistence, zero console errors. A
second turn returned empty — gateway 429 on the free tier, not the compiler;
the earlier 403 on title generation is the same cause (`titleModel` is pinned
to `moonshotai/kimi-k2.5`).

Deferred: the artifact panel is still unexercised. Its whole closure sits
inside the excluded set, so it runs stock React either way.

## 2026-08-23 — The seven-spec sweep landed: #41–#47 merged, 696 → 872 tests

Learned: parallel worktree agents on one compiler file-set collide in a
predictable way — not in code (all six analyze.ts/lower.ts merges wove
cleanly or unioned additively) but in FIXTURES. Three times an agent used the
then-canonical bailout trigger (rest/spread props, control flow) that a
sibling spec had just compiled away, and the fixture silently stopped testing
what it claimed. The durable trigger is a reactive `while` loop
(unsupported-statement) — rules-of-hooks violations and reactive loops are
the refusals no spec will ever lift. Fixture authors should reach for those.

Learned: the store census pin moved twice in one day for the *good* reason —
FocusPanel graduated bailout → compat (createPortal + guard trees + spread),
15 native/1 bailout → 15 native/1 compat, with all three arms agreeing.

Noted: test/next-store.test.ts flaked twice under full parallel runs (passes
solo and on rerun; suspected port/Chromium contention with the hmr suite).
Third sighting should get a real diagnosis.

Deferred: no release cut for the sweep yet; the branch-per-spec worktrees and
seth/spec-* branches were removed after merging. Bench evidence is now ~40
commits behind across two compiler-heavy days — the spread reconciler and
guard-tree thunks are exactly the kind of change a run would price; dispatch
one before the next release.

## 2026-08-23 — Dynamic tags: value sets branch, the `as` prop dispatches (#44)

Learned: the `as`-prop dispatch needed almost no new runtime. `claims.template`
over a bare freshly-created element adopts the server's node and stages its
children as one unanchored slot — the exact shape a spread element's bare-tag
template already takes — so the element arm is `claimedElement` + `spreadProps`
+ `insert`, and hydration agrees by construction because server and client run
the same dispatch (pinned in test/dynamic-tags.test.ts's roundTrips). Keying
the returned accessor on `computed(() => tag())` gives React's
remount-on-type-change for free: the hosting slot re-runs only on identity
change, so a prop-only change stays inside the arm.

Learned: React's oracle answer for an `as` flip is narrower than "remount the
subtree" — the *element* remounts, but the component holding the state does
not, so Card's `n` survives a div→button change. The first differential
expectation guessed "state resets" and React refuted it
(test/differential/dynamic-tags.test.ts, "the as prop agrees with React").

Learned: foldGuardedLets emits `guarded(init, test, () => value)`, so teaching
`tagTreeOf` that one marker bought the `let Tag = "div"; if (c) Tag = "a"`
idiom without touching the folder.

Decided: a component arriving as bare data islands, per the spec — no brand
exists to tell a compiled function from a React one at runtime, and guessing
the convention is the stop condition. The `dynamic-tag-island` warning names
the assumption (the unit reports compat). Known consequence, documented not
guessed: a *compiled* component passed as `as` data would be called by React's
convention and break — the same convention-leak class as any compiled function
handed out as a value.

Decided: value sets are `const`-only; a capitalized `let`/`var` rendered as a
tag refuses by name (the folder already converts the guarded shape). Props and
children are analyzed once, with component conventions, and the PropIR/View
arrays are shared across arms — re-analysis per arm would double-count
rest-spread uses (breaking the `rest-props` reference check) and duplicate
diagnostics; the cost is element arms taking accessor-valued props where a
plain element would have serialized statics.

Deferred: logical initializers (`const Tag = as ?? "div"`, `|| "div"`) refuse —
`??`/`||` need nullish/truthy-keyed branches `when` does not express, and the
destructure default `{ as: Tag = "div" }` covers the idiom. A fuzzer
tag-dispatch plan segment, following #43's precedent: the differential suite
pins identity changes, traces and hydration directly. Member-expression tags
(namespace imports) stay refused per the spec's out-of-scope list.

## 2026-08-23 — JSX in expression positions: views are the convention, marks are the seam (#42)

Learned: the callee side of a compiled render prop needed *zero* new machinery
— `renderItem(item)` in a view position already lowers to
`readInput(renderItem)(item)` inside a dynamic slot, and the slot materializes
whatever comes back. The whole feature is the caller side (compile the
callback's JSX to a view-returning function) plus one runtime mark
(`renderProp` in dom.ts): a React island `readInput`s the prop, sees the mark,
and hands React `(...args) => toReactNode(() => fn(...args))` — each
invocation a keyed `ReactiveChildren`, so island render props re-materialize
per call (island semantics) while a caller signal read inside the produced
view still updates in place, because the reads are live inside the island's
root. `readInput` calling any function once is why the mark must cross behind
a thunk everywhere except an island's `children`, which never goes through
`readInput` — that one crosses bare so function-as-children works.

Learned: guard-branch and list-row JSX `const`s were a *silent* hole, not a
refusal — `if (w) { const icon = <i/>; return <p>{icon}</p> }` compiled
`native` and emitted raw JSX into the output (probe against v0.2.22;
`new Function` throws on it). BranchBindings never went through
analyzeDeclarator's jsx-expression bail. Now they become branch-scoped view
locals; same treatment in `analyzeViewCallback` bodies.

Decided: a JSX `const` re-analyzes a *clone per use* against its
declaration-time env, so multiple uses are independent materializations —
React re-evaluates per position and never shares DOM. The escape check is
counting: source reads (over the post-fold statement list — the pre-fold body
counted the folded-away `let` assignment and falsely refused guarded-let JSX)
minus view-position resolutions; a shortfall refuses by name. Known
limitation, accepted: a multi-used JSX local nested inside another JSX local
inflates the resolved count and can mask one opaque escape in the same unit;
and a *dead* JSX local referencing another falsely refuses (loud and safe).

Decided: view functions (local JSX-returning helpers) are analyzed at the
*end* of analyzeBody, not at their declaration — a closure body runs at call
time, so `const renderRow = (x) => <li>{x}{suffix}</li>` may read state
declared after it; eager analysis would have treated `suffix` as
non-reactive and emitted a raw source read. `.map(renderRow)` by reference
inlines the cloned fn into analyzeMap (keyed list); a recursive
`.map(self)` is detected via an `analyzing` flag and stays a dynamic call
instead of inlining forever.

Deferred: guard ladders *inside* a render-prop body (`(x) => { if (a) return
<b/>; return <i/>; }`) refuse with the single-trailing-return message —
conditional-expression bodies cover the common case; folding the guard-tree
machinery into `analyzeViewCallback` is mechanical when the field asks.
Deferred: a bailed *hook* whose body kept JSX re-emits it raw (pre-existing —
react-compat transforms only components/classes); `test/render-props.test.ts`
uses compileModule for that fixture. Deferred: fuzzer plan segments for
render props/JSX locals, and the next-store field usage + census pin (the
work item excludes next-store); the differential suite
(`test/differential/render-props.test.ts`) is the React-as-oracle bar here.

## 2026-08-23 — Hook shape limits: spread default, island rest/defaults, named deps, context bindings (#46)

Learned: the spread protocol was complete end to end (hookSignature's
validation, `spreadAccessors` lowering, the manifest `rest` role and its
consumer path through `fields[k] ?? rest`) but had zero test coverage — the
spec expected suite updates for refusal-asserting tests that did not exist.
Graduating exposed a real hazard the flag had hidden: a field claimed through
`rest` binds as an accessor whether or not the result carries it, so a
misspelled or late-added field was a call of `undefined`. Fixed in lowering
(`withRestDefaults` defaults rest-resolved names to `() => undefined` in the
destructuring), which also makes a missing field read `undefined` — React's
answer. The FormTextArea "binding shape" refusal turned out to be *any* object
destructuring of a `useContext` result, not just aliased/nested — the
value-shaped built-in path only took a plain identifier.

Decided: `allowHookObjectSpread` stays accepted as a documented no-op on
`CompileOptions`/`analyzeModule` for one release, then retires; nothing gates
on it anymore, so no flag-off refusal test survives. The spread's
captured-at-setup key set is a documented divergence, not a gate back to
flag-land: the emitted `{ ...spreadAccessors(x), extra }` enumerates keys when
the hook runs, so a key the source gains later stays undefined where React
would surface it — pinned by name in `test/hook-object-spread.test.ts`, and
inherent to returning a plain object rather than something the fuzzer could
have voted on. Island rest materializes over *declared* fields only; an
unknown-shape island's remainder is refused with the fix named rather than
lowered to a runtime key-diff, because the whole result is one accessor and
the manifest is the contract for enumeration. Nested `useContext`/`useState`
destructuring is refused by name rather than lowered lazily: a derived member
read would move React's destructure-time throw on an undefined intermediate to
first read. `let`-declared dep arrays refuse by name even though the elements
are re-evaluated per render in React, because a reassigned identifier's
declaration is not its value.

Deferred: destructuring for the other value-shaped built-ins
(`useDeferredValue`, `useSyncExternalStore`) — same mechanics, gated off
enumeratively until a field sighting argues for them. Array-element defaults
in `useState`'s tuple (`const [v = 0] = useState()`) — no sighting, and the
signal-name-is-the-binding shape makes it a different rewrite. A differential
fixture for island rest/defaults against React as oracle — the island tests
run the genuine React hook inside the island, which exercises the same
semantics, but a `test/differential/` fixture would need foreign-import
support in that harness first.
## 2026-08-23 — Spread and rest props compile via a keyed spread protocol (#41)

Learned: no new signal machinery was needed for the "keys-change dimension".
Key presence only changes at two origins — an arbitrary-expression spread
(whose snapshot thunk already tracks the expression's deps) and a bridge
seam (where React re-renders with a different prop set) — so `mergeProps`
resolution just checks presence *through* those reactive reads (`Object.hasOwn`
on a proxy triggers its trap; a nested merge subscribes recursively), and the
bridge grew a lazily-created keys tick bumped from its commit effect. The
ABI never moved: the remainder record is a passthrough proxy whose values are
ordinary inputs, so `readInput` was already the whole seam.

Learned: a spread element still templates. The bare tag joins the hoisted
template (hydration's `lift` compares structure, not attributes) and one
`spreadProps` op reconciles the merged set on the claimed node — which is what
makes spread SSR/hydration work at all, since the h()-builder path has no
claim hook (probed: an svg root next to a `<p>` mismatches today, pre-existing
and unchanged). Statics must ride in the segments, not the template text:
a key removed from a later spread has to fall back to the earlier static.

Learned: `applyRef` inside the reconcile effect detaches the ref on every
spread change — its `onCleanup` binds to the running computation. Refs resolve
once, untracked, outside the effect; a ref *changing* through a spread is a
documented non-feature.

Decided: the only rest-binding consumption is a JSX spread, enforced by
comparing reference count against spread-use count and refusing with the
narrowed `rest-props` message. The record is a proxy handing out accessors;
letting `Object.keys(rest)` or a logged `rest` reach user code would leak
representations — the exact bug class `guardValue` exists to stop.

Decided: `spread-child` stays refused (sharper message): React renders an
array child identically, so `{...expr}` buys nothing and `{expr}` is the
rewrite.

Deferred: `key` inside a spread does not key a compiled list row
(`extractKey` reads only the literal attribute; islands still get it via
`createElement`). A jsx-marked prop whose key first resolves absent and later
becomes JSX-valued loses its marker. Both edge-of-the-edge, both documented
in STATUS. The old spread-bail test fixtures (react-island, context-seam,
island-server/bridge, census, convention-consistency, cross-module) were
rebuilt on the control-flow bail (`if (x) { void 0; }`), the remaining honest
trigger — same rotation #39 forced when it claimed the no-JSX gates.
## 2026-08-23 — Unit bodies are guard trees; the dropped-guard hook bug (#43)

Learned: a hook with an early return has been compiling *wrong*, not refusing.
`analyzeBody` collected `if (x) return v` into `tail`, `buildView` consumed it
for components, and `emitHook` read only `returns` — so a guard in a hook body
vanished and the final branch always won (probe: `useWarmth` under v0.2.22
emitted the warm/hot conditional with no trace of `count < 10`). No test
caught it because no suite hook carried a guard. The fix folds a hook's guard
tree into one nested conditional (`mergedGuardReturn` in analyze.ts) whose
laziness is exactly React's: a later arm, and its branch-local consts (an IIFE
arm), evaluate only when every earlier guard failed.

Learned: `match` selects by `String(key())` where `switch` compares strictly,
so lowering a switch naively would let a number match a string case spelled the
same. Case keys are typed (`s:`/`v:`) and the emitted discriminant accessor
tags by `typeof`; `case 1` and `case "1"` stay distinct (pinned in
test/control-flow.test.ts, "strict comparison").

Decided: statements between guards stay hoisted unit bindings (lazy thunks when
reactive), as the single-guard path always did, rather than moving into
alternate thunks. Sound for the reactive case — a derived only evaluates when
the surviving branch reads it — and the eager non-reactive const's throw-timing
divergence is pre-existing. What that region now *refuses* is what laziness
cannot save: assignments (control-flow, post-branch reassignment message) and
hook calls (the new dedicated `conditional-hook` code, which also covers hooks
inside branch bodies — React's own rules-of-hooks line).

Decided: a hook guard ladder whose branches return objects merges to shape
"value" (whole-result accessor) rather than a field-merged object signature —
honest, and a destructuring caller gets the existing `hook-pattern` refusal.
Merging equal-keyed branch objects field-by-field is a natural extension when
the field demands it.

Deferred: numeric `for (let i = 0; …)` accumulation — only
`const a = []; for (const x of list) a.push(<jsx key=…/>)` rendered once folds
(to `.map()`, reusing analyzeMap's row bindings and refusals verbatim); a
`switch` in a hook body with a non-plain-read discriminant (it would re-run
effects per case test) refuses by name; fuzzer plan segments for guard ladders
and loop accumulation — the fuzz and differential suites stayed green over the
new shapes' building blocks, and test/control-flow.test.ts pins
mount/toggle/effect-order/hydration directly.
## 2026-08-23 — #45 was mostly done; what remained was deps reporting and ref-param defaults

Learned: the spec's premise — "`useImperativeHandle` refuses with
`imperative-handle`" — was stale against this HEAD. The hook already lowers to
a tracked layout effect calling the runtime helper (analyze.ts's
`analyzeImperativeHandle`, `semantics.ts`'s `useImperativeHandle`), and the
existing effect machinery already delivers React's attach/detach ordering —
cleanup (null/returned-cleanup) before the next attach, null on dispose — so
the new trace tests in `test/imperative-handle.test.ts` pin behavior that was
correct, not behavior that was added. The `imperative-handle` bail only ever
fired for a missing ref/factory, and still does. What was actually missing:
a declared deps array that omits a factory read said nothing (now the same
`deps-inferred` note as every other effect), a non-array deps argument was
silently ignored (now the same `effect-deps` refusal), and
`forwardRef((props, ref = null) => …)` islanded on the AssignmentPattern.

Decided: a defaulted ref unwraps only for a `null`/`undefined` default. React
calls the render function with `null`, never `undefined`, so a nullish default
is unobservable there — any other default would take effect only in the
unwrapped form, and that shape keeps the island with the divergence named in
the message. A `= null` default is preserved through the rewrite (`?? null`
for a props object, a destructuring default for a pattern) so an absent ref
reads null, as React's render call would pass. The spec's "computed ref
targets refused by name" is deliberately not implemented: the runtime helper
takes the ref as a value (function or box), so `refs[i]` works — refusing a
working shape to match spec prose would be refusal theater.

Deferred: the plain-identifier unwrap still yields `undefined` where React
passes `null` for an absent ref (pre-existing, unobserved by any fixture);
normalizing it belongs with a differential fixture that reads `ref === null`
explicitly.

## 2026-08-23 — createPortal is a Portal view, and portals never claim (#47)

Learned: the call form needed almost no lowering — `analyzePortalCall` builds
the same ComponentView the JSX `<Portal>` takes (children as the view thunk,
container as a `target` prop, accessor when reactive) and the existing
runtime-component emission does the rest, react-dom import pruning included.
The real work was in the runtime: Portal's `insert` ran under hydration claims,
and portal content is never in the root's markup — the server writes it into a
foreign target — so claiming for it consumed the host tree's nodes. `Claims`
grew a `fresh()` escape (hydrate.ts suspends `hydrating` for the run) and
Portal wraps its insert in it. Also superseded: Portal read a function target
once via `untrack`; it now tracks it in an owned effect, tearing children down
and rebuilding in the new container — React keys a portal by container, so a
container change is a remount there too.

Decided: the synthetic-bubbling difference is a warning (`portal-events`, so
every lowered call reports `compat`), not an emulation — per the spec. React's
optional third argument (a reconciliation key) is accepted and unused; nothing
here reconciles portals by key. A createPortal call outside view position
refuses by name (`portal-position`) rather than silently handing a React
element to `insert` now that `react-import-unknown` no longer covers it.
`REACT_NAMESPACED` excludes `dom: true` entries so a bailed unit keeps its
react-dom binding instead of gaining a nonexistent `React.createPortal`.

Deferred: other react-dom exports (`preload` still warns — pinned); a
differential portal fixture against React as oracle. The event-bubbling
difference means a shared fixture with ancestor handlers would assert
divergence, and the divergence is documented instead; behavior parity for
content/updates/cleanup is pinned in `test/create-portal.test.ts`.

## 2026-08-23 — Consumption claims a component: rendered as a tag means component (#40, v0.2.22)

Learned: #39's stated edge ("a hook-free passthrough stays unclaimed —
nothing distinguishes it from a utility") was wrong the moment the module
itself renders it: `<Gate>` is consumption evidence, the same
positive-evidence discipline surveyUses already applies to hooks. And the
cost was worse than an island — an in-module tag of an unclaimed local
hard-bailed the consumer with unknown-component. The survey now collects
capitalized JSX tag roots up front and claims tagged-and-never-called
functions as component candidates; tagged-and-called is contradictory
consumption and keeps the loud refusal (lowering would break the plain
call). Consumption evidence reaches the manifest, so importers of a gate
its own module renders call it direct too.

Deferred: a gate consumed only by importers still islands via #37's bailout
entry — claiming from importer-side evidence would make a module's compiled
shape depend on who asked first, and the sibling registry is
order-independent by design.

## 2026-08-23 — Capitalized hook-callers are components, JSX or not (#39, v0.2.21)

Learned: the survey's JSX-presence test was a proxy for componentness, and the
field falsified it — changing `return children` to `return <>{children}</>`
in LTP's CanReport flipped the whole module from React-mode (hook demoted,
importer islands) to fully native. One character of JSX must not choose the
execution model. React's own classification closes it: a capitalized function
that calls a hook is a component (a hook call anywhere else is invalid React),
so `consider` now claims `/^[A-Z]/ && callsAHook` without JSX and the analyzer
decides the mode. The `return children` body already lowers (single early
return + dynamic view).

Decided: a capitalized JSX-less function calling no hook stays unclaimed —
nothing distinguishes it from a plain utility, and #37's bailout manifest
entry islands it correctly at call sites. The convention-consistency fixtures
were rebuilt on spread/rest-prop bailouts, since their old no-JSX trigger now
compiles; the demotion rule's remaining honest trigger is a claimed unit that
bails.

## 2026-08-22 — Wrapped and aliased exports resolve; memo(X) bridges at the seam (#38, v0.2.20)

Learned: the manifest gap had a worse sibling on the seam side — `export
default memo(X)` and `export const Y = lazy(...)` in a "use client" module
shipped the raw compiled-convention function across the boundary, because
`bridgeClientExports` bridged only lowered component names and the runtime's
`memo` is the identity. Lowering now closes a `linked` set over lazy
components and identity aliases (`memo(X)`, `const Y = X`) and bridges those
too; `exportModesOf` resolves the same shapes to the underlying unit's mode
(lazy → native). `nameAnonymousDefaults` now hoists any default-exported call
so `memo(X)` gets a binding the bridge and manifest can name.

Decided: aliases of imports and unknown wrappers (`styled(...)`, HOCs) stay
unresolved — null keeps the loud cross-module-component refusal, where a
guessed `bailout` would silently island a compiled function.

## 2026-08-22 — JSX-less component exports stay in the manifest (#37, v0.2.19)

Learned: surveyModule claims a capitalized function only when it contains JSX,
so a `return children` gate (LTP's CanReport — a localStorage guard calling
its own hook) landed in no IR bucket at all and vanished from
componentModesOf. Its importer resolved null → cross-module-component →
bailout → the adapted-bailout rule pushed the whole next/navigation module
back to React. One five-line guard cost the page's biggest interactive
module. Fixed in exportModesOf: unclaimed capitalized plain functions report
as bailout, like class components. Field-verified on LTP: LetterMoreButton
left the diagnostics block, census went 16→18 native, 3→2 modules on React.

Deferred: a wrapped export whose argument is an identifier
(`export default memo(CanReport)`) still resolves null — no field sighting
yet, noted in #37's closing comment.

## 2026-08-22 — clientBoundary siblings bind direct via raw exports (#36)

Learned: the direct-call path immediately hit a pre-existing hydration bug that
islands had been masking. A fragment child that is an eager claimer (a template
or a compiled component call) evaluates at array construction, but a `when`/
`and` slot before it claims its marker only at materialize — so the eager child
claimed the server's markup out of document order ("expected <button>, found
comment", reproducible fully in-module with `{open && <div/>}<Child/>` and no
cross-module machinery at all). Islands never tripped it because `islandMount`
positions inside `materialize`, in order. The same failure exists one level
down, inside a component's children array — probed and confirmed, same error.
Fix mirrors the provider case (`deferEagerAfterSlot` in lower.ts): children
after the first lazy slot become slots themselves, applied to fragments and to
non-island component children. Both pinned in
`test/hydrate-claim-order.test.ts`.

Decided: the raw export name is derived (`rawExportNameOf`, `__fgr$raw$<name>`)
rather than carried in the manifest, so exporter and importer agree without
plumbing; the manifest's new `boundary` map carries only the true mode. The
importer rewrite adds a second import instead of retargeting the original
binding, so a non-JSX use of the bridged export keeps its meaning.

Deferred: re-exports (`export { X } from "./x"` inside a boundary) get no raw
export and no boundary entry — those importers still island, silently, as
before. Island children keep their eager construction (React orders its own
hydration), and runtime-component children take the new deferral untested by a
dedicated repro.

## 2026-08-22 — Type-only imports no longer trip react-import-unknown (v0.2.17)

`ChangeEvent`, `ReactNode`, `TextareaHTMLAttributes` and the rest are erased
by the TypeScript transform and never reach the bundle, yet each earned a
"the whole saving is lost" warning — 13 of the 14 react-import lines in
Seth's app were this. `reportUnhandledReactImports` now skips `import type`
/ `{ type X }` syntactically and, for unmarked specifiers, proves value-space
usage with a positional walk (subtrees under typeAnnotation/typeParameters/
returnType keys and TS type declarations are type space; shadowed or
ambiguous uses count as value uses, so the conservative direction keeps the
diagnostic). His block now carries exactly one react-import-unknown:
`createPortal`, a genuine value use. Pinned in test/react-imports.test.ts
(type-only silent, unmarked-type-position silent, type-plus-value still
reported).

## 2026-08-22 — Bench evidence for v0.2.16: gate PASS, A/A artifact-flagged

Dispatched to the M4 Pro worker (fresh clone, SHA-verified). Suite
`2026-08-22T21-43-39-812Z`: correctness gate PASS, 5 significant wins vs
React, 0 losses — same profile as v0.2.8, so the three releases since
(slot stash, useCompiledHook, sidechannel) cost nothing measurable.

- Learned: the A/A control can fail on a 2% drift when an op's variance
  is tiny — `partial-update-10k` (105 vs 108ms) hit p 5e-4 while all nine
  other ops were clean (p >= 0.48). Recorded as FAIL, not rerun (a control
  retried until it passes is no control); the flagged op's 12% suite win
  is 6x the artifact floor. If strictness demands, discount that one op.
- Learned: the worker's claude login had expired, so the baton receiver
  path was down; the run was driven directly over ssh in the same tmux
  session with 2-minute heartbeats relayed manually. Login restored after
  (email sign-in — Google SSO on that browser maps to the Expo account).
- Deferred: a follow-up A/A on a quiet box would settle whether the
  partial-update-10k floor is thermal or structural; not urgent while
  every win exceeds it by an order of magnitude.

## 2026-08-22 — The diagnostics block is a section, not prefixed lines (v0.2.16)

Seth asked for a section instead of the per-line "react-fgr " prefix. The
block now opens with the summary line, then one subsection per file: the
path once (relative to the project root), each diagnostic under it reduced
to severity, code, location and message — the path and prefix are stripped
from the line since the header already says both. A module-level advisory's
own "react-fgr:" prefix folds in the same way. Renderer-only change plus a
`root` argument threaded from the watcher (`process.cwd()`) and the Vite
plugin; the events on the wire are unchanged.

## 2026-08-22 — The ninth field crash: a React unit read a compiled hook's accessors as values (v0.2.15)

With /about fixed, his production build advanced to /letter/create and died on
"document is not defined" inside FocusModeOverlay — a component that guards
with `if (!isActive) return null`. The guard passed on the server because
`isActive` was a truthy *accessor*: FocusableTextArea bails to React (rest
props, spread props) but still calls `useFocusMode` from a sibling module the
compiler lowered, and a bailed unit's emitted code kept the raw call into the
compiled convention. Same-module cases are demoted by
convention-follows-caller; cross-module ones weren't handled at all.

The fix is a real seam, both sides:

- Runtime: `useCompiledHook(hook, args, shape)` in `react.ts` runs the
  compiled hook's graph in its own root under React's lifecycle — arguments
  arrive through per-argument sources refreshed post-commit, one effect over
  the manifest's accessor fields re-renders the React caller, unwrap returns
  plain values by role, and disposal defers one microtask to survive Strict
  Mode's remount replay. On the server it is one pass: run, unwrap, dispose.
- Compiler: the bailout pass (`react-compat.ts`) rewrites a bailed unit's
  call to a sibling-compiled hook through the adapter, carrying the manifest
  shape literal; `lowerModule` now receives `resolveLocalHook` for that.

Pinned in `test/compiled-hook-adapter{,-server}.test.ts` (client reactivity,
argument changes, Strict Mode, the exact false-guard SSR shape, and the
rewrite) and end to end by the store's /focus page in all three arms. With
this, letterstopushkin.com's production build passes for the first time:
11/11 pages prerendered, census 16 native, 3 compat, 6 bailout, 6 islands.

## 2026-08-22 — The eighth field crash: island mount mid-materialize drained an unparented slot (v0.2.14)

Installing v0.2.13 into letterstopushkin.com surfaced a prerender failure on
/about only: "react-fgr: a reactive slot was materialized outside any parent"
(pre-existing — v0.2.12 fails the same way; his dev sessions had never visited
/about). Bisected in the store with graded variant pages: the trigger is a
fragment whose first child is a false conditional slot and whose second is a
cross-module sibling import (his `Expandable` + `ReadMore`).

- Learned: a clientBoundary sibling import islands *silently* —
  `componentModesOf` forces every clientBoundary export to "bailout" in the
  sibling manifest (the module's export is the bridged seam), so the importer
  islands a component that compiled native, with no diagnostic. Filed #36 for
  the diagnostic and a raw-export path.
- The crash itself: `materialize` pushes the conditional slot's marker into
  `pendingSlots` before the caller has inserted it anywhere; mounting the
  island sibling next re-enters the renderer (a server island holding a
  *bridge* renders through `createRoot`), and that nested render's `drain()`
  consumed the unparented marker. Fix: `materialize` stashes `pendingSlots`
  around `islandMount` and restores it after, so a nested drain sees only its
  own slots. Pinned in `test/differential/island-slot-sibling.test.ts`
  (fails pre-fix with the exact error) and end to end by the store's new
  /expand page in all three arms.
- Legacy `renderToString` cannot host this shape at all (known non-reentrancy
  limit, JOURNAL 2026-08-21); the regression test uses the edge Fizz renderer,
  which is what Next runs.
- Sidechannel follow-ups from watching the real app's block: the census
  sidecar is now deleted by the claim owner at session start (a stale sidecar
  folded removed files into the summary — caught by the store census
  asserting 18 where 14 was right), and `renderDiagnosticsBlock` dedupes
  identical lines across processes and no longer double-prefixes module-level
  advisories that already carry "react-fgr:".

## 2026-08-22 — The diagnostics sidechannel: one grouped block per burst (#30, tickets #31–#35)

Advisory diagnostics no longer interleave with bundler output. Loaders append
JSONL events to a per-project, per-phase file under tmpdir
(`react-fgr-diagnostics-<cwd-hash>-{dev,build}`); a watcher in Next's main
process (`packages/next/src/diagnostics.ts`) polls it and renders one grouped
block — summary line first, then per-file advisories — after each dev compile
burst (400ms quiet heuristic) and exactly once at build end. Vite needs no
sidechannel (the plugin already runs in-process): build+summary mode buffers
events and prints the block from `buildEnd`. Fatal diagnostics stay inline in
both. `diagnostics: "inline"` restores the old behavior.

- Learned: `next build` exits via `process.exit()`, so `beforeExit` never
  fires — the final flush hooks both `beforeExit` and `exit`, and must print
  with `writeSync(1, …)` because async console writes are dropped at exit.
- Learned: several processes evaluate `next.config` (main, build workers), so
  the printer is elected first-come through an `O_EXCL` claim file
  (`<eventsFile>.owner`); a claim held by a dead pid is stolen, and only the
  owner truncates the events file on start.
- Learned: a per-process summary event would carry one worker's partial
  census — the block's summary line comes from the merged census sidecar
  (`<eventsFile>.census.json`) that `flushCensus` writes atomically, and the
  build-end census gate moved to the watcher's flush.
- Trap for later: the webpack double-print took three probes to find because
  a source patch had silently no-oped — the loader's summary print became
  `process.stderr.write` in v0.2.9 and my guard targeted the old
  `console.warn` text without asserting the match. Patch scripts assert or
  they lie.
- Deferred: the burst boundary is a stated heuristic (a very slow compile can
  split one interaction across two blocks); nothing pins block timing in dev
  beyond the watcher unit tests.

## 2026-08-22 — A setState-in-render warning from the field: the hold now hands over, and island bumps defer (v0.2.12)

Seth's browser surfaced React's "Cannot update a component (`PortalIsland`)
while rendering a different component (`ContextTap`)" — new since the Link
adapter put `startTransition` navigations into his app. Two windows, both
closed:

- **The commit hold released before retaking.** `useCommitHold` called the
  previous render's release at the next render's start; a pass that renders
  twice without a commit (Strict Mode, suspense replay, transition rebase)
  staged the ContextTap publish under the first pass's hold and flushed it
  mid-render at the second pass's entry. The hold now hands over — new hold
  acquired first, count never touches zero across the seam.
- **The island bump is render-safe.** The hold's task-boundary backstop
  timer can legitimately release between the slices of a transition render
  (the admitted tearing-window tradeoff), and the resulting flush ran
  `PortalIsland`'s re-render bump synchronously inside React's render. The
  bump now defers by one microtask when `reactIsRendering()` — the island's
  re-render was already asynchronous, so nothing observable changes.

Honest status: the exact field trigger did not reproduce headlessly (gallery
tour, lightbox, mobile menu, adapter navigations all clean), and the new
Strict Mode regression test pins good behavior without discriminating the
old code. Both fixes are independently defensible; if the warning recurs in
the field, the component stack is the evidence to bring back.

## 2026-08-22 — next/image compiles the same way (v0.2.11)

`@react-fgr/next/image`, the second adapter cut from the Link pattern in the
same sitting: Image's logic was already a pure importable function
(`getImgProps` + the default loader), so the shell computes attributes
reactively into a template `<img>`, replicates `handleLoading`
(decode → blur completion → synthetic-shaped `onLoad` → `onLoadingComplete`)
and calls `ReactDOM.preload` synchronously so the server render emits the
priority preload into the request stream. Config resolves exactly as
upstream: `__NEXT_IMAGE_OPTS` define, then the bundler's
`ImageConfigContext` instance (vendored on the webpack server — the context
identity rule again), then defaults. Gated on default-only imports
(`getImageProps` users keep the real package). The store now renders an
`Image` through the adapter and the real component with identical output
across all three arms, and the census holds at 12 native, 0 compat, zero
islands with the new usage included.

## 2026-08-22 — next/link compiles: the island was a shell around importable policy (v0.2.10)

`@react-fgr/next/link`: a compiled-convention `Link`. Same shape as the
navigation adapter's discovery — the component is thin; the real machinery
(prefetch scheduling via `mountLinkInstance`/`onNavigationIntent`, navigation
via `dispatchNavigateAction`, base-path and URL formatting) is importable
from Next's internals and executes unchanged. The shell mirrors the
compiler's own emission idioms (`template`/`bindProp`/`delegate`/`insert`),
so the anchor server-renders and hydrates exactly like compiled markup.
The loader compiles `Link` native via a component manifest
(`components: { default: "native" }`) and rewrites the import in compiled
output only, gated on the module's `next/link` bindings being default-only.

- Measured: the store went 11 native + 1 compat → **12 native, 0 compat,
  zero islands** — the census assertion caught the improvement as a diff,
  which is the census working in the direction nobody writes tests for.
  The e2e's catalog click is a real `Link` navigation, identical across
  Turbopack, webpack, and mainline React.
- Decided: `legacyBehavior` throws (deprecated; child-cloning has no
  compiled equivalent); `useLinkStatus` importers keep the real package
  whole; optimistic link status is not provided (niche, needs the
  LinkStatusContext plumbing — deferred).
- Learned, twice over: `packages/next/src/next-internals.d.ts` already
  existed and a blind Write clobbered it (restored from HEAD and merged) —
  read before writing, even for "new" files; and a Python triple-quoted
  patcher turns `\2` into an octal escape, silently corrupting a regex
  backreference into a control character — the loader tests caught it.

## 2026-08-22 — The compilation census, and the console made quiet (#29, v0.2.9)

`createCensus` in the compiler public surface; both integrations feed it and
emit a one-line summary (`react-fgr: 11 native, 1 compat · 1 island`), an
optional JSON artifact, and a baseline regression gate (`censusBaseline`)
that fails the build when a native unit regresses or a compiled module falls
back to React. React-fallback modules are recorded with their causing
diagnostic — they must not read as "no deopts". The store e2e pins its
breakdown, so a PR that deopts a store component fails visibly.

The console cleanup rode the same fold, as the goal asked:

- Diagnostics print once per file *content* — Next compiles each client
  module once per layer and used to reprint identical warnings per layer;
  the store's webpack build went from two copies of each line to one.
- The Next loader prints its own compact `react-fgr <diagnostic>` lines
  instead of `emitWarning`, which Next rendered as per-layer multi-line
  "Error:" blocks.
- Learned, three Turbopack facts the hard way: loaders can run in more than
  one process, so the artifact is a read-merge-rename (atomic) union of every
  process's view with a key-order-stable fingerprint deciding who prints;
  a loader worker's console is only forwarded *during a loader call*, so
  debounced/beforeExit output — even raw `process.stderr.write` — is
  dropped (the summary prints under webpack and Vite; under Turbopack the
  artifact and gate exit code are the record, documented in README);
  and a cached build runs zero loader calls, so it stays silent by design.
- Islands in the census are *foreign* islands (from the diagnostic); a
  compiled sibling rendered through the boundary is by-construction and not
  counted as a deopt.

## 2026-08-22 — Bench re-run at v0.2.8 (dispatched): wins hold, creation drifted to parity, attribution open

`bench/results/2026-08-22T14-56-50-415Z` (+ paired `…T15-24-12-111Z-aa`), run
on the claremont M4 Pro via dispatch, collected with signature and
content-hash verified. Correctness gate PASS; A/A PASS.

- Learned: **five significant wins, zero significant losses** at v0.2.8 —
  swap-rows 0.37×, select-row-10k 0.22×, remove-row 0.71× (newly
  significant), append-1k 0.79×, partial-update-10k 0.87×. `create-1k`
  (0.87→1.03) and `replace-1k` (0.83→0.94) lost significance vs the 08-17
  baseline. Both are creation-heavy, which fits the pre-identified suspect —
  the always-on seam guards in `setProp`/`textOf` run per prop and text
  write — but the run carried ~3.5 ambient load (absolutes inflated 10–25%
  across all four arms) and create's CI straddles zero, so guards-vs-noise
  is **unattributed**. The decisive experiment is a two-revision A/B
  (`bench/driver/ab.mjs`): v0.2.8 vs v0.2.8 with guards compiled out. If
  guards are the cost, the planned fix is dev-only guards; the fuzzer now
  covers the class they defend.
- Learned, operationally: codex's Seatbelt sandbox denies Chrome's Mach
  bootstrap — a dispatched agent cannot run this benchmark itself on macOS.
  The working shape (same as 08-17): the bench runs in a plain unsandboxed
  tmux session; the agent keeps heartbeat/packaging/signing duty. Also: the
  bench driver needs a real git repo (`git init` an archived context) and
  node 24; and one transient "navigating frame was detached" renderer crash
  killed a 20-minute run at sample 146/~250 — the driver has no per-sample
  retry, which is now on the robustness list.
- Deferred: a cloud bench series (dedicated-tenancy instances only, own
  baseline series, A/A-gated — discussed and agreed in principle).

**Superseded the same day — the guards A/B ran and closed the question**
(`bench/results/2026-08-22T18-02-23-759Z-ab`, dispatched, signed result
verified). Two production builds as arms of one run, differing by exactly the
two `guardValue` call sites (base bundle `bd0eecd0`, head `80a119fe`).
**PASS — no operation significantly slower**; on the creation-heavy ops the
guards-on arm was numerically *faster* (create-1k 0.925, replace-1k 0.989,
append-1k 0.953), which is noise saying the guards cost nothing measurable.

- Decided: **the seam guards stay universal** — no dev-only split, no
  `NODE_ENV` convention introduced. The morning's create/replace drift is
  attributed to run conditions, not the guards; field diagnosability keeps
  its named seam errors in production for free.
- Learned, harness: `BENCH_OUTDIR` resolves relative to the bench app's vite
  root, not the repo — pass it absolute (ab.mjs's header commands only work
  from a cwd trick). And a retry script that `git add -A && commit`s on a
  dirty tree can enshrine the mutated state as "pristine" — restore the
  authoritative file before committing a baseline.

## 2026-08-22 — Fuzzer robustness pass: shrinking, hydration leg, driven props — and the seventh family (v0.2.8)

Resolved the audit's weaknesses in one pass, and the strengthened fuzzer paid
for itself the same hour.

- **Plan/realize split** (`generator.ts`): every feature decision lives in a
  `FuzzPlan`; `realize` turns it into source. That split is what enables
  **shrinking** — on failure the runner knocks features out of the plan and
  re-runs the oracle until no simpler plan fails, then drops clicks; every
  candidate is re-verified, so the printed repro is a real minimal failure.
- **Grammar growth**: Root drives App's props from its own state (60% of
  cases; 43% toggle them — under the bridge arm that is React writing a
  compiled subtree's props per render), presence toggles (34%), context
  provider + consumer with updating values (18%), effects with cleanup
  ordering recorded (46%), hook-calling-hook (22%), three-level nesting
  (21%), keyed reorders (31%).
- **Oracle growth**: recorded effect/cleanup traces compared strictly per
  step and across unmount (every `up` must have its `down`, in React's
  order); the bridge arm now compares machinery-normalized DOM, not text; a
  full **hydration leg** for island-free cases — server HTML, adopt, then
  the same click script against the React arm's states.
- **The seventh family, found immediately** by context grammar × hydration
  leg: a provider's children mount as one slot, and an eager element built
  during array construction *claimed the server's markup ahead of the lazy
  slot written before it* ("expected `<button>`, found text"). The shrinker
  handed over a zero-click, one-provider repro. Fix in lowering: provider
  children become per-item slots, so evaluation — and therefore claiming —
  follows document order on both server and client. Pinned in
  `test/differential/hydrate.test.ts`. Pre-existing: any provider inside
  server-rendered compiled markup mis-hydrated, in every prior release.
- **Nightly campaign**: `.github/workflows/fuzz.yml` sweeps 5000 cases
  nightly (`npm run fuzz:sweep` locally); the suite keeps 80 as a smoke
  test. 1000-case sweep clean post-fix; full suite green.
- Deferred, stated: coverage-guided generation (needs emission-path
  instrumentation), controlled inputs (engines have no typing surface),
  Suspense/transitions in the grammar, and the island-bearing server leg
  (still gated on the legacy renderToString nesting limitation).

## 2026-08-21 — The fuzzer exists, and it found the sixth family in its first 80 cases (v0.2.7)

`test/fuzz/`: a seeded generator (`generator.ts`) of idiomatic fixtures drawn
from the seam families behind every wild crash — props forwarding, hook
hand-off styles crossed with return shapes, value methods in render positions,
islands between native siblings, children, block-bodied map callbacks — run
through the existing differential harness (React arm, FGR arm, a bridge arm
for a fraction, and a server-parity leg for island-free cases). 80 cases in
the suite (~3s), `FGR_FUZZ_CASES=n` for sweeps, `FGR_FUZZ_SEED=n` replays one
case; a failure prints the seed and the generated source.

- **Found on day one, in real-bug territory:** `options.start ?? fallback`
  inside a whole-object-parameter hook, under a bridge — `options().start`
  is a compact source even when the value is undefined, so `??` kept the
  truthy record ("xs is not iterable", seed 71). The fix is an emission rule
  (`isHookParam` in src/compiler/ast.ts): member *value reads* off a hook's
  positional parameters normalize through `readInput` — identity for plain
  values, so the one emission serves both shapes the analyzer cannot tell
  apart; callee positions keep their method receiver and stay untouched.
  Pinned deterministically in seam-representation.test.ts.
- Triage discipline that got the pass rate from 33/80 to 500/500 then
  2000/2000: generator type errors (a list hook fed a string literal, a
  value-parameter hook fed the whole props object) fail in the *React* arm
  and are generator bugs; duplicate keys are a policy divergence (React
  warns, we throw), so generated list items are unique; `fgr-island` hosts
  are `display: contents` machinery and are normalized out of the HTML
  oracle.
- Deferred: computed member reads (`options[k]`) do not normalize — the DOM
  seam guards catch an escape loudly; a hydration leg for the fuzzer; and
  hoisting the legacy-renderToString nesting limitation, which forces the
  server-parity leg to skip island-bearing cases.

## 2026-08-21 — tsconfig paths aliases in the Next loader (v0.2.6)

The biggest classification gap from the real app: `@/components/X` read as a
bare package, so aliased application code islanded as foreign with a warning,
and an aliased local hook would have hook-islanded its whole module back to
React. Three-layer fix: `createSiblingResolver` takes an optional
`resolveBare` (absent, bare specifiers now resolve to *nothing*, which also
closes a latent accidental-local-hit: analyze consulting resolvers for bare
names would otherwise have resolved `react` against a local `./react/`
folder); the two analyze gates consult the resolvers for bare specifiers and
fall through to the foreign path on null; the loader ships a JSONC-tolerant
tsconfig `paths` resolver (extends chains, `baseUrl` semantics, longest-prefix
matching) whose file reads flow through `consulted`, so the tsconfig chain is
a bundler dependency of every compiled dependent.

- Learned: an aliased (or relative) *component* import between two
  clientBoundary modules islands **by construction** — the sibling's export
  is already a bridge, so the manifest correctly reports `bailout` and the
  parent renders the bridge through the boundary. My first test expected a
  direct compiled call and was wrong; the hook path is where aliases change
  execution, and `examples/next-store` now covers both edges (aliased
  `useCart`, aliased `Quantity`) through all three arms.
- Decided: refuse `paths` targets inside `node_modules` (a remapped package
  must not become "application code") and skip bare-`baseUrl` resolution
  without a pattern — tsc and bundlers disagree there, and the doctrine says
  stop on ambiguity rather than guess.
- Measured on the app copy: every remaining `foreign-component` warning names
  a genuine package (next/link, next/image, lucide-react); zero `@/` misreads;
  one module total still falls back to React, for its own bailout unit. His
  app has no aliased local hooks yet, so the hook win is armed rather than
  visible there.

## 2026-08-21 — Round five: an island inside a bridge never claimed its server host (v0.2.5)

Seth hit "react-fgr: hydration mismatch — expected `<div>`, found
`<fgr-island>`" on the same app minutes after installing v0.2.4. The
portal-island path (`registerIslandMount`, REACT_HOST present — every island
inside a bridge) built a fresh `<fgr-island>` placeholder instead of claiming
the server's, leaving the server node unconsumed; the next compiled
*component's own template* claim then landed on it. Fix mirrors the children
fix exactly: claim the host, record its server children, remove them in the
portal's first commit (`AdoptedSlot`).

- Learned: the shape only breaks when the island's native sibling is a
  separate compiled component with its own template — a sibling element in the
  *same* template rides the slot's range replacement and stays aligned. My
  first reproduction attempt used the same-template shape and passed on the
  unfixed runtime; `test/differential/island-bridge.test.ts` pins the
  component-sibling shape, proven failing on HEAD with his exact message.
- Learned, found while reproducing: nesting react-dom/server's *legacy*
  `renderToString` inside itself corrupts its module state
  (`currentlyRenderingComponent`) the moment the inner render holds a
  component — the outer component's next hook throws "Invalid hook call".
  Bridged-children/island server rendering nests exactly that way, so a
  legacy-renderToString *outer* pass (not Next — Fizz is a different module)
  is limited to component-free nested markup. Pre-existing, not v0.2.4's
  doing; the island-bridge test assembles Fizz-shaped HTML by hand to stay
  out of it. Deferred: restructure ReactiveChildren so no hook runs after a
  nested render, which would lift the limitation.
- Unresolved, stated honestly: the /tmp/ltp bench does not reproduce his
  crash even on the unfixed dist with window-level error hooks — the claim
  path there never trips on the same page. Most plausible remaining delta is
  his `.next/dev` incremental state (the v0.2.4 install landed while his dev
  server was watching) or a react patch-version skew in his bun-resolved
  tree. The unit reproduction makes the code-level cause certain regardless;
  told him to clear `.next` on restart.

## 2026-08-21 — Round four landed: seams made total, bridged children server-render (v0.2.4)

All four fixes from the round-four diagnosis below, landed together.

- **`readInput` normalizes both layers** (src/runtime/signal.ts): unwrap the
  function once, then the compact node. Sound because `SourceRecord` is
  internal by construction, and no user function is ever called twice. This
  closes the class — any emission routing through `readInput` is now safe —
  not the letters instance. `toReactElement`'s island props route through it
  too.
- **DOM seams fail loudly by name** (`guardValue` in src/runtime/dom.ts, at
  `setProp` and `textOf`): a compact source reaching a prop or text position
  throws "internal signal source reached …" at the seam, instead of
  `.map is not a function` two frames later or a silent "[object Object]".
- **Bridged children server-render into the slot** and the client portal
  defers past hydration. Learned, from the vendored react-dom: React's
  `HostPortal` beginWork never resets hydration state, so a portal rendered
  while hydrating claims the *parent's* DOM cursor — that was the whole
  footer mismatch, confirmed by removing the portal on the bench (clean).
  The deferral is `useSyncExternalStore(noop, () => true, () => false)`; the
  server slot is filled by the `childHost` getter through `islandHtml` (the
  island renderer), claimed at hydration, and the server copy is removed in
  the portal's first commit pre-paint (`AdoptedSlot`). Stated limit, in
  STATUS: the server preview of children renders with default React context
  values; the client copy has the real ones and replaces it pre-paint.
- Decided against blind recursion in `readInput` (would call user callbacks)
  and against rendering children as React siblings moved into place (React
  holds stale anchors when host nodes are relocated).

Verified on the /tmp/ltp bench: /letters/1 500→200 and the flow clean, the
footer's server HTML carries the children inside the slot, hydration silent on
the compiled arm, and mainline parity held (the load-more not firing on a
headless scroll reproduces identically under `REACT_FGR=0` — his app's
behavior, not ours). 553 tests, three-arm store e2e green against the new
runtime. Docs' pinned release moved 0.2.0 → 0.2.4.

## 2026-08-21 — Round four diagnosed: readInput unwraps one layer, and v0.2.3's portal skip trades a 500 for a mismatch

Both reproduced on the /tmp/ltp bench against v0.2.3 dists. Diagnosis only;
fixes await a go.

- **`letters.map is not a function` (server 500 on /letters/1).** The bridge's
  props proxy (`createBridgeState`, src/runtime/react.ts) hands every data prop
  out as a compact `SourceRecord`, relying on exactly one `readInput` between
  it and use. Forwarding the whole props object into a local hook
  (`useInfiniteLetters(props)`) makes the compiler emit
  `const initialLetters = () => readInput(options)?.initialLetters` — a
  function *returning* a compact node — and the consuming `readInput` unwraps
  the function layer and stops. The raw node became `useState`'s initial
  value; `letters()` faithfully returned a SourceRecord into `.map`. Proven by
  probing `toReactElement`: `resolvedType=object ctor=SourceRecord`.
  Fix verified on the bench (page 200, flow clean): `readInput` normalizes
  both layers — unwrap the function, then unwrap the node. Sound because
  `SourceRecord` is a runtime-internal class no user value can be (its
  docstring says identity exists for exactly this discrimination), and no user
  function is ever called twice. The bench copy's
  `node_modules/react-fgr/dist/runtime/signal.js` carries this patch.
  `toReactElement`'s island-prop unwrap has the same one-layer hole and
  should route through `readInput` too.
- **Footer hydration mismatch (recoverable) is ours, and it is v0.2.3's
  portal-skip.** Mainline arm (`REACT_FGR=0`): zero console output. Compiled
  arm: server HTML holds an empty `<fgr-slot>` — skipping the children portal
  during `bridgeServerHtml()` means bridged children never reach server
  markup — and React finds Footer's `|` separator where the client expects
  the `Contact Us` span, discards the tree, regenerates. Net: v0.2.3 turned
  round three's hard 500 into a recoverable mismatch; the children seam still
  has no server-render story. This likely also explains the one-time
  unattributed mismatch logged below — supersedes that entry's "unattributed".

## 2026-08-21 — Two more from the wild: bridged children on the server, and the seam nobody rewrote

Same app, next round. Ran it from a copy in /tmp (his tree untouched), pulled
real stacks out of Next's error payload and an in-page hook for
AggregateError.errors — puppeteer's pageerror serialization drops them.

- **Bridged children crashed the server.** `Bridged → childHost → hostElement`
  with no document bound: a Server Component passing React children into a
  compiled client component creates the children-portal host outside the
  server-render window. Fizz never renders portals, so the fix is to skip the
  portal on the server; children arrive client-side exactly as a portal's do.
  The store never passes children across that seam, which is why it never saw
  this. Differential added to `test/differential/bridge-server.test.ts`.
- **`slug is not a function` was the forbidden seam, same-module edition —
  and bailed units were never exempt.** `CanReport` returns `children` with no
  JSX, so it is not a unit at all; it is verbatim React-mode code, and it
  called a natively compiled sibling hook. Reading `react-compat.ts` while
  fixing it showed the larger truth: nothing has ever rewritten *any*
  React-mode caller's calls into compiled sibling hooks — bailed units
  included. The mixed modules the vendored builds shipped were latently broken
  on exactly those edges; no test had walked one.
- The fix is a fixpoint partition in `compile()`
  (`enforceConventionConsistency`): React-mode callers (bailed units and
  verbatim top-level functions) demote the local hooks they call — the
  original source is a perfectly good React hook — and native units calling a
  demoted hook go React-mode with it. Plain functions are exempt: Phase 8 made
  them compiled-convention by construction, and forgetting that on the first
  cut demoted most of usehooks-ts.
- The honest cost, recorded: usehooks-ts under the consistent partition is 11
  native + 3 compat + 18 bailout, against the 30/32 the STATUS table counts.
  The 30 were units that compiled natively in modules whose cross-convention
  edges were unsound; the runtime tests pass either way because they exercised
  the clean part. STATUS needs the sharper number.
- DX rode along: `info:` diagnostics no longer go through `emitWarning`
  (Next printed every one as a per-layer "Error:" block), warnings carry the
  `[react-fgr]` prefix with no fake stack, and the flush AggregateError now
  names its first inner error — the message was all a consumer could see.
- Open observation: one intermittent React "server text didn't match" on the
  compiled arm (React arm clean); not reproduced on a second run. Unattributed.

## 2026-08-21 — The same crash again, and the cache that served it

Seth re-ran the app on v0.2.1 and got the identical crash. Both packages were
verified current on disk, and his installed loader compiled his Nav cleanly in
both graphs — so the fix was present and working, and the running app was
executing *stale transform output*: `.next/dev` is Turbopack's persistent dev
cache, and nothing in any bundler's cache key said the loader's implementation
had changed. `addDependency` covers sibling sources, not the compiler itself.

- Fixed structurally: `withReactFgr` now rides a `cacheTag` — the installed
  versions of react-fgr and @react-fgr/next — in the loader options, which
  every bundler folds into its transform cache key. Upgrading either package
  invalidates every cached transform, on webpack and Turbopack, dev and build.
- Also bumped @react-fgr/next to 0.1.1: shipping changed content under an
  unchanged version was asking npm's own caching to hurt someone eventually.
- The consumer-side remedy for anyone already stuck: stop dev, `rm -rf .next`,
  restart. With the cacheTag it should never be needed again.

## 2026-08-21 — First real app: pathname.startsWith, and the two bugs behind it

Seth pointed v0.2.0 at letterstopushkin.com and the Nav crashed with
`pathname.startsWith is not a function`. Diagnosed read-only against his source
(no edits there, per instruction). My first theory — a missed unwrap position —
was wrong; compiling his actual file showed the real pair:

- **Convention followed the module, not the unit.** Nav bailed out to React
  (see below), but the loader's `next/navigation` rewrite is module-level, so
  React-mode code called the accessor-convention adapter. Two reads were
  silently wrong (`===`, `includes`) before `.startsWith` threw — the silent
  half is the scarier half. Rule now: an adapted module containing any bailout
  unit stays on React whole, deterministically, like the hook-island rule.
  Classes don't trigger it (they cannot call hooks, and they never enter
  `report`); `test/next-loader.test.ts` pins both sides.
- **Why Nav bailed at all: block-bodied `.map` callbacks didn't lower.**
  `returnedJSX` demanded exactly one `return` statement, so
  `links.map((link) => { const isActive = …; return <a/>; })` — the everyday
  nav idiom — fell to `jsx-expression`. Now leading `const`/`let` declarations
  become row-scoped bindings: reactive ones are per-row thunks (the active row
  moves when the route changes), static ones plain consts, each readable by
  later bindings and the JSX. Differential in
  `test/differential/compiler-coverage.test.ts` holds React equal on exactly
  the Nav shape, including the state-driven class flip.

His Nav now compiles native end to end — both map sites, `pathname()`
unwrapped into string reads everywhere. Bundles byte-identical on both bench
apps. The consumer app was never edited.

## 2026-08-21 — v0.2.0: the Next integration ships as release assets

Seth asked for the existing-app test flow to be fewer steps, which was the
authorization the earlier offer was waiting on. Tagged v0.2.0 and released both
tarballs (`react-fgr-0.2.0.tgz`, `react-fgr-next-0.1.0.tgz`) so an existing
Next app installs with two commands and one config wrapper.

- Verified the actual artifacts before tagging, not the source: the store was
  rebuilt with both tarballs installed as real copies (not the dev symlinks)
  and served compiled markup on both bundlers. The dev-layout resolution
  differences earlier in the day (symlink realpaths) are exactly why testing
  the packed form mattered.
- Corrected CLAUDE.md while updating versions: it still said v0.1.1 "has no
  public SSR/RSC/hydration integration" and told agents to stop on any
  server-rendered consumer — both false since this week. The preflight and
  stop conditions now name the two supported shapes (Vite incl. SSR/RSC, Next
  App Router) and the real exclusions (pages router, edge).
- Deferred: `examples/next-store/tsconfig.tsbuildinfo` keeps dirtying the tree;
  needs a gitignore line.

## 2026-08-21 — useParams and segment hooks: "mechanical now" was almost true

The goal called it mechanical, and the adapter half was — `useParams` is a
context read, the segment hooks are a context read plus two pure helpers Next
exports (`next/dist/shared/lib/segment`), and the non-hook surface re-exports
verbatim. The non-mechanical half:

- **Learned: which instance of a context module is "the" instance is the
  bundler's business.** webpack's node server rewrites Next's own *relative*
  `*.shared-runtime` requests to vendored per-runtime copies
  (`NormalModuleReplacementPlugin` in `webpack-config.js` — the regex requires
  a `./`, so bare requests from outside next/dist miss it). The adapter's
  imports, and even imports injected into app modules, got the un-vendored
  instance; Next's providers wrote the vendored one; the webpack server
  rendered null while the client rendered the real value, and hydration
  refused. Turbopack resolves both spellings to one instance, which is why it
  worked first try and masked the class of bug.
- Fixed by making instance selection the loader's job: a layer-aware preamble
  injected into each adapted module imports the vendored paths on webpack's
  server and shared-runtime everywhere else, and hands the objects to the
  adapter via `provideNextContexts`. The adapter now imports no context
  objects at all. The loader shim tells bundlers apart by `this._compiler`,
  which only webpack provides.
- Wrong twice before right: extensionless imports (alias theory), then
  app-issued imports (issuer theory) — both measured dead by logging
  `_currentValue`/`_currentValue2` off the exact instances at SSR time. The
  regex in Next's replacement plugin was the fact that settled it.
- The store's breadcrumb (`useSelectedLayoutSegment` + `useParams` in the
  layout header) is the living proof, asserted in the e2e across all three
  arms, server-rendered and re-read after a client navigation.

## 2026-08-21 — Next dev HMR: the premise was wrong, and the fix was ten lines in the bridge

Goal from Seth: resolve dev-mode HMR. The recorded claim was "edits full-reload
under next dev" — measured, false. Fast Refresh accepted the update and
re-rendered the bridge fiber with the new module's closure; the accessor
`useMemo([])` kept the OLD compiled function, so the edit silently never
applied. Stale dev UI with no error is worse than the reload I had claimed.

- Learned: Turbopack gives module code no hot API at all — `module.hot`,
  `import.meta.webpackHot` and `import.meta.hot` all probed absent in a client
  module. Any HMR story there must live in code we already run, which is the
  bridge.
- The fix: `Bridged` watches the `Compiled` identity from its closure. Fast
  Refresh re-executing the module is exactly what changes it. New identity →
  re-memoized accessor + a swap generation in `ReactiveChildren`'s key →
  compiled subtree remounts. Same observable semantics as the Vite HMR path.
- Verified on both dev bundlers: leaf edit and shared-child edit apply live,
  no reload, sibling compiled state (`qty` mid-edit) and React state survive,
  no duplicate DOM, zero errors.
- Why Vite is unaffected: `hotExport` wraps the compiled function in a stable
  forwarder, so identity never changes there and the registry bump drives the
  same remount key it always did. Production identity never changes at all.

## 2026-08-21 — next/navigation compiles; two pre-existing runtime bugs fell out

The "hook island" framing for `next/navigation` was wrong from the start:
Next's own hooks are `useContext` of three plain-valued contexts
(`navigation.js` in next 16.3.2 shows it in five lines). So the adapter is
tiny — `adoptReactContext` registers Next's context objects with our runtime,
and the existing React-context seam does the rest. The loader ships the
manifest and rewrites the import in compiled output only, and only when every
imported binding has an adapter.

- **Found: the server bridge pass never installed the context seam.** A
  compiled `useContext` of any React-provided context SSR'd the default value,
  silently. Nothing had noticed because no fixture read a React context from a
  bridged subtree on the server. Fixed by capturing and installing the seam
  around the server render in `ReactiveChildren`.
- **Found: a Suspense-discarded render leaks the bridge's commit hold.** The
  hold is released in a layout effect; a thrown-away render has no commit, so
  no release — and `holds` never returns to zero, freezing every compiled
  flush in the application. The symptom was surreal: after navigating to
  /products the layout's cart went dead with no errors, while search appeared
  to work (React's navigation machinery masking the frozen compiled graph).
  Chased through five wrong theories (runtime duplication, event delegation,
  overlay geometry) before the flush-hold counter. Fix: the hold expires at
  the task boundary — a synchronous commit's layout effects run in the same
  task, so the timer only ever fires for a discarded render. The cost is a
  reopened tearing window for a time-sliced render that commits in a later
  task: a wrong value for a frame, against an app frozen forever.
- Learned: the regression test could not use React's retry (happy-dom never
  pumps it); it asserts the leak's real harm instead — an unrelated compiled
  root must keep flushing after a discarded bridge render. Proven failing on
  the old behavior before keeping it.
- SSR proof that the seam works: /products?category=audio&q=dac server-renders
  the compiled search box with `value="dac"` and the audio chip selected.
- Bundles byte-identical on both bench apps — all of this lives in the compat
  entry, which client-only builds never import.

## 2026-08-21 — @react-fgr/next: the integration becomes its own package

Seth decided placement before the navigation-adapter work started: separate
package now, upstreamed to Next when react-fgr ships as a default. So the whole
Next integration moved, not just the future adapter — `src/next.ts` and
`next-loader.cjs` became `packages/next` (`@react-fgr/next`, exports `.` and
`./loader`, peers `react-fgr` + `next`).

- Learned: the extraction forced the right honesty about surface. The loader
  had been importing `src/compiler/diagnostics.js` and `src/vite.js` as
  internals; as a package it can only see `react-fgr/compiler` and
  `react-fgr/vite`, so `formatDiagnostic`/`isFatal` became public compiler
  exports. What the integration needs is now exactly what any third-party
  integration would need.
- Learned: a child package cannot self-reference its parent by name — tsc
  resolves from the nearest package.json, which names `@react-fgr/next`. The
  `prebuild` script symlinks `node_modules/react-fgr → ../../..`; no npm
  workspaces, nothing fetched.
- Decided: no monorepo tooling. The root build chains
  `npm run build --prefix packages/next`, the react-fgr tarball still packs 55
  files with zero `packages/` entries, and the split earns workspaces only when
  a third package exists.
- Proof: `examples/next-store` now depends on `@react-fgr/next` (file link) and
  imports `withReactFgr` from it; the three-arm e2e passes unchanged. 536
  tests.

## 2026-08-21 — The trace Seth asked for found a hydration bug before it found a number

"Run the trace" meant interaction latency, where Lighthouse (99-vs-100 tie,
+17KB script on our arm — React cannot leave a Next bundle, so the size win
does not exist there) cannot see a difference. Dropped the market-grid
component into the store as /grid and measured click-to-paint on 10k rows.

- **Found first: slot fusion broke hydration claim order.** The emitter fused
  same-dependency text slots globally, so a row like `{item.id} {computed}
  {item.b}` evaluated slots 0 and 2 together and slot 1 after — and hydration
  claims server text in evaluation order, so the walk mismatched on markup
  that was correct. Every market-grid row has that shape; no existing fixture
  did. Fixed in `lower.ts`: fuse only runs of same-dependency inserts, where
  any other insert breaks the run and non-claiming ops (attribute binds,
  events) do not. keyed-rows byte-identical; market-grid −32 brotli.
  Regression: `test/hydrate-claim-order.test.ts`. Shrinking took five rounds
  (percent cells, tables, dynamic classes all innocent); the decisive pair was
  const-first passing vs const-middle failing.
- Also: the grid's module-level PRNG state broke SSR determinism (server
  renders advance the seed; the client starts fresh) — `buildDataPure` seeds
  per call. Any SSR'd app with module-state data generation hits this.
- The numbers, click-to-paint medians on 10k rows, M4 Pro, local, three runs
  each, not bench-grade: select 33ms vs 117ms (0.28×), swap 84-97 vs 251-265
  (0.35×), pulse-10% ~200 vs ~290 (0.69×), shock ~340 vs ~405 (0.84×),
  snapshot tied at ~200 (every row object is replaced, so both engines rebuild
  everything). Same shape as the archived standalone bench (select 0.16×, swap
  0.57×), damped by Next overhead in both arms.
- Decided: in Next the honest pitch is interaction latency, not bundle size.
  Lighthouse cannot tell the arms apart and ours ships more script.

## 2026-08-21 — Phase 10 opens with Next, and Next found a nesting bug Vite never hit

Seth redirected Phase 10 from the unplugin sketch to "latest production Next,
RSC e2e, complex ecommerce app, idiomatic React only — swap the compiler out
and everything still works." That last constraint decided the design: all
wiring in `withReactFgr`, zero react-fgr imports in the app, `REACT_FGR=0` as
the differential's second arm.

- Learned: the compiler was already toolchain-free enough. The whole Next
  integration is ~200 lines (`src/next.ts` + a CJS shim), because the sibling
  resolver reads disk rather than the bundler graph and the `plugin-rsc` shape
  transfers verbatim: rsc layer untouched, client modules `clientBoundary`,
  registrations per layer.
- **Found a real runtime bug**: `renderToStringPending` restored
  `globalThis.document` — undefined on a browserless server — so a bridge >
  island > bridge nesting unbound the outer render's document mid-pass and
  `delegate` threw an invalid-WeakMap-key error. Same latent bug for the
  serverRendering flag. Fixed by saving the current bindings. No Vite harness
  nests that deeply; the store's product page does (AddToCart islands its
  compiled sibling Quantity).
- Learned: webpack's filesystem cache poisons any loader that reads sibling
  files without declaring them — the symptom was a stale hook manifest that
  looked exactly like a compiler bug and survived rebuilds until `.next` was
  deleted. `transformForNext` now returns the files it consulted and the shim
  calls `addDependency` for each.
- Decided: a module holding a hook island stays on React, whole, automatically
  — Next SSRs every client component and hook islands are client-only, so
  compiling such a module can only crash the server. Derived from the file
  alone so the two graphs agree. And the fallback module importing a compiled
  sibling's hook is refused by name — the doctrine's forbidden seam, hit in
  practice by checkout-form (React, `useRouter`) importing `useCart`
  (compiled). The app-side fix was to remove the hook island instead
  (`window.location.assign` after purchase), which let the form compile.
- Learned: vitest's happy-dom default silently breaks node-side `fetch` to a
  real port — the readiness probe got ECONNREFUSED against a listening server.
  `// @vitest-environment node` on the e2e file.
- Deferred: dev HMR, pages router, edge runtime, `next/navigation` manifests.
  All named in `reviews/plans/2026-08-21-next-integration.md`.

- **Superseded within the day: Turbopack is in, not out.** I had recorded it as
  blocked on layer information for loaders, and the probe confirmed the gap is
  real — the `node` condition fires twice per client module (rsc and ssr
  copies) with nothing to tell them apart. What dissolved the blocker is that
  telling them apart is unnecessary: the rsc copy only feeds the
  client-reference proxy its directive and export names, both of which compiled
  output preserves, so compiling both node copies identically is inert by
  construction. Rule conditions (`browser`/`node` + `content` on the directive)
  do the rest. The lesson is the phase-premise lesson again: "Turbopack cannot
  tell a loader its layer" was true and was not the question. The question was
  whether the loader needed to know.
- Learned: `npm init -y` writes `"type": "commonjs"`, which Turbopack honors
  for `.ts` sources and webpack ignores — every module in the app failed with a
  format mismatch that read as a Turbopack incompatibility. Also learned:
  Turbopack's `as: "*.tsx"` renames rather than annotates (it produced
  `add-to-cart.tsx.tsx`), and vitest's happy-dom default breaks node `fetch` to
  real ports.

## 2026-08-21 — #27, #28 and #19 together: the harness was the finding

Folded on Seth's call: three tickets, one subsystem, and #19 could not be shown
to work without the harness #27 built.

- Learned: the harness paid for itself on its first run. React disagreed three
  times, in a neighbourhood `test/semantics.test.ts` had reported green for
  weeks. Two were one mistake — `defaultValue`/`defaultChecked` resolved to the
  `value`/`checked` properties in `lower.ts` before anything decided
  property-or-attribute, so `form.reset()` restored an attribute nobody had
  written and `defaultChecked={true}` wrote nothing at all. Neither has anything
  to do with forms as such; a Chromium form test is just where a reset happens.
- Learned: `<select>` and `<textarea>` cannot take the same fix. Their default
  is an option and a text node, not an attribute, so they keep the React
  spelling through to the runtime, and `ServerElement` now reflects
  `defaultValue`/`defaultChecked` the way a live element does. Stating the
  reflection there is what kept `serialize` free of a special case.
- **#28 was wrong, and closed without a fix.** It said React ignores a
  dispatched `submit` where we run the Action. React does not: its plugin
  listens at the root container and a bubbling submit reaches it like anything
  else. happy-dom could not produce a submission by *any* means, and an empty
  React arm reads exactly like a React that declined. Fourth time an environment
  has lied in this repository — happy-dom twice, quirks mode once, now this.
- Learned: four Chromium files share one optimizer cache, because each fixture
  symlinks the repository's `node_modules` and Vite's default `cacheDir` sits
  inside it. They overwrite each other and a fixture silently never mounts. Each
  browser fixture needs its own `cacheDir`; `test/hmr.test.ts`'s cold-boot
  timeouts went up for the same reason.
- Decided for #19: the replay script deletes itself as it runs
  (`document.currentScript.remove()`), rather than being something hydration
  learns to skip. Then what the client adopts — ours, or React's around a
  bridged subtree — is the markup the server wrote, and no claim walker needs to
  know it existed. `hydrate` still sweeps a leftover, for markup assembled by
  `innerHTML`, which never executes it.
- Deferred: nothing from these three. The `renderBridged` window carries `nonce`
  and `formReplayScript` for every bridge inside it, which is the only way to
  reach a bridged render's options.
- Result: 533 tests. Bundle byte-identical on `keyed-rows`, 19805 raw, same
  sha in two worktrees.
- **Corrected the same day, on Seth asking whether the benchmark should have
  moved.** It should have, and `keyed-rows` cannot see it: that app never links
  `setProp` — its one dynamic `className` compiles to `selector` — so a change
  inside `setProp` reads as zero by construction. Against
  `bench/apps/market-grid`, which does link it, the commit costs 121 raw bytes
  and 50 brotli. "Byte-identical" was true and the reason I gave for it ("the
  fix moved work out of the runtime and into the template") was invented; the
  fix adds to the runtime. Checking *why* a number did not move is not optional.
- Learned: the bundle table in `reviews/STATUS.md` measures one app with a
  one-prop surface, so it is structurally blind to most of the DOM prop table.
  Re-measured #21 and #25 against `market-grid` the same day. #21 cost 1033
  bytes brotli where it was recorded byte-identical; #25 cost 368 and was never
  given a number. Both are now in the table with the commit pairs.
- Learned, and it is the part that outlives this session: **the prop tables are
  unconditional.** `market-grid` renders no SVG and writes no `style={}` and
  pays for the 87-entry attribute map and the 71-name unitless list anyway,
  because `bindProp` references `bindStyle` and `setProp` references
  `attributeName`. One dynamic prop of any kind links all of it. "Static
  attributes resolve at compile time" is true and is not the half that matters.
- Decided: `bench/driver/build.mjs` builds both apps by default now. `keyed-rows`
  stays because its number is comparable to published React and Solid figures;
  `market-grid` is only comparable to itself, and is the one that can see a
  change. Timing runs still measure `keyed-rows` alone — this is a bundle
  measurement, not a benchmark change.
- Deferred: making the tables reachable only when a build needs them. That is a
  design change to how `setProp` dispatches, not a cleanup, and nothing needs it
  today.

## 2026-08-20 — #18: the first public API addition in a while, and why it had to be

- Decided, with Seth: add `identifierPrefix` to `render`, `hydrate` and
  `renderToString`. Additive — every existing call site compiles unchanged — but
  it is public surface at 0.1.1, so it was worth asking rather than assuming.
- Learned the argument splits in two, and only one half is about React. The
  *addition* is forced: the prefix has to be explicit, because a counter per
  `render()` fixes the client and breaks hydration (nothing makes the two sides
  mount their roots in the same order), and it has to be per-root, because two
  roots in one document need two values. Explicit plus per-root leaves exactly
  one place to put it. The *naming* mirrors React's `identifierPrefix` by
  choice, since someone coming from `createRoot(container, { identifierPrefix })`
  already knows it.
- Rejected: a global `setIdentifierPrefix()`. Fewer signatures touched and
  wrong — the prefix is a property of a root, and two roots needing different
  values is the entire problem.
- Decided: the prefix leads, before the fixed `fgr` marker, so `:1fgr0-0:` and
  `:fgr1-0-0:` cannot be confused. Putting it after would have let a prefix
  imitate a deeper root's path.
- Learned: a mismatched prefix across the seam does **not** refuse, and does not
  need to. Hydration compares tag names and text, never attributes, so the
  claim walker cannot see it — and the client's own bindings then write both the
  `id` and the `htmlFor`, which stay consistent with each other. My test asserted
  a throw and was wrong about the product; the behaviour is self-correcting and
  is now documented rather than asserted away.
- Result: 523 tests. Bundle 19790 to 19805 raw, still 6.6 KB brotli.

## 2026-08-20 — The oracle rule, and #17: getServerSnapshot on both sides

Two things, from a grilling session on #27 that ended up changing the rules
rather than just the ticket.

- Decided: **when React is the oracle, the evidence has to be React.** A claim
  about React semantics does not reach *ready* on our own output; it sits in
  Partial with a linked issue naming the plan, and returns when a differential
  test proves it. Narrow on purpose — a toolchain claim (`rfx build`,
  `compile-deps`, the calling convention, HMR) has no React to compare against
  and is ready on its own evidence. A rule demanding otherwise there would be
  noise people learn to skip.
- Decided: form Actions moves to Partial *now* rather than when #27 lands. The
  point of the rule is that "ready with a caveat" reads as ready at a glance,
  and leaving it in the table while working on something else is the state the
  rule exists to prevent.
- Learned while scoping #27: our runtime runs a form Action on a bare dispatched
  `submit` event, and React does not — it needs a real submission. That is why
  React's arm ran nothing in happy-dom and why our four existing tests pass. It
  is a divergence a consumer can hit with a test library, so it is #28 and it is
  in the README's list rather than only the tracker. It cannot be fixed before
  #27, because the fix is unprovable in the environment that would assert it.
- Learned on #17: React throws for a server render with no `getServerSnapshot`
  — "Missing getServerSnapshot, which is required for server-rendered content".
  The plan had resolved to refuse by name on the grounds that refusing is
  louder; it turns out to match React exactly, which is a better reason.
- Learned: the hydration half is the one that matters and the one that is easy
  to skip. The client's *first* read has to be the server's value or the markup
  it is adopting will not match, then it switches in the following commit.
  Measured React doing exactly that: server markup `server`, DOM after hydration
  `client`, no mismatch reported. An insertion effect is the first moment the
  switch can happen without tearing the text the claim just matched.
- Result: 517 tests. `examples/rsc`'s cart passes `cart.read` as both readers and
  is now honoured rather than dropped.

## 2026-08-20 — #25: the client was broken too, and quirks mode hid it

- Learned: the audit's "the client is fine, only the server is wrong" was
  wrong, and wrong because I measured in `about:blank`, which is **quirks
  mode**. With a doctype Chromium rejects a unitless length outright:
  `setProperty("margin-top", "4")` and `style.marginTop = 4` both leave the
  attribute absent and the computed value `0px`, and `style="margin-top:4"`
  parsed from markup computes `0px`. So `style={{ marginTop: 4 }}` produced no
  margin at all, on either side, silently — a much more common idiom than the
  server-only framing suggested.
- Learned: I nearly repeated the mistake. The audit's measurement used
  `style.marginTop = 4`, the property setter, while the runtime uses
  `setProperty(name, "4")` — a different code path. Checking the path we
  actually take is what led to checking the mode.
- Decided: extract React's 71-name unitless list rather than transcribe it, as
  with the SVG table. The exceptions are the whole difficulty: `lineHeight`,
  `flexGrow`, `zIndex` and `opacity` were already correct, so "append px to
  every number" would have been a regression, and the test asserts them.
- Learned: a CSS custom property is exempt. React leaves `--gap: 4` bare,
  because it is whatever the author's `var()` makes of it and not a length. My
  first version added `px` and the differential caught it on the sixth case.
- Learned: a local `const [name, cssValue] of properties` shadowed the imported
  helper of the same name. Renaming the loop variable was the fix; TypeScript
  said nothing because the shadow was well-typed.
- Result: 512 tests. Bundle byte-identical at 19727 — the table tree-shakes out
  of the keyed-rows app, checked by grepping the built bundle rather than
  trusting the unchanged size.
- **This closes the surface audit.** All six findings fixed, plus the two behind
  them. Three separate probe environments misled me across it: happy-dom twice,
  quirks mode once. Set a doctype before measuring CSS; assert DOM behaviour in
  Chromium; assert module shape with `compileModule`.

## 2026-08-20 — #24: measuring the impact changed what the fix had to be

I had narrowed this to "honour a flag" and called the blocker a reserved
attribute. Seth asked what the impact ultimately was, and measuring it made both
the severity and the shape of the work different.

- Learned: without the flag a legitimately different subtree does not warn, it
  **throws**, and `hydrate()` removes the container's children before claiming —
  so the page goes blank. Under React the flag's absence costs a console
  warning; here the feature's absence cost the page. Measured side by side:
  React with no flag keeps the client's value and reports, React with the flag
  keeps the server's and is silent, ours threw with an empty container.
- Learned: the acceptance criterion I had written was backwards. It said "the
  client's value wins as React's does". React keeps the **server's** when
  suppressed and the **client's** when not, so the flag is the switch between
  them and implementing it needs both halves.
- Decided: the blank container is its own fix, and a smaller one. The refusal
  stays loud — the reasoning at the top of `hydrate.ts` is right — but the
  markup goes back before the rethrow, re-parsed rather than re-appended because
  `lift` empties the nodes it keeps. Loud was the policy; blank was collateral.
- Learned: the marker cannot be read off the node. By claim time it may be
  detached — a slot's content is lifted out of its parent — and a sole text
  child needs no anchor at all, so it never becomes a slot. Two attempts failed
  on that before I read it off the frame stack, where every frame between the
  marked element and the claim is still present.
- Decided: the mark lives on the template *prototype*. `lift` walks the
  prototype rather than a clone, so recording the marked elements at parse time
  and stripping the attribute there means it appears in neither the server's
  markup nor the client's DOM, and no `server-dom` change was needed.
- Learned: `server-dom.ts` has no `querySelectorAll`. Rewriting the strip to use
  one turned 58 tests red. It implements the handful of calls the runtime uses
  and a selector query is not among them, which is worth remembering before
  reaching for a DOM convenience in shared code.
- Decided: only a `hydratable` build emits the marker, since only a build that
  will hydrate has anything to suppress. That caught its own bug — the new test
  built without `hydratable` and correctly saw no marker.
- Cost: 6.5 to 6.6 KB brotli. `recordSuppressed` runs in `template()` for every
  application, hydrating or not, because a template first instantiated after
  hydration would otherwise leak the attribute into the DOM.

## 2026-08-20 — #20 and #24: one bug wearing two hats, and four more behind it

- Learned: `dangerouslySetInnerHTML` was worse than #20 recorded. Not dropped —
  serialised as `dangerouslysetinnerhtml="[object Object]"`. The earlier probe
  that made it look dropped had used a `<script>`, whose children the template
  path handles separately, so I had generalised from the one case where the
  damage was invisible.
- Decided: support it rather than refuse it, and sanitize nothing. The
  injection protections guard markup this compiler generates; this prop is the
  developer's explicit escape hatch from them, the name says so, and quietly
  differing from React on an escape hatch is its own kind of surprise. A test
  asserts a `javascript:` payload passes through exactly as React passes it.
- Learned: the sweep #24 asked for found four more rules, none of them about a
  named prop. React drops an unknown boolean-valued prop entirely rather than
  writing `name=""`; `data-` and `aria-` booleans carry the word; eight
  attributes are enumerated and carry the word including `false`, because a
  missing `spellcheck` inherits from the parent where `spellcheck="false"` does
  not. That last one is the reason `staticAttrText` had to start returning
  `false` instead of folding it into "omit".
- Learned: every one of these needed fixing twice, in `setProp` and in the
  compiler's static template path. My first pass fixed only the runtime and the
  probe did not move at all, because a literal prop never reaches `setProp`.
- Decided: stop at the markup and narrow #24 rather than force the rest.
  Honouring the flag during hydration has nowhere to put the information: the
  claim walker compares a pristine template clone against the server's nodes
  *before* any prop is applied, so removing the prop from markup removed the
  only carrier. A template marker would work — hydration reads no attributes at
  all, zero occurrences in `hydrate.ts` — but it means a reserved attribute in
  everyone's output, which is a decision and not a fix.
- Learned: audit item 8 closes with this, measured. Chromium reports the same
  attribute name and the same behaviour for `contentEditable="true"` and
  `contenteditable="true"`; ours is lowercased because our markup is parsed from
  a template and React's is concatenated. Values agree everywhere now.
- Result: 500 tests. Bundle 19403 to 19507 raw, still 6.5 KB brotli — the tables
  are reachable from `setProp` now that more of it is, and the keyed-rows app
  pays 104 bytes for it.

## 2026-08-20 — #23: lower what can be lowered, report the rest, and say the cost

- Learned: `startTransition` did not need refusing, it needed extracting.
  `useTransition`'s whole body was one closure over `pending` and `owner`, and a
  free `startTransition` is that body without the pending flag — which is the
  only difference between the two in React as well. Factoring it into a shared
  `transitionRunner` gave a real one for about ten lines of movement.
- Learned: this is why it could not resolve to React's. React's marks an update
  by setting a flag its own scheduler reads, and a compiled write never reaches
  that scheduler, so the call succeeded and the update stayed urgent. Compiling
  clean and doing nothing is the worst of the three outcomes and it was the one
  we had.
- Decided: two diagnostic codes, not one, because the fixes differ.
  `react-import-unknown` means the call reaches React's own and may work
  perfectly — the cost is React staying in a bundle that might have had none of
  it. `react-import-inert` means it resolves and changes nothing. Telling a
  consumer "unrecognised" when the truth is "does nothing" sends them looking
  for the wrong thing.
- Decided: the inert marking lives in `REACT_API` as a flag rather than a second
  list, which is the rule that file states for itself — every registry derived
  from the one table. So `flushSync` is *known* and reported as inert, while
  `cache` is unknown and reported as a bundle cost, and both fall out of the
  same lookup.
- Learned: the test that will actually keep this honest is the one that imports
  every non-`fgr` name in `REACT_API` at once and asserts silence. A name added
  to the table without the check learning about it surfaces there rather than in
  whichever fixture happened to use it.
- Deferred: a namespace import (`import React from "react"; React.flushSync(…)`)
  is not checked. That path is already the bailout path and reports differently,
  and chasing member access on a namespace is a different piece of analysis.
- Result: 489 tests, bundle unchanged at 19403 — the diagnostic is compile-time
  only and the benchmark app uses no transition.

## 2026-08-20 — #22: a select's value cannot be set before its options exist

- Learned: reordering the compiler's emission would not have fixed this. The
  static case looks like a simple ordering problem — the select's `value` binding
  is emitted before the options' — but options built from a list are inserted
  later still, by `insert`, long after any prop. Both cases were broken and only
  a deferral fixes both.
- Decided: retry in the insertion phase. It runs after the DOM is placed and
  before paint, and it is where React does the same thing in `postMountWrapper`
  — so this is not a workaround for the compiled model, it is the same
  observation React made. Retried only when the first attempt found nothing, so
  an update after mount costs one assignment.
- Learned: assigning a value that names no option is not a no-op. It sets
  `selectedIndex` to -1, where React leaves the browser's default of 0. My first
  version cleared the selection and the differential caught it immediately.
  Finding the option first is the fix, and it also gives the retry its exit
  condition.
- Learned: `multiple` cannot go through `.value` at all — it takes a list, and
  `select.value` reports only the first selected option. Each option's
  `selected` is set by membership instead, which is what React does.
- Verified the three DOM facts in Chromium rather than trusting happy-dom, given
  the week: a non-matching assignment gives `index: -1`, a matching one sticks,
  and a `multiple` select reports `value: "a"` with `selectedOptions` `["a","c"]`.
  happy-dom agreed on all three, which is worth recording — it has been wrong
  about `style` numbers, `<script>` execution and event delegation, and being
  right here is not something to assume from that record.
- Learned: the markup was already correct, carrying `selected=""` on the right
  option. That is why yesterday's attribute-shaped sweep passed over it, and why
  every assertion in the new test reads `select.value` and `option.selected`.
- Bundle unchanged at 19403 / 6.5 KB: the keyed-rows app has no `<select>`, so
  `setProp` still tree-shakes out of it entirely.

## 2026-08-20 — #21: SVG attribute names, and why HTML never showed the bug

- Learned: the reason this was invisible in HTML is that HTML attribute names
  are **case-insensitive**. `setAttribute("crossOrigin", …)` lowercases itself,
  so writing React's spelling happened to work and the surface sweep found
  `htmlFor`, `className`, `srcSet` and `crossOrigin` all matching. SVG attribute
  names are case-sensitive, so the identical code path that was fine for a
  `<div>` silently produced nothing for a `<path>`.
- Decided: extract React's table from `react-dom` rather than transcribe it. 87
  entries, and a hand-written version of that is a list of near-misses waiting
  to happen. The namespaced ones — `xlinkHref` and the `xml:` family — are not
  in React's map at all; they live in a switch, so they had to be collected
  separately.
- Learned: two emission paths, and fixing one is invisible in half the cases. A
  static attribute is baked into the `template()` string by the compiler; a
  bound one goes through `setProp` at runtime. The test drives both, with a
  click that changes `strokeWidth` to prove the second.
- Learned: `server-dom.ts` implements only the DOM calls the runtime happened to
  use, so `setAttributeNS` did not exist and the server test failed on it. The
  server does not need the namespace itself — serialized markup carries the
  qualified name, which is what a parser reads back.
- Verified in Chromium rather than happy-dom, given the week: `stroke-width`
  computes `2px` where it computed `1px`, `stroke-linecap` is `round`, and
  `getAttributeNS(xlink, "href")` returns `#p`.
- Learned: the table costs nothing where it is not used. `setProp` tree-shakes
  out of the keyed-rows benchmark entirely — the bundle is byte-identical at
  19403 — because a static attribute is resolved at compile time and that app
  has no dynamic ones. Checked by grepping the built bundle rather than assuming
  the identical size meant a stale build.

## 2026-08-20 — Which claims have React as their oracle, and which only had us

The systemic follow-up to `onChange`: three tests in `test/app.test.ts` were
*asserting* that divergence and passed for months, so the question is how much
else rests on our own output.

- Learned: of the 23 Ready claims with test evidence, 8 are differential, 5
  mixed, 10 ours-only. Most of the 10 is fine — React is not the oracle for
  cross-module compilation, HMR, packaging, `compile-deps`, the ABI, the RSC
  wiring, or the ecosystem suites, which run real libraries. Two were pure React
  semantics with nothing comparing them to React.
- Learned: the core hook surface was one of them, and it holds up. Nine
  differential cases — batching, lazy initializers, nested providers,
  `forwardRef` with `useImperativeHandle`, `useSyncExternalStore`, memo and
  callback, `useId` — and only one difference, which is inherent.
- Learned: a `useCallback`'s identity is stable for the life of the component,
  so an Effect keyed on it runs once here and twice in React. Not a bug and not
  worth "fixing": React changes the identity to stop a stale closure being
  called, and a compiled callback reads through the graph so it is never stale.
  The test asserts that bound rather than just recording the difference — a
  divergence with no upper bound is an admission, not documentation.
- Learned, and this is the sharper finding: **form Actions cannot be tested
  against React in happy-dom at all.** React's machinery is wired there — it
  renders its own `javascript:throw` sentinel into the form — but neither
  `requestSubmit()` nor a button click reaches it, so React's arm runs nothing
  and any comparison passes vacuously. Our runtime responds to a plain
  dispatched `submit`, which is why `test/semantics.test.ts` passes. Filed #27;
  it needs Chromium.
- Learned twice, from my own test code: a fixture whose `<button id="b">`
  collided with a component's `slot="b"` made `useId` look like it produced
  duplicates, and a `record()` in a component body is a bare reactive statement,
  so the fixture bailed and the comparison compared React with React. Print the
  values before believing a structural assertion.
- Decided: STATUS now says which claims have React as their oracle, and the
  form-Actions row is marked ours-only rather than left to look equivalent.

## 2026-08-20 — onChange aligned, and the alias sweep found one more

- Decided: `onChange` cannot be a static name-to-event mapping, because React's
  is not one. React listens on `input`, `change` and `click` and chooses per
  target at dispatch: text input and textarea while typing, checkbox and radio
  on click, select and file input on `change`, custom element on `change`,
  everything else never. `<input type={t}>` makes the choice dynamic, so the
  runtime has to decide too. `delegate` installs the three listeners when a
  `change` handler is registered and the walk consults the rules.
- Learned: React's value tracker is load-bearing, not an optimisation. Without
  it a click on a checkbox that toggles nothing still fires `onChange`, and an
  `input` event that changed no text fires too. Following it needs the value
  *before* the event, which is gone by the time a handler runs — so writes are
  intercepted with a property descriptor, as React does, rather than polled.
- Learned: `onChange` must not be stored under `$$change`. It was, and a DOM
  `change` event then found it directly, so a text input fired twice — once from
  `input`, once from the `change` that follows. Its own key, `$$onChange`,
  reachable only through the target rules.
- Learned: a node can answer twice for one native event. React dispatches
  `onInput` and then `onChange` for the same `input`, and my first walk picked
  one or the other.
- Learned: three tests in `test/app.test.ts` were asserting the divergence. They
  dispatched a bare `change` event at a checkbox and expected `onChange`, which
  React would never fire. They click now. A test written against our behaviour
  rather than React's is how a divergence becomes invisible.
- Learned: `onGotPointerCapture` and `onLostPointerCapture` never fired. The
  phase-suffix rule strips a trailing `Capture`, so they resolved to listeners
  for `gotpointer` and `lostpointer`. Matched whole now, before the strip; the
  doubled form still means the capture phase.
- Learned, and nearly filed wrongly: `onFocus`, `onBlur`, `onMouseEnter` and
  `onMouseLeave` are correct. React rewrites them to `focusin`, `focusout` and a
  synthesised enter/leave pair because none of them bubble and React delegates at
  a root. Chromium confirms a document listener sees zero `focus` and zero
  `mouseenter`. The compiler already attaches non-bubbling handlers directly, so
  ours work — and happy-dom had shown them firing under delegation too, which
  would have been the wrong reason to believe it.
- Result: every remaining React handler name, around eighty, agrees with React.
  457 tests.
- Learned: this is the first change in a while to move the bundle, 6.2 to 6.5 KB
  brotli. React's `onChange` chooses its native event per target, so the rules
  and the value tracker sit inside `delegate` and cannot tree-shake out of an
  application with no inputs. Recorded in the trend table rather than left for
  the next benchmark to discover — Risk 2 exists for exactly this.

## 2026-08-20 — Auditing React's whole surface: five silent faults, no new model breaks

`reviews/correctness/2026-08-20-react-surface-audit.md`. Two sweeps: React
19.2.8's exports diffed against `REACT_API`, then the DOM prop surface compared
element by element between React and the compiled runtime.

- Learned: the model is in better shape than the tables around it. Fifteen of
  seventeen DOM prop cases match React exactly, and every fault found is a
  missing table entry or an ordering mistake. Nothing new joined the README's
  divergence list, which is the result I did not expect going in.
- Learned: SVG camelCase attributes are emitted verbatim, so `strokeWidth="2"`
  reaches the DOM and SVG ignores it. Chromium computes `1px` against React's
  `2px`. Client and server, no diagnostic, and the failure is visual rather than
  thrown — the worst combination, and the most common idiom in the ecosystem.
- Learned: a controlled `<select value="b">` leaves `select.value === "a"`. The
  emitted order gives the select its value before the options have theirs, and
  Chromium confirms a select populated after the assignment keeps the first
  option. The *server* markup is correct, which is why this was invisible: every
  markup-shaped assertion passes.
- Learned: an unrecognised React export compiles `native` with nothing said. Its
  import survives, so the call reaches React. `startTransition` therefore
  succeeds and does nothing, since the runtime has no free version for
  `writeSource` to consult, and `flushSync` pulls react-dom into a build that
  had no React in it. Risk 1 firing with no signal, and the compiler already
  knows the name is absent from its own table.
- Learned twice over that the harness lies in different directions.
  happy-dom rejects `element.style.marginTop = 4` where Chromium coerces it to
  `4px`, so I recorded a client fault that does not exist; only the server path,
  which has no browser to lean on, is wrong. And `build`'s `inject: true` mode
  destructures every name from the runtime object instead of emitting imports,
  which manufactured a `ReferenceError: startTransition is not defined` that a
  real module compile does not produce. I had written both down as findings
  before checking. Assert DOM behaviour in Chromium; assert module shape with
  `compileModule`.
- Learned, and it outranks everything else here: **`onChange` fires on blur, not
  while typing.** React aliases it to the DOM `input` event; `reactEventName`
  lowercases the suffix and `EVENT_TYPES` holds one entry, `DoubleClick`. So a
  controlled text input written the React way ignores keystrokes until the field
  is left. Measured with the value tracker defeated: React fires per keystroke
  and the state follows, we fire nothing and the state stays put. Search-as-you-
  type, live validation, character counters — all silently dead.
- Learned why it survived this long. Every test in the suite that mentions
  `onChange` passes it as a *component* prop, react-select's own callback.
  Nothing types into a compiled input. A whole category of behaviour had no
  coverage and the API-shaped tests all passed over it.
- Learned: events and refs are otherwise clean. Bubbling, `stopPropagation`
  across the delegation boundary, `currentTarget` identity, and the
  non-bubbling `focus`/`blur`/`mouseEnter` all match React, as does React 19's
  ref-cleanup form — a `ref` callback returning a function has it called on
  removal rather than being re-invoked with `null`.
- Decided: file each fault rather than leave them in a document — #21 through
  #26, plus #20 from the day before, which is the same class.

## 2026-08-20 — An adversarial pass on Phase 8 found two shipped divergences

Nothing in Phase 8 was reviewed by anyone but me, so I read my own diff looking
for what a reviewer would attack. Two guesses, both right, and neither could
have been caught by comparing values.

- Learned: folding `let x = INIT; if (T) { x = V }` into `T ? V : INIT` made an
  initializer React always evaluates conditional. With `options` null and the
  guard taken, React threw and we returned the guard's value — hiding a caller's
  mistake React surfaces. Now `guarded(INIT, T, () => V)`: `INIT` is a value so
  it evaluates either way, `V` is a thunk so it does not.
- Learned: the destructuring default emitted
  `access === undefined ? d : access`, which reads the property twice. A getter
  that counts saw two reads where React makes one. Now
  `defaulted(access, () => d)`, one read.
- Learned: an analyzer that names a helper cannot bind it. Both fixes emitted
  bare identifiers and nine tests failed with "guarded is not defined", because
  `analyze.ts` has no emitter. The binding belongs in `rewrite`, which is the
  one place that knows both the emitter and whether the name is shadowed —
  `ANALYZER_HELPERS`, checked against the scope chain so a developer's own
  `guarded` still wins.
- Learned: my first probe for both of these was useless and I nearly believed
  it. It wrapped the whole differential in one `.catch`, so a throw from either
  arm looked like a throw from the second, and it fed the getter `undefined`,
  which short-circuits before the second read. Both bugs made the divergences
  look absent. Per-arm isolation found them immediately.
- Learned: two helpers is still a byte-identical benchmark bundle, 18624 /
  `006692e847e3`, because keyed-rows uses neither shape and they tree-shake. The
  claim in STATUS that the phase "added no runtime at all" is now wrong and is
  corrected rather than left standing on a convenient measurement.
- Result: coverage unchanged at 30 of 32 and 36 of 39, 445 tests.

## 2026-08-20 — Auditing what I published, since a lot of it needed correcting

Seth asked what he should be concerned about before moving on. The honest answer
was my own claim accuracy, so I audited today's durable artifacts rather than
just listing the worry.

- Learned: issue #19 still described the option the experiment had replaced. Its
  title and body said "export the script for a consumer to place" while its own
  comment recorded the decision to emit it. An agent picking it up would have
  built the wrong thing from a ticket that contradicted itself. Rewritten, with
  the supersession noted in the body rather than only in a comment.
- Learned: the `useId` collision in #18 was asserted from reading `ownerPath()`
  and never run. It reproduces: two roots rendering the same component give
  `:fgr0-0:` both times, sequential or concurrent. Recorded on the ticket,
  because the fix needs a concrete before-value to check the
  default-preserves-today's-ids criterion against.
- Learned: the benchmark question answers itself with bytes. The keyed-rows
  bundle is identical across Phase 8 — 18624 raw, sha256 `006692e847e3`, at
  `07afba3` and at HEAD. The phase is analysis only and the bench app uses none
  of the shapes it taught, so there is nothing for a run to measure. `ab.mjs`
  refuses two identical arms by design, which is the same reasoning STATUS
  already records for the bridge server seam.
- Learned: every `test/...` citation in README and STATUS now resolves to a file
  that exists. That check took one command and would have caught the false
  throw-guard citation hours earlier. Worth running whenever either document
  gains a claim.
- Decided: the README's adjust-state-during-render entry cites its test now.
  It was the one new divergence with no evidence named, and the rule STATUS sets
  for itself is worth applying to its sibling.

## 2026-08-20 — Phase 8 gets differential coverage, and the guard divergence was wrong too

Phase 8's five test files asserted compiled behaviour against my expectation of
React rather than against React: none imports React, none uses the differential
engines. Every semantic change it made was therefore checked by the same process
that produced the withdrawn script-child claim.

- Learned: the README's throw-guard divergence was wrong in its specifics, and
  the differential test found it on the first run. It said "a derived value can
  recompute against the invalid argument first, and if that recomputation
  throws, the boundary sees its error rather than the guard's". It does not. The
  guard wins the race, so the error a boundary sees is React's.
  What actually diverges is the *count*: React abandons the render at the guard
  and never evaluates the lines below, while here they still evaluate against
  the invalid argument and throw on their own, so one bad update calls `onError`
  twice. Measured: React `["caught:guard"]`, compiled
  `["caught:guard", "caught:value(...).toFixed is not a function"]`, same
  fallback both.
- Learned: the README cited `test/throw-guard.test.ts` as the evidence for that
  divergence, and the file only mentioned it in a header comment. A false
  evidence citation, in the same session I was enforcing STATUS's rule that a
  claim is ready only when something proves it and the evidence is named on the
  same line.
- Decided: bound the divergence with a second fixture where nothing below the
  guard touches the bad value. It reports once, matching React exactly, which
  proves the extra report comes from the binding below rather than from the
  guard firing twice. A divergence with no upper bound is not documented, it is
  just admitted.
- Learned: the other four Phase 8 shapes match React exactly, first try —
  statement-position hook calls, the guarded-`let` fold including the
  `undefined`-only default, destructuring defaults, and destructured `useState`.
  So the coverage gap was real and the code underneath it was right.

## 2026-08-19 — Withdrawn: the script-child divergence was mine, not React's

Supersedes the two `<script>{expr}</script>` bullets in the entry below. There
is no divergence. React does not execute it either.

- Learned: measured with real React 19.2.8 in real Chromium, `<script>{code}</script>`
  runs **zero** times. The element is in the DOM with the right content and it
  never fires. That matches our behaviour exactly, so the renderers agree and
  there is nothing to fix or to diagnose. `#20` is now only about
  `dangerouslySetInnerHTML`.
- Learned how I got it wrong, which is the part worth keeping. I compared our
  *real* path against a *hand-written* version of React's — `createElement`, set
  `textContent`, `appendChild` — and set-then-append does execute. react-dom
  does not do that: the element is already inserted by the time its text is set,
  and an already-inserted script whose text changes does not run. I measured a
  guess about React and reported it as React.
- Learned: I wrote "happy-dom reports the opposite of Chromium on both sides"
  and warned the next person off it. Half of that is now withdrawn. happy-dom
  had React right and only our side wrong, and I dismissed the one signal that
  disagreed with me because the other side of the same test was wrong. The
  advice to assert in a real browser stands; I took it for one side only.
- Decided: when a measurement contradicts an expectation, re-measure the
  *expectation* before writing off the tool. The pattern this session has been
  wrong premises caught late; this one was a wrong premise I built a table
  around and published.

## 2026-08-19 — The form-replay experiment: we can emit a script after all

Ran it because the whole WP-3 option set rested on one unverified belief, and
Seth asked for the experiment rather than the argument. The belief was wrong.

- Learned: a `<script>` inside a compiled subtree's server markup executes. It
  lands in the `<fgr-children>` host, `react-dom/server` serializes it into the
  stream, and the browser parses it as ordinary HTML. Measured in
  `examples/rsc`, dev server and production build alike: it runs **once**, at
  `document.readyState === "loading"` with the application bundle not yet
  defined, and it still runs with every script request aborted by request
  interception. Running once is the load-bearing half — it confirms the client
  host never re-assigns `innerHTML`, so hydration does not replay it.
- Learned: "React can inject that script because it owns the document" is true
  of the *head* and false of the markup we already emit. Our script can sit
  immediately before the form it protects, and a `submit` listener on `window`
  catches that form and every later one. Same guarantee, no precondition, no
  integration step for the consumer.
- Learned: `dangerouslySetInnerHTML` is not supported by the compiler and is
  silently dropped. My first probe used it and produced `<script></script>` with
  an empty body and no diagnostic, which is why claim A came back false and sent
  me looking. `grep -rn dangerouslySetInnerHTML src/compiler` returns nothing.
  Same shape as Phase 4's dropped `"use server"`: silent where it should be
  visible. Filed separately.
- Learned: a `{expression}` child of a `<script>` becomes a runtime slot, and I
  first recorded that as a trap for anyone hand-writing one. Measured afterwards
  in real Chromium, it is a divergence: React's path (`createElement`, set text,
  append) executes, and a node cloned out of a `<template>` does not, whichever
  order it is filled and inserted in. Nothing reports it. No contradiction with
  the finding above — the script that runs there is inserted by the HTML parser
  on initial load, which is a different path from a template clone.
- Learned: happy-dom reports the opposite of Chromium on both sides of that
  comparison, claiming React does not execute and we do. A first probe there
  nearly had me record the reverse. Script execution semantics are not something
  to assert from happy-dom.
- Learned: `npm run demo:rsc:build` has been broken from the repository root.
  Rollup resolves an `input` against `process.cwd()` rather than against `root`,
  so the relative entry paths in `examples/rsc/vite.config.ts` only built when
  the command ran from that directory. Confirmed on a clean tree before blaming
  my patch. `demo:rsc:preview` was broken with it. Fixed by making the entries
  absolute.
- Decided: WP-3 becomes "emit it", with manual placement kept as the escape
  hatch for a strict CSP or a framework that refuses inline scripts. Two
  placements of one script, which is worth it because the alternative is a
  consumer step that works in development and loses submissions in production.

## 2026-08-19 — Read the implementation before framing the choice

Standing note for whoever works here next, prompted by getting it wrong in the
Phase 9 plan and being told so.

- Learned: I wrote WP-4 as "replay, or throw and document", and called React's
  replay "a different kind of artifact from anything this repository ships".
  Then I read `react-dom` 19.2.8. `injectFormReplayingRuntime` emits about 700
  bytes: a bare `addEventListener("submit", ...)` that matches the sentinel
  string, calls `preventDefault`, snapshots a `FormData`, and pushes a
  `(form, submitter, formData)` triple onto `document.$$reactFormReplay`. The
  client drains it in the hydration-unblocking path, waiting for each form's
  `internalPropsKey` before resolving the real action. Small, and not a new
  category of thing.
- Learned: the actual constraint was invisible until I read the source. React
  can inject that script because it **owns the document**.
  `react-fgr/server`'s `renderToString` returns a subtree's markup and emits no
  script at all, and under RSC or waku the framework owns the document. So the
  question was never whether to replay. It is where the listener lives, and
  there are three answers with different costs, not two.
- Decided: treat what exists as the foundation an evolution starts from. Before
  writing "A or B", read the code that implements A, B, or the thing they act
  on, and cite it. Options that survive that reading are real; options invented
  before it are usually a tidier story than the problem has.
- Learned: this repository has been teaching the same lesson all week from the
  other direction. Five of the eight phase premises were written from notes
  rather than from `src/`, and every one of them was wrong. Phase 4's two
  "untested" cases were silent faults, Phase 5's premise was superseded by a
  newer journal entry I had not read, and Phase 9's `getServerSnapshot` item
  turned out to be an already-shipped silent drop. Reading first is not caution,
  it is the cheaper path.

## 2026-08-19 — Phase 9 planned, and one of its three items is already a fault

- Learned: `useSyncExternalStore`'s missing `getServerSnapshot` is not a gap
  waiting on a reason, it is a silent drop. `src/compiler/analyze.ts` declares
  the built-in as `args: ["raw", "raw", "raw"]`, so a call written with three
  arguments compiles today and the runtime, which takes two, discards the third.
  The original note said an ignored parameter would be a lie. It is already
  being told at the compiler boundary.
- Learned: the same hook calls `getSnapshot()` unconditionally at setup,
  including under `isServerRendering()`. `@uidotdev/usehooks` builds on this
  shape and its server snapshot throws "useLocalStorage is a client-only hook",
  which is the message a consumer would get instead of their page.
- Learned: the naive fix for the `useId` root collision breaks hydration. A
  module-level counter per `render()` depends on call order, and nothing forces
  the server and the client to mount their roots in the same sequence. React
  does not infer this either; it takes an explicit `identifierPrefix`. That is
  the shape to mirror, and noticing it before writing the counter is the whole
  value of reading `ownerPath()` first.
- Decided: phase order is the RSC tail, then non-Vite adoptability, then
  devtools, with class components deferred below all three. Seth's call.
  Devtools is Risk 3 and the only risk with no plan at all, but it needs a
  design pass before a plan can exist, which is why it is not first.
- Deferred: the pre-hydration form submit is a decision before it is work.
  Replaying means serializing a `FormData` from a script in the document, before
  any of our code runs, which is a different kind of artifact from anything this
  repository ships. Throwing visibly is a worse experience and a better
  diagnostic. Not settled.

## 2026-08-19 — Followup: what the five refused hooks look like when they compile

Phase 8 closed with five units on React and I recorded why each was refused,
which is only half an answer. Four of them have a shape that compiles, and I
checked each by compiling it and running it rather than reasoning about it.

**`usePrevious` compiles two ways, and both give React's trace.** The refused
version adjusts state during render. Two rewrites report `native` and produce
`1:undefined`, `2:1`, `3:2` across two clicks, which is what React's version
shows:

```js
// Effect shape: conservative, and the one to reach for.
function usePrevious(value) {
  const [previous, setPrevious] = useState(undefined);
  const seen = useRef(undefined);
  useEffect(() => {
    setPrevious(seen.current);
    seen.current = value;
  }, [value]);
  return { previous };
}

// Memo shape: closer to React's timing, no transient state between them.
function usePrevious(value) {
  const seen = useRef(undefined);
  const previous = useMemo(() => {
    const before = seen.current;
    seen.current = value;
    return before;
  }, [value]);
  return { previous };
}
```

- Learned: the memo shape is a trick React forbids and this runtime permits. In
  React a `useMemo` may be discarded and recomputed, so writing a ref inside one
  corrupts it; here a memoized derived binding recomputes only when its
  dependencies change. That said, I am recommending the effect shape, because
  the reasoning behind the memo one rests on a runtime property nothing asserts.
  If someone wants the memo shape, that property needs a test first.

**`useDebounceValue` needs its render-phase block moved into an Effect.** The
refused version compares a ref to the input during render and schedules a
debounced write. Wrapping exactly that block in `useEffect` with inferred
dependencies reports `native`:

```js
useEffect(() => {
  if (!eq(previousValueRef.current, unwrapped)) {
    update(unwrapped);
    previousValueRef.current = unwrapped;
  }
});
```

The manual ref comparison stays because the custom `equalityFn` is the whole
reason it exists; the graph's own change detection cannot use it. Scheduling
moves from render to commit, which for a debounced value is not observable.

**`useIsFirstRender` has no rewrite, and its use case has a direct expression.**
The hook returns a render count, and a compiled body runs once, so the answer is
always "first". What consumers actually want is to skip work on mount, and that
already compiles `native` and behaves:

```js
const mounted = useRef(false);
useEffect(() => {
  if (!mounted.current) { mounted.current = true; return; }
  log("changed:" + n);
}, [n]);
```

Mount produced nothing and two clicks produced two entries. So the migration is
not "port `useIsFirstRender`" but "inline the guard at the one Effect that
wanted it".

**`useRenderInfo` wants a different instrument.** It counts renders and logs the
time between them. There are no renders to count. The nearest true measurement
is `stats` from `react-fgr/runtime`, which is public and is what
`test/harness.ts` already uses through `measure()` to assert fine-grained
updates. Counting computations answers the question the hook was asked, but it
is a different number and should not be published under the same name.

**`useIntersectionObserver` is not ours to fix, and the fix is small anyway.**
Its refusal is `usehooks-ts` shipping ES2019, so `state.entry?.isIntersecting`
arrives as `var _a; (_a = state.entry) == null ? void 0 : _a.isIntersecting`.
The bare `var _a;` refuses as `uninitialized`. Compiled from the source form it
reports `native`. Two things would each close it, neither in the compiler: the
package raising its build target, or `compile-deps` preferring a modern entry
when a package ships more than one. `usehooks-ts` ships one.

- Deferred: none of these rewrites is in the repository. They belong upstream or
  in a consumer's own code, and writing them here would mean maintaining a fork
  of two hook libraries. What this entry is for is that the next person who hits
  one of these five does not have to rediscover the shape.
- Deferred: supporting `var x;` followed by an assignment-in-expression. It
  would close `useIntersectionObserver` and every other package shipping
  downleveled optional chaining, which is a large set. It is also matching a
  transpiler's output rather than a React shape, and I would want a second
  package hitting it before paying for it.
- Learned: four of the five refusals were reversible by the consumer, and the
  STATUS text said "refused by decision" without saying that. A refusal that has
  a known rewrite is a different fact from one that does not, and the diagnostic
  message is where that difference belongs. Not done here.

## 2026-08-19 — WP-6: the tail I filed as low value was the largest move

- Learned: a default in a destructuring of a reactive value was the single
  biggest win of Phase 8, and the plan called it "four unrelated causes, low
  value, only if the numbers justify it". `const { autoLock = true } = options`
  is how half of `usehooks-ts` reads an options object, and supporting it freed
  five units there and two in `@uidotdev`. The plan ranked it last because it
  ranked by diagnostic-code count, which is the mistake the plan itself was
  written to fix.
- Learned: `useIntersectionObserver` is blocked by `usehooks-ts`'s build target,
  not by a React shape. Its `state.entry?.isIntersecting` ships as
  `var _a; (_a = state.entry) == null ? void 0 : _a.isIntersecting`, and the
  bare `var _a;` refuses as `uninitialized`. I compiled the same hook written
  with `?.` and it reports native. Chasing it means matching esbuild's
  downlevel output, which is a different job from supporting React.
- Decided: stop at 30 of 32 and 36 of 39 rather than claim the target. Four
  units adjust state during render, which WP-5 decided will not be supported,
  and the fifth is the build-target one. Seth asked for 32 of 32; it is not
  reachable, and saying which two and why is worth more than a number.
- Learned: per-code counts overpredict throughout, because a unit carrying
  several codes does not compile when one is fixed. `reactive-statement` was on
  15 units and clearing it moved four. Every estimate in the plan was high for
  this reason except WP-3, whose three units carried exactly the two codes it
  fixed.
- Result across Phase 8: `usehooks-ts` 16 to 30 of 32, `@uidotdev/usehooks` 33
  of 45 to 36 of 39, 436 tests from 413. Risk 1 still stands for both — React
  ships the moment one export islands, so neither package yet gives a consumer a
  bundle without React.

## 2026-08-19 — WP-5: the old control-flow message was wrong about itself

- Learned: "must be expressed as a value or an early return of markup" was
  inaccurate twice. `earlyReturn` accepts a single-statement return of anything,
  not just markup. And `useRenderInfo` — which I had filed under render-phase
  state adjustment from its name — fails because its branch holds three
  statements, not because of what it returns. Reading the four remaining
  `control-flow` units one at a time is the only reason either was caught.
- Decided: two messages behind the one code, chosen by `writesUnitState` on the
  branch — a setter call, or a write to a `useRef` binding's `.current`. That
  detector puts `usePrevious`, `useIsFirstRender` and `useDebounceValue` on the
  will-not-be-supported message and leaves `useRenderInfo` on a corrected
  general one.
- Result: no unit moved, which is the intended outcome. Four units now say what
  is true about them instead of describing a shape the analyzer wanted.

## 2026-08-19 — WP-4: the guard reuses the latest-ref lowering, renamed

- Decided: `RefWriteBinding` becomes `RenderEffectBinding` and takes any
  statement. Both shapes want the same thing — a statement React re-runs every
  render, kept eager and re-run on change — and the old name described one
  caller rather than the mechanism. One binding kind, two callers, no new
  lowering.
- Learned: the divergence is narrower than "throws later". Mount is exact,
  because the effect sits at the guard's original position and runs before
  anything below it. On update the guard has no dependency edge to the bindings
  below it, so a derived value can recompute against the invalid argument first;
  if that recomputation throws, the boundary sees its error instead of the
  guard's. Both errors reach the same boundary and the subtree is torn down
  either way, which is why this is a README line and not a refusal.
- Result: `usehooks-ts` 23 to 24 of 32, `@uidotdev` 33 to 34 of 39. `useBoolean`
  and `useCounter` both compile.
- Deferred: no dependency edge from a guard to the bindings below it. It is the
  fix if a real case turns up where the wrong error wins, and it is a large
  mechanism for a difference nothing has yet demonstrated.

## 2026-08-19 — WP-3: a pre-pass on the block, not a new binding kind

- Decided: fold `let x = INIT; if (T) { x = V }` into `const x = T ? V : INIT`
  as a rewrite of the statement list before `analyzeBody` loops over it. Every
  alternative I considered added a binding kind and a lowering to carry state
  the fold makes unnecessary. Downstream analysis sees an ordinary derived const
  and needed no change at all.
- Learned: the destructuring default is the subtle part, and `??` is wrong for
  it. `let { level = 10 } = options` applies the default to `undefined` only, so
  an explicit `null` must stay `null`. The fold emits an explicit
  `=== undefined` conditional and reads the property twice; it is a property
  access inside a thunk, and there is no single-evaluation expression form that
  is also exact.
- Decided: the guards must be the whole story, or the fold does not happen. They
  follow the declaration immediately, neither test nor value may read the
  binding, and the write count over the entire unit must equal the guard count.
  Two of the five tests in `test/guarded-let.test.ts` exist for shapes that must
  keep refusing, because a fold that is too eager silently changes evaluation
  order and nothing downstream would notice.
- Result: `usehooks-ts` 20 to 23 of 32. `mutable-reactive` is gone, and
  `control-flow` fell 5 to 2 — the three units carried both codes, as the plan
  predicted, and this is the one estimate that came out exactly right.

## 2026-08-19 — WP-2: the lowering already existed, and the pattern was the only thing in the way

- Learned: nothing about the hook call needed new machinery. `declareHookCall`
  already lowers `const x = useThing(a)` with arguments crossing as accessors;
  the only reason a statement-position call could not use it was that it read
  `declarator.id` and every path branched on the binding shape. Making
  `HookBinding.pattern` nullable and passing the node separately was the change.
- Learned: my unit estimate was wrong in the safe direction. The plan predicted
  the 15 `reactive-statement` units, but a unit that carries several codes does
  not compile when one of them is fixed. `usehooks-ts` moved 16 to 20 of 32 and
  `reactive-statement` dropped from 10 to 1; the other six were already carrying
  `destructure-shape` or `control-flow` too. `@uidotdev` did not move at all —
  all five of its `reactive-statement` units were the subscribe functions WP-1
  had already reclassified.
- Decided: `declareHookStatement` reports "handled" only when the callee is a
  hook this module can name (declared here or imported). An unknown call in
  statement position falls through to the existing checks, so `console.log(n)`
  still refuses. The test holds that, because the tempting version of this
  change swallows every reactive statement.

## 2026-08-19 — WP-1: "calls a hook" was the wrong test, twice over

- Learned: React's rule (a function is a hook when it calls one) is necessary
  and not sufficient here. `function useDoubled(v) { return { doubled: v * 2 } }`
  calls nothing, and a compiled caller still hands it an accessor, so it has to
  be lowered to match the calling convention. Shipping that rule alone turned 17
  tests red, and the first failure was exactly that fixture in
  `test/compile.test.ts`.
- Learned: the repaired rule has to rest on positive evidence, not absence. My
  second attempt was "not called and not exported", which broke two more tests
  on fixtures that declare a hook and never use it — the harness re-exports
  every top-level name, so `export` is not in the source. A module that declares
  a `use*` function and does nothing with it says nothing about which it is. The
  rule that holds is: called anywhere means hook; only ever handed to a call as
  a bare argument means plain; neither signal means hook.
- Learned: `useHistoryStateReducer` in `@uidotdev/usehooks` is a reducer,
  `(state, action) => next`, handed to `useReducer`. I had grouped it under
  render-phase state adjustment in the plan from the name alone. The rule read
  the body and got it right, so Shape D is four units and not five. Six plain
  functions there, not the five the plan predicted.
- Decided: keep the plain outcome in the report rather than dropping it, as
  planned — and the two wrong rules above are the argument for it. Both would
  have silently removed real hooks from the denominator, and the report is where
  that shows.
- Result: `@uidotdev/usehooks` reads 33 of 39 compiled, 6 stayed on React, 6 not
  hooks. `usehooks-ts` is unchanged at 16 of 32; it has none of this shape.

## 2026-08-19 — Four decisions on the coverage plan, one of them reversed

Supersedes the "refusal of their own" decision in the entry below: the
render-phase-state units keep the `control-flow` code and get a message that
matches the shape the analyzer matched. One code with three messages beats a
fourth code a consumer can do nothing about.

- Learned: a throw from a render effect already reaches the same error boundary
  as a throw during setup. `test/semantics.test.ts:1045` asserts it, so the
  throwing-guard lowering needs no new mechanism. Mount is exact, since the
  effect is emitted at the guard's position and runs eagerly. Update diverges:
  the guard has no edge to the bindings below it, so a derived value can
  recompute against the invalid argument before the guard fires, and if that
  recomputation throws first the boundary sees a different error than React
  would. Documented as a divergence rather than refused — the subtree is being
  torn down either way, and the only thing at stake is which error wins.
- Decided: a non-hook becomes a fourth report outcome, `plain`, not a silent
  drop. `describeDependency` already argues against collapsing outcomes for
  `compat`, and the heuristic will eventually misclassify a real hook that only
  reads module state. A listed misclassification is visible; a dropped one reads
  as coverage. The last three surprises in this repository were all something
  disappearing quietly.
- Decided: `usehooks-ts` to 32 of 32, so the four-unit tail is required work.
  Risk 1 makes the intermediate numbers worthless — a consumer at 26 of 32 pays
  the same React bundle as one at 16 of 32.

## 2026-08-19 — The coverage report has been measuring the wrong thing

- Learned: five of the twelve `@uidotdev/usehooks` units that "stayed on React"
  are not hooks. `useLocalStorageSubscribe` and its four siblings are
  module-level arrows that take a callback, call `addEventListener`, and return
  an unsubscribe — the argument `useSyncExternalStore` takes. They are counted
  as units because the name matches `^use`. So the 33-of-45 figure this
  repository has quoted in three places is 33 of 40, and every percentage
  derived from it was pessimistic for a reason that has nothing to do with the
  compiler.
- Learned: diagnostic codes are not the unit of work. `control-flow` covers
  three unrelated source shapes — a throwing argument guard (`useBoolean`,
  `useCounter`), a `let` narrowed by a server check (`useWindowSize`,
  `useScreen`, `useReadLocalStorage`), and React's adjust-state-during-render
  idiom (`usePrevious`, `useIsFirstRender`). The middle one also reports
  `mutable-reactive`, on the same three units. Working code by code would have
  fixed each shape partially.
- Learned: the `reactive-statement` message is wrong about what it caught. Every
  one of the 15 units carrying it has a *hook call in statement position* —
  `useEventListener("mouseenter", h, ref)` — not a bare expression. The lowering
  for that call already exists; nothing binds its result, which is the entire
  difference. One cluster, and it is over half the remaining work.
- Decided: `usePrevious`, `useIsFirstRender`, `useRenderInfo`,
  `useHistoryStateReducer` and `useDebounceValue` get a refusal of their own
  rather than a coverage entry. They depend on a render being discarded and
  restarted, and two of them return a render count. The README already lists
  render-count dependence as a deliberate divergence, so the honest label costs
  nothing and stops the report implying work that should never be done.
- Decided: the plan is grouped by source shape
  (`reviews/plans/2026-08-19-compiler-coverage.md`) and the measurement is one
  command (`npx rfx compile-deps usehooks-ts @uidotdev/usehooks`). STATUS has
  gone stale on these numbers twice, both times by recording codes rather than
  re-running the report.
- Deferred: nothing implemented. The measurement and the shape grouping are the
  deliverable; no compiler change was made.

## 2026-08-18 — Phase 7: Rollup took the plugin as-is; esbuild took fifteen lines

- Learned: Rollup accepts the plugin object unchanged. It ignores `config`,
  `configEnvironment` and `enforce` rather than rejecting unknown properties, so
  no wrapper was needed at all — the first Rollup run compiled the module and
  failed only on extensionless relative imports, which is ordinary Rollup setup.
- Learned: the esbuild adapter is one `onLoad` handler calling the same
  `transform`, and returning `null` for a file the plugin does not claim so
  esbuild's own loader takes it. That null is the entire ownership handoff, and
  it is what an `unplugin` wrapper would generate.
- Decided: prove it under *two* bundlers. Vite builds with Rollup, so Rollup
  alone would have shown almost nothing about portability; esbuild shares none
  of that API surface.
- Learned: the TypeScript handoff is the real per-bundler work, as recorded.
  Neither bundler strips TS, and the compiler deliberately leaves it in for the
  toolchain — so the first Rollup attempt failed on `(globalThis as any)` in our
  own output *and* on a plain `.ts` module we never claimed. One esbuild
  transform after this plugin covers both.
- Learned: a bundle with several entry points is several chunks, and reading
  `output[0]` silently misses whichever component landed elsewhere. My assertion
  passed for one component and failed for another purely on chunking.
- Learned: `expect(code).not.toContain("createElement")` is the wrong assertion
  for a bundle — the runtime contains it for islands. The right one is positive:
  the markup appears as a hoisted `template("<nav class=…")`, which is the one
  thing a JSX transform never produces.

## 2026-08-18 — Phase 6: the map was empty because a comment said it would be

- Learned: `rewrite`'s deep clone passed `withoutLoc: true`, with a comment
  saying so *because* "lowering emits no source map". Turning on `sourceMaps`
  first produced a map where all 53 segments pointed at the component's
  declaration line — technically a map, practically useless. Only 2 of 94 nodes
  still carried a position after lowering. The comment was load-bearing in the
  wrong direction: it justified the very thing that made the feature impossible.
- Decided: keep positions only when a map is asked for. The original reasoning
  was sound on cost — a position object per cloned node — so it stays paid by
  builds that want it.
- Decided: the HMR pass mutates the lowered program instead of re-parsing the
  emitted code. Re-parsing discarded every position, so the dev server would
  have been the one place without a map, which is backwards. One generate now
  produces code and map together.
- Learned: Babel opens a source slot it never attributes anything to. It
  serializes as a leading `null` in `sources` — but it is a *hole*, not a null,
  so `sources.indexOf(null)` returns -1 and the obvious guard silently does
  nothing. Removing it means shifting each segment's source index down by one,
  and since that index is a delta only the first segment carrying one changes.
- Deferred then done: `rfx --source-maps`. The file path writes `<file>.map` and
  references it by *bare name*, because a map is read relative to the file that
  names it and an absolute path from this machine would not survive being moved.
  stdout has no file to name, so there the map is inlined as a data URI.
- Learned: a runtime stack string carries *generated* positions; the consumer
  applies the map. Puppeteer showed `Boom.tsx:12:15` and I nearly recorded the
  mapping as two lines off — decoding the served map showed line 12 resolving to
  9:4, exactly right. Assert on the decoded map, never on a raw stack.

## 2026-08-18 — Phase 5: waku needed the client registration, not the server one

- Learned: the phase text was stale before I wrote it. STATUS said waku "still
  ships an empty host", but a later journal entry the same day had already
  recorded the plugin-side server registration fixing exactly that. I wrote
  Phase 5 from the older entry without noticing the newer one superseded it.
  Reading the journal newest-first is the point of keeping it in that order.
- Learned: the half still broken was the mirror image. waku owns the *client*
  entry as well, so an application there has nowhere to import
  `react-fgr/runtime/hydrate`, and a bridged subtree handed server markup
  refused by name — the refusal working exactly as designed, and telling me what
  to do. A compiled module built for the browser now carries that import itself.
- Decided: gate it on `hydratable`. That flag already means "this application
  has a server side whose markup will need adopting", so it is the right signal,
  and a client-only build keeps carrying none of the hydration machinery.
- Verified in a browser against waku 1.0.0-beta.9: static markup carries the
  compiled subtree, the client adopts those nodes by identity, two clicks move
  the count 0 to 2, `__fgrSetups` stays 1, console clean. The harness lives in
  /tmp rather than the repo — it needs waku as a dependency and exists to answer
  one question.

## 2026-08-18 — Benchmark on a dispatch worker: two traps before a single sample

- Learned: an agent sandbox kills Chrome. Codex under `-s workspace-write`
  failed with `Failed to launch the browser process: Code: null`; the identical
  puppeteer launch outside its sandbox reported `Chrome/152.0.7977.42` straight
  away. `.claude/skills/bench-progress/SKILL.md` names this failure mode and I
  still walked into it. The benchmark has to run in its own tmux session, not
  inside the delegated agent.
- Learned: the driver needs a real git repository. `run.mjs` records `commit`
  and `dirty` in the manifest, so a right-sized context that strips `.git` fails
  at the first line — and the tempting fix (`git init` + a commit) would have
  written a fabricated sha into the archive. A `git bundle` of `main` is 1.0 MB,
  which is smaller than the tarball I sent instead; cloning it gives the true
  `34b35a6` and `dirty: false`.
- Learned: `bash -lc` on that worker resolves node 22 (homebrew) while a plain
  ssh command gets node 24 (asdf shim). `npm ci` ran under one and the benchmark
  under the other. Pin the PATH explicitly for anything launched through a login
  shell.
- Result: gate PASS, six operations significantly faster than React and none
  significantly slower, `select-row-10k` at 0.16x. Bundle 6.2 KB brotli against
  React's 51.7 KB — up from 5.9 KB at `d2412bf`, which is the hydration and
  Suspense work of the last two days.
- Deferred: no A/A control ran beside it, so this run's within-run comparisons
  lean on the earlier paired control rather than one of their own. Worth running
  `--aa` next to any run that is going to be quoted.

## 2026-08-18 — Phase 4: both "untested" cases were wrong, and silently

- Learned: an inline `"use server"` inside a compiled unit had its directive
  dropped. That is the worst available outcome — the framework reads the
  *emitted* module to decide what becomes a server reference, so a dropped
  directive means no server reference, no error from the framework, and a
  function that quietly runs in the browser instead. Refused by name now, which
  leaves the unit on React with the directive intact so React's own rule
  ("no `use server` inside a client module") is the thing that fires.
- Learned: STATUS said a `"use client"` re-export "has no local value to bridge,
  so it is reported as React's and islanded". It was not islanded. The raw
  compiled function went straight through the re-export, and React would have
  called it and been handed a DOM node. The premise was also wrong: a re-export
  *can* be bridged, by importing the binding first, which is what the compiler
  now does — gated on the sibling actually being compiled, since a React sibling
  needs no wrapper.
- Decided: `resolveLocalComponent` is threaded into `lowerModule`. Lowering
  previously had no way to ask what a sibling was, which is precisely why the
  re-export case had been described rather than handled.
- Method note: both of these were recorded as "claims rather than facts" and
  both took one probe each to disprove. Cheap checks against recorded claims are
  worth more than they look — this is the second time a STATUS line turned out
  to describe behaviour nobody had run.

## 2026-08-18 — Phase 3 closed: the last one was an ordering fault

- Learned: the residue was never about streaming or about the deferral. `insert`
  recognizes a host slot (`HOST_SLOT`) and mounts it directly; `materialize` did
  not. A boundary reaching a slot as a *value* — which is exactly what a
  root-level boundary does — was therefore given a generic anchor claimed at
  materialize time, and the host adopted that anchor as its `end` instead of
  making its own. The server writes `end` last, because content precedes it, so
  the two sides bound different comments:

      server DOM:      contentStart(c1)   <p>   contentEnd(c2)   marker(c3)
      client claims:   marker             contentStart          contentEnd

  Off by one, and the content slot's stash came back empty. `materialize` now
  positions a host slot with a fresh anchor and `drain` consumes the server's
  after the mount, which restores the order the server wrote.
- Learned: both orders were forced, which is what made the fix findable. The
  server cannot write `end` first and the client cannot claim it late, so the
  only free variable was *when the claim happens* — after the host's own
  comments. Writing the binding table out is what made that obvious; three
  earlier attempts had been guesses at the deferral.
- Learned: the catcher path is needed as well as the setup-throw path. Content
  that arrives as an accessor throws inside the slot's own run, so the boundary
  hears about it at `setCatcher` and not at `props.children()`. Without that the
  fallback still claimed, which is what the last mismatch in `examples/rsc` was.
- Decided: `examples/rsc` goes back to passing a promise across the seam, with
  the compiled boundary at the root. It is the shape Phase 2 had to abandon and
  the one that exercises all of this; it hydrates clean in dev and production.
- Method note: the reproduction was worth more than any single fix. Every
  attempt before I had `hydrate-streamed.test.ts` running in the fast suite was
  a guess, and two of them "passed" without rendering anything.

## 2026-08-18 — Phase 3: the deferral works; the streamed-swap path does not

- Learned: `comment()` never claimed — `doc.createComment("")` unconditionally.
  A boundary's own start and end markers were therefore never the server's, and
  every claim after them read a document the server had not written. This was
  the root cause under the symptom the phase was written from, and I found it
  only after building two fixes on top of the symptom.
- Decided: a deferring boundary does not need the frame *stack* preserved across
  its async retry, only the run of server nodes belonging to its own slot.
  `claiming(nodes, fn)` already rebuilds exactly that one frame, so the retry
  re-enters it. The first version tried to keep the whole stack alive and threw
  from the retry as an unhandled rejection.
- Learned: the extent has to come from the boundary. Taking "what is left in the
  frame" passes a standalone test and then claims a sibling's markup in a real
  tree; the end anchor the boundary already owns is the bound.
- Learned (twice, the same way): a test that reads the server's HTML back cannot
  tell you the client rendered. Two separate half-fixes *passed* because the
  server's markup already said what the assertion wanted. The test now settles
  the promise and then clicks — an update only a live client render can produce.
  Both earlier versions fail against that.
- Learned (the whole cause, finally): `insert` recognizes a host slot and mounts
  it directly; `materialize` does not. A boundary that reaches a slot as a
  *value* — which is exactly what a root-level one does — therefore gets a
  generic anchor claimed at materialize time, before the host runs, and the host
  then adopts that anchor as its `end` instead of creating its own. The two
  sides bind different comments:

      server DOM:      contentStart(c1)   <p>   contentEnd(c2)   marker(c3)
      client claims:   marker             contentStart          contentEnd
      binding:         marker<-c1         contentStart<-c2      contentEnd<-c3

  Off by one, so the content slot's stash is empty. Both orders are forced — the
  server must write `end` last because content precedes it, and the client must
  claim the marker first because `materialize` precedes the mount — so the fix
  is to delay the anchor's *claim* past the host's own comments. That reaches
  into how every host slot is anchored, which is why I stopped rather than
  landing it at the end of a long session.
- Deferred, with the suspect list cut down. The remaining failure is *not* the
  streaming swap: simulating React's `$RC`/`$RV` faithfully in
  `test/differential/hydrate-streamed.test.ts` reproduces the end state and the
  fixture passes — until the compiled component stops wrapping its boundary in
  an element. The trigger is a boundary that is the *root* of the bridged
  component. There the bridge adopts normally (container full, `hydrating` true
  underneath) but the content slot's stash comes back empty: `marker()` never
  lifted the server's `<p>` under the end anchor, so there is nothing to defer
  and nothing to claim. Next look belongs at how a boundary's three comments
  claim when nothing surrounds them, not at the deferral machinery.
- Learned the hard way, again: I kept editing while the picture was still
  incomplete — added a catcher hook on a hunch, and two tests that had been
  passing went red. Reverted to the last verified commit and kept only the
  reproduction. The instrumentation was worth more than any of the edits.

## 2026-08-18 — Phase 2: streaming was half-there, and the half that was not is hydration

- Learned: half of "streaming: not started" was already false. A compiled
  subtree with no boundary of its own has always streamed — its thenable
  propagates out of the server renderer and React suspends on it. A ten-line
  probe showed React's exact protocol (`<!--$?-->`, `<template id="B:0">`, the
  content in a later chunk) before I wrote anything. What did not stream was a
  compiled `Suspense`, which caught the thenable and emitted a fallback nothing
  could reveal.
- Decided: the bridge suspends *outward* rather than making a boundary of its
  own. I built the self-made boundary first — `<Suspense fallback={thisPass}>`
  around a component that re-renders once the thenables settle — and it streamed
  correctly and broke hydration, because React matches the element tree and the
  client cannot know whether a given subtree waited. Wrapping unconditionally to
  make both sides agree broke `bridge-server` instead. Suspending adds no
  structure, so the trees stay identical; the cost is that the browser sees
  React's fallback, not the compiled one.
- Learned: `use` is the only hook callable in a loop, which is what resolves a
  *chain* of thenables — a second wave only exists once the first has settled.
  Asserted in `test/differential/stream.test.ts` rather than assumed.
- Learned (the real find): a compiled `Suspense` cannot hydrate against settled
  server markup. Two defects behind one error message. The claim cursor was left
  advanced by a discarded first render — fixed with `Claims.checkpoint`. Under
  that sits an open one: when the server streamed content but the client's
  promise is still pending, the boundary renders its fallback and claims it
  against the server's content. React defers hydrating a boundary in that
  position; this runtime claims eagerly. Recorded as Phase 3 rather than worked
  around.
- Decided: `examples/rsc` uses an async Server Component and passes *resolved*
  props across the seam. Not to dodge the defect — that is the canonical RSC
  shape, and a promise crossing the boundary is what drags the unfixed case in.
  The example streams either way: shell at 0 ms, recommendation at ~120 ms, dev
  and production alike.
- Learned: `PickPanel` remounts per category, like `AddToCart` per page, because
  the async Server Component above it re-runs. Kept out of the persistent-setups
  set for the same reason — an assertion that accepted growth everywhere would
  assert nothing.

## 2026-08-18 — Phase 1c: hook parameters, and Phase 1 closed

- Learned: the shape that mattered was not "a default value". 13 of the 16
  `hook-params` refusals in usehooks-ts are one idiom —
  `useMediaQuery(query, { defaultValue = false, initializeWithValue = true } = {})`:
  an options object, destructured, with a default per field *and* one for the
  object. Counting the shapes before writing anything is what stopped me
  building the easy 3-unit case and calling it done.
- Learned: the whole-object default (`= {}`) needs no code of its own. Reading a
  field of an absent object yields undefined, which is exactly what each field's
  own default already answers. Worth knowing before writing a binding for it.
- Decided: `prop(accessor, fallback)` is reused verbatim from the component
  path. The rule is the same one — apply the default when the *value* is
  undefined — and it has to be re-checked per read, because a hook argument can
  change without the hook running again. A version resolving defaults at setup
  passes every compile-time assertion and is wrong at run time, which is why
  `test/hook-params.test.ts` sets a value and then clears it back to undefined.
- Learned: the fixture in `test/compile-deps.test.ts` existed *to be* a
  `hook-params` bailout, so fixing the feature broke it. Replaced its bailout
  with a rest element (`{ ...options }`), which genuinely has no accessor form —
  the test keeps its meaning instead of losing its negative case.
- Result: usehooks-ts 7 of 32 -> 16, @uidotdev/usehooks 26 of 45 -> 33,
  `hook-params` gone from both. Phase 1 closed.
- Deferred: fixing this uncovered diagnostics that `hook-params` had been
  erroring in front of — `destructure-shape` (6) and `mutable-reactive` (3) in
  usehooks-ts, `control-flow` (6) in @uidotdev. Second time the report has named
  its own successor; recorded in STATUS.md rather than guessed at.

## 2026-08-18 — Phase 1b: the latest-ref write is a render effect

- Decided: `ref.current = <reactive>` in setup lowers to `effectOwned`, not a
  commit-phase effect. React runs that assignment during render, so anything
  reading the ref in the same commit must already see the new value; a passive
  or layout effect would land after that read. `effectOwned` is eager at
  creation and re-runs on change, which is the same guarantee reached without
  renders.
- Decided: only `someRef.current = …` with a plain `=` on a name that came from
  `useRef` counts. `+=` is not a re-runnable write and any other property is not
  the idiom; both keep bailing. Asserted, because the tempting generalization
  here silently re-runs arbitrary assignments on every dependency change.
- Learned: the useful test is not that it compiles. `useUnmount` exists so a
  mount-only cleanup reaches the *newest* callback, so `test/latest-ref.test.ts`
  asserts that a ref read inside a `[]` effect sees a value written after mount,
  and that a read between two changes sees each one.
- usehooks-ts 11 of 32 -> 12, `reactive-statement` 12 -> 10. Smaller than (a),
  as expected: the remaining 10 are other shapes, not this one.

## 2026-08-18 — Phase 1a: a module-level alias is still the hook it names

- Learned: `reactive-statement` is two idioms, not one, and STATUS.md described
  only the first. (a) A module-level alias of an effect hook —
  `useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect :
  useEffect` — which `hookNameOf` never resolved, so the call was an
  unrecognized bare statement. (b) `ref.current = reactiveValue` written during
  setup, the latest-ref pattern, which needs to become a derived effect. Only
  (a) is done. usehooks-ts: 7 of 32 units compiled -> 11, `reactive-statement`
  19 -> 12; the rest of that 12 is mostly (b).
- Decided: an alias whose branches name different hooks binds to the *earliest*,
  and says so. That is the branch a browser evaluates for the `typeof window`
  idiom and the one that measure-before-paint code depends on, but it is a
  choice rather than a deduction — so the unit compiles `compat` with an
  `effect-alias` warning naming the timing, and `test/effect-alias.test.ts`
  exists because something has to test a stated semantic.
- Decided: resolve only when *every* branch is an effect hook. An alias of
  `useMemo`, or of a local function, stays unknown. Guessing there would move
  real work into a commit phase silently.
- Learned: `compat` was being counted as "stayed on React". `describeDependency`
  split on `mode !== "native"`, so the four newly-compiled units read as
  failures and the warning that is the entire point of the mode was invisible.
  The vendored manifest had always included them. Three outcomes now.
- Learned: the alias declaration survived lowering. Every call site became
  `layoutEffect(...)`, but `const useIso = ...` stayed and kept `import {
  useEffect, useLayoutEffect } from "react"` alive — pulling React into a module
  with no island, which is the boundary this project exists to hold. Pruned now.
  The first attempt dropped any unused inert declarator; narrowed to names the
  analyzer recorded as aliases, because a member expression on the right can run
  a getter and general DCE is not worth that for one statement shape.

## 2026-08-18 — The realm is a build fact; the 95 ms was never there

- Learned: the "95 ms LCP render delay" was trace overhead, and the control is
  the only thing that could have shown it. Serving the storefront's own server
  HTML with every script stripped — zero JavaScript — paints at 40 ms; the real
  page paints at 40 ms too. At 4x CPU the gap is 4 ms and at 6x it is 36 ms, and
  what appears there is the 243 kB React + RSC client, not the 9.85 kB compiled
  chunk. Recorded in STATUS.md so nobody re-opens it. I was one measurement away
  from spending a day inside hydration looking for time that did not exist.
- Decided: `typeof document === "undefined"` is kept, but it is no longer the
  answer. It is *sufficient* evidence of a server and never necessary, and the
  necessary-condition reading is what produced a silent empty `<fgr-children>`
  host wherever a server had a DOM loaded. The build knows which realm it is
  compiling for, so it now says so: `declareServerEnvironment()`, injected by
  `withServerRegistration` alongside the server entry import, into server
  environments only. A guess replaced by a declaration, not by a better guess.
- Learned: the fix is provable by deletion. `test/rsc.test.ts` needed
  `@vitest-environment node` purely to keep happy-dom from faking a `document`
  during the in-process ssr render. It now passes under happy-dom, so the pragma
  is inverted rather than removed — the hostile environment is the regression
  guard, and the header says why. `test/differential/server-environment.test.ts`
  asserts the same thing directly, including the empty-host shape *before* the
  declaration, so the regression is written down rather than described.
- Decided: `declareServerEnvironment` is one-way, with no un-declare. A setter
  taking a boolean would exist only for test convenience, and the fact it
  records is not one that changes during a process's life. The one test that
  needs both states gets them by ordering, in its own file.
- Deferred: `dist/ssr/index.js` does not contain the string
  `declareServerEnvironment` after bundling, so name-based greps do not verify
  this. Checked functionally instead (production HTML carries the compiled
  subtrees). A build-output assertion would need to test behaviour, not text.

## 2026-08-18 — The RSC example became a storefront, and found three things

- Learned: `test/rsc.test.ts` must run under `@vitest-environment node`. The ssr
  environment executes in the vitest process, and the bridge decides it is
  server-rendering by the *absence* of `document` — so happy-dom's fake one left
  every compiled subtree an empty `<fgr-children>` host, the exact hole the
  example exists to disprove. This is not only a test detail: any framework that
  server-renders in a realm where something has defined `document` gets the same
  silent hole. The condition deserves a better signal than a global.
- Learned: instrumentation is enough to bail a component out. `setupRan(`x:${id}`)`
  reads a reactive prop from a bare expression statement, so `AddToCart`
  compiled to `bailout` with a `reactive-statement` diagnostic — correct, and
  the only thing that said so was the warning. A stray console line costs a
  component silently if nobody reads the log.
- Learned: `AddToCart`'s setup count *should* climb across pages, and an
  assertion that accepted growth everywhere would have been worth nothing. Each
  page shows different products, so those are real mounts. The test asserts
  `Cart`/`CategoryTabs`/`Pager` at exactly 1 and leaves `AddToCart` out of that
  set deliberately.
- Learned: `@vitejs/plugin-rsc` auto-injects `loadCss()` for any Server
  Component importing CSS, which emits a render-blocking `<link>`. For the
  example's 3.5 kB sheet that is one round trip in front of first paint —
  measured at 460 ms FCP under 150 ms RTT / 1.6 Mbps / 4x CPU, and 252 ms once
  imported with `?inline` and rendered as `<style>` in `<head>`. Unthrottled the
  same request scores 0 ms savings, which is why the localhost trace disagreed
  with Lighthouse until the throttling matched.
- Decided: pagination is the server's. The browser is sent one page of the
  catalog, never the catalog plus instructions for slicing it — which is what
  makes `server-only` on `data/catalog.ts` mean something, and gives the cart a
  fourth kind of RSC re-render to survive.
- Deferred: LCP's remaining ~95 ms is all "element render delay" on an `<h1>`
  already present in the server HTML — TTFB is 2 ms, so it is main-thread work,
  not network. Not investigated. It is the only real number left in the example
  and the first place to look at hydration and bridge-mount cost.

## 2026-08-18 — compile-deps: the plumbing was easy, the coverage is not

- Learned: `rfx compile-deps` works on what packages actually ship. A
  transpiled ESM bundle parses and compiles fine; no package source is needed.
  The doubt going in was whether dist code would be readable at all, and for
  hook libraries it plainly is.
- Learned: the numbers are the real result. `usehooks-ts` compiles 7 of 32
  units, `@uidotdev/usehooks` 26 of 45. Two diagnostics are nearly all of the
  remainder: `hook-params`, from a default value (`options = {}`) or a
  destructured object parameter, and `reactive-statement`, from a locally
  aliased effect hook — `const useIsomorphicLayoutEffect = typeof window !==
  "undefined" ? useLayoutEffect : useEffect` is the idiom, and the call then
  reads as a bare expression statement. Neither is exotic; both are how hook
  libraries are written.
- Decided: the redirect is per importer, not per build. A compiled hook takes
  and returns accessors, so React code in the same application must keep
  resolving the package it always did. The `react-fgr` export condition cannot
  say this — a condition is a property of the graph, not of who is asking — so
  the plugin does it in `resolveId` against `isCompiled(importer)`. This is a
  real difference from WP-B, where a package shipping its own compiled build is
  resolved compiled for everyone.
- Decided: a vendored module's bare imports resolve from where the *package* is
  installed, not from the directory we invented. Under npm's hoisting the two
  agree and nothing would have shown the difference; under pnpm they do not.
  The specifiers the compiler injected are the stated exception.
- Decided: a package with any fatal diagnostic is not written at all. A partial
  write resolves for compiled importers and fails at run time, which is worse
  than the React package it replaced.
- Learned (test harness): a vendored build has to live inside the project root
  for a test to `import()` it. Outside it, Vite refuses to serve the file
  (`Failed to load url … Does the file exist?`, which it does); inside
  `node_modules`, vitest externalizes it and Node then cannot resolve the
  runtime's `.js`-suffixed TypeScript specifiers. `.rfx-tmp-*` at the root is
  the one place that works, hence the .gitignore entry.
- Deferred: subpath imports (`pkg/sub`) are not vendored. They resolve to the
  installed package and island, which is consistent — the manifest key is
  absent — but it does mean a package that publishes through subpaths gets
  nothing from this.

## 2026-08-18 — `"use client"` is the seam, and only in an RSC build

- Learned: the directive cannot be read as a boundary unconditionally. A plain
  client build may carry `"use client"` in a file for a sibling app or out of
  habit, and bridging its exports there would change the shape of a graph that
  has no server side at all. The plugin turns it on exactly when some
  environment resolves with the `react-server` condition — React's own name for
  that graph, so it holds for any RSC integration and not just
  `@vitejs/plugin-rsc`'s environment naming.
- Learned: `componentModesOf` has to read the exports *before* `lowerModule`
  runs. Lowering republishes them through bridges, so the statement shapes it
  matches on are gone by the time it would otherwise be called.
- Learned: the raw compiled function keeps its own name and stays in scope, so
  the seam is the export and not every reference — a compiled component in the
  same module still calls its compiled sibling directly.
- Decided: `configEnvironment` replaces the `config`/`configResolved` pair. An
  RSC build is several graphs at once and the plugin belongs to only some of
  them; a single `config` hook cannot say that. `consumer` is not always
  resolved when the hook runs, hence the fall back to the environment name.
- Decided: the plugin sets `resolve.dedupe` rather than documenting it. It is
  our requirement — the bridge reads React's dispatcher — not the application's
  taste, and the failure it prevents names neither React nor the cause.
- Deferred: `"use server"` declared inside a compiled module (plain async
  functions work through `useActionState`; the directive-in-a-compiled-module
  case is untested), and a compiled module that re-exports a component across
  the boundary — a re-export has no local value to bridge, so it is reported as
  React's and islanded by a compiled importer.

## 2026-08-18 — Plugin-side server registration; both RSC harnesses work

- Learned: injecting the registration from `src/vite.ts` makes waku work with
  no edit to its entries at all — `dist/public/index.html` now carries
  `id="fgr-counter"` where it previously shipped an empty host. The
  `@vitejs/plugin-rsc` app works with its manual imports *removed*, so the
  plugin genuinely replaces the app-level step rather than duplicating it.
- Learned: the injected import must go *after* a leading `"use client"`. An
  import above it stops the directive being the first statement, and the module
  silently joins the server graph instead of becoming a client reference —
  covered by "keeps a leading directive first" in `test/package-manifest.test.ts`.
- Decided: import the island renderer (`react-dom/server`, heavy) only for a
  module whose report contains a bailout, rather than into every compiled server
  module.
- Supersedes the previous entry's decision item: that fix is now done. The two
  deferred items there stand — automatic `"use client"` bridging, and whether the
  plugin should set `resolve.dedupe`.

## 2026-08-18 — RSC harnesses: @vitejs/plugin-rsc and waku

- Learned: both compose with react-fgr at the bundler level. In
  `@vitejs/plugin-rsc`, a compiled `"use client"` module becomes
  `registerClientReference(...)` exactly as the plugin's own client component
  does, and no compiled code reaches the `rsc` build. The RSC boundary was never
  the hard part.
- Learned: both frameworks fail identically without `resolve.dedupe:
  ['react','react-dom']` — `Cannot read properties of null (reading
  'useSyncExternalStore')` inside `Bridged`, because two React copies land in
  the server bundle and ours reads the one whose dispatcher is null. Reproducing
  in both is what showed this is our requirement rather than a framework quirk.
  A first look blamed a `react-server`-condition build; that was our own island
  refusal message matching the grep, not evidence.
- Learned: server rendering needs *two* registrations, and nothing says so.
  `react-fgr/runtime/react-server` registers the island renderer;
  `react-fgr/server` registers the bridge renderer. With only the first, a
  bridged subtree serializes as an empty `<fgr-children>` host — a silent hole,
  not an error.
- Learned: that is the whole difference between the two harnesses.
  `@vitejs/plugin-rsc` lets the app own `entry.ssr.tsx`, so both imports are
  possible and the full chain works — verified in a browser: server HTML
  `fgr: 0`, two clicks give `fgr: 2`, no hydration errors. waku owns its SSR
  entry, so there is nowhere to register, and its `index.html` ships the empty
  host.
- Decided: the fix belongs in `src/vite.ts` — inject the server registrations
  into the server environments rather than requiring an app-level import.
  Rejected documenting the two imports as a requirement: it cannot work at all
  on a framework that owns its entries, and a silent empty host is the worst
  failure shape available.
- Deferred: automatic `"use client"` bridging, so a compiled module need not
  hand-write `export const X = bridge(Impl)`. The probes used the manual bridge
  and it worked, so this is ergonomics rather than capability.
- Deferred: React dedupe is currently the integrating app's job. Worth checking
  whether the Vite plugin should set it, since both harnesses needed it.

## 2026-08-18 — Journal established

- Decided: keep a per-repository journal instead of relying on commit messages
  and `reviews/STATUS.md`. STATUS.md records what is proven; this file records
  the reasoning, dead ends, and deferred work that otherwise leaves no trace.
