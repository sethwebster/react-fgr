# Verdict

Status: **promising, with linker limits still to resolve before shipping**.

All automatic behavior in this branch is gated by
`experimentalTransparentIntegration: true`; existing plugin behavior remains
the default.

This branch is an executable spike. Do not merge its transform-time `claimed`
set as the production linker.

The prototype establishes that the three manual changes from the first 8-ball
integration are not fundamental requirements:

1. A React importer can be linked to `bridge()` in generated code while its
   source continues to import and render the original component name.
2. Relative components and custom hooks used by a selected root can join the
   fine-grained compilation closure on demand.
3. An accessor-backed object spread can publish live per-field accessors, so a
   typed hook may keep returning `{ ...state, ...explicitFields }`.
4. With react-fgr's pre-transform first, the ordinary React Vite plugin accepts
   the already-lowered module; a paired `exclude` was not needed in either this
   fixture or the 8-ball trial.

## 8-ball evidence

A disposable copy of `~/Development/8-ball` used source-identical `App.tsx` and
`useOracle.ts` files (matching SHA-256 hashes), selected only `Overlay.tsx`, and
kept a plain `react()` plugin with no exclusion. The production build reported
an automatic `Overlay` adapter plus native `Overlay`, `useOracle`, and
`useOracleSlice` units.

In a development browser under the app's existing Strict Mode root there was
one overlay and one fine-grained host. Controlled typing, mute, submit, store
settlement, and ledger insertion worked; the overlay and input retained DOM
identity throughout, and the React parent/compiled child seam did not duplicate.
There were no page or network failures. The app's existing Three clock warning
and production chunk-size warning remained.

The importer adapter is intentionally narrow. Before treating this as a product
interface, the linker needs a whole-graph ownership model for shared hooks,
shared components, barrel/re-export paths, aliases, namespace imports, dynamic
imports, syntax handled by the consumer's other transforms, and HMR. A selected
module also owns all of its component and hook declarations today, so an
otherwise-unused export with a React caller is still a shared-ownership case.
Those are graph questions, not reasons to expose the compiled calling convention
to application source.

In particular, production ownership must be per exported symbol and final ABI,
not merely per file. A module may contain a native component beside a bailout,
class, `forwardRef`, plain value, or shared React hook; only an import edge whose
target actually has the compiled ABI may receive a React adapter or a direct
compiled call.

Object spread support currently requires an accessor-backed object and assumes
its enumerable key set is stable after hook setup. Reactive spreads must precede
explicit fields so an unknown key overlap cannot change a field's calling
convention. That matches ordinary typed store snapshots, including 8-ball's
`OracleState`, but dynamic dictionary hooks need a different protocol or a safe
bailout.

## Recommended production shape

Use a two-phase Vite integration:

1. Survey the resolved Vite module graph and record every relevant export as
   React ABI, compiled component ABI, compiled hook ABI, or plain value.
2. Solve ownership from the selected roots before transforming any importer.
   Shared hooks must either remain React hooks behind an island, receive a true
   dual emission, or produce an explicit diagnostic.
3. Lower owned modules, then adapt each React-to-compiled import edge from the
   completed table. Compiled-to-React edges become islands; same-ABI edges stay
   direct.

That makes the compiled calling convention a private Implementation detail
behind one graph-aware Adapter. `bridge()` remains an escape hatch, not an
authoring requirement.
