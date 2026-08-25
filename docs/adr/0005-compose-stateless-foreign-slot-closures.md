# Compose stateless foreign slot closures in the outer React tree

Status: Accepted for the Phase 6A all-foreign closure. ADR 0002 now owns mixed compiled-DOM projection; later Flight payloads and the cumulative Phase 0B gate remain open in #75.

## Context

#58 is a compiled client provider wrapper near the App Router root. The bridge passed its RSC children into `createBridgeState.childHost`, which invoked a detached synchronous `react-dom/server` render. That pass had no Flight context and emitted an empty slot.

The wrapper's compiled view is already entirely one foreign React subtree (Radix Provider) and has no state, effects, or local bindings. Building compiled DOM only to portal/string-render the same React subtree creates a false ownership boundary.

## Decision

Analysis marks a component `outerComposable` only when:

- its whole stable view is one linear bare-package foreign React descriptor chain (not a local class or sibling island);
- it has no bindings or effects;
- its view lowers directly to a descriptor (or stable fragment), not a conditional/match thunk;
- every wrapper has at most one child: another foreign descriptor or the exact incoming `children` value;
- it has no explicit `children=` prop, transformed/defaulted child, JSX/render prop, or compiled host node;
- it proves that incoming children reach the leaf through a rest/whole-props JSX spread, or through a direct `{children}`/`{props.children}` child expression, with no later unknown spread that can override them; and
- it already reports `compat` through the foreign-component warning.

Lowering publishes the fact on the raw function with `Symbol.for("react-fgr.outer-composable")`. A React bridge seeing that fact calls the raw descriptor factory with accessor-shaped current props. The runtime follows the proven descriptor tree and marks its forwarded opaque child, so every foreign wrapper composes in one React tree. The bridge returns that React tree directly, wrapped only in any visible compiled contexts.

Server render, hydration, and later child updates therefore use the same outer React fiber tree. There is no `fgr-children`, `fgr-slot`, portal, nested root, or detached render for this closure. React owns every host node in the closure. Compiled callers still use the raw descriptor path, and unrelated declarations retain their modes.

## Evidence

`test/differential/bridge-server.test.ts` covers both a single foreign Provider and a compound Root → Portal → Content → Item chain. It proves nested context, server HTML, zero hydration recovery, server child identity, event liveness, and retained identity after update, with no FGR host or slot. Defaulted, overridden, multi-sibling, fragment-only, unknown-spread, conditional, explicit-prop, local, sibling-island, and mixed-DOM children pin the refusal boundary.

At the `f3cd8ea` evidence checkpoint, the clean, provenance-bound real chatbot arm at `e63c6dc` advanced from #58's empty SSR to the previously frozen PromptInput context failure: the server response was non-empty and slot-free, and the browser's frozen error changed from the inline-script warning to one uncaught `attachments.files` exception before input mount. Git history preserves that package, installed-artifact, server-structure, and browser record; the current corpus supersedes its active-candidate slot.

At the `3d41cd2` checkpoint, the direct-hook role failure was gone and the all-foreign chain remained correct. Mixed compiled bridges still portaled React children from outside provider closures, so the corpus then froze the exact PromptInput and AlertDialog context errors.

Field update (2026-08-25): the audit records `b17b4be` clearing both mixed client provider-context errors. Immutable `c744187` corpus evidence includes the host-spread prompt child in server HTML, finds an interactive input at the first query after settled navigation, and completes the ordered weather turn without either error. It does not claim field DOM identity; minimized bridge/RSC tests carry that proof. The next client diagnostics remain #80 and #81.

## Limits

This marker remains limited to a stable all-foreign chain. Mixed host elements, sibling and conditional topology, state, effects, and other bindings use ADR 0002's separate object-DOM projection marker rather than broadening `outerComposable`. A bare props-object parameter without an actual child flow is not a carrier. ADR 0002 carries the completed streaming/reveal/error, later Flight-payload identity, and immutable consumer proof.
