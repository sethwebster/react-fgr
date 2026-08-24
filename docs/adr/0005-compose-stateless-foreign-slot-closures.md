# Compose stateless foreign slot closures in the outer React tree

Status: Accepted for the Phase 6A/6B all-foreign closure. Mixed compiled-DOM slot closures, later Flight payloads, and the cumulative Phase 0B gate remain open in #75.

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

Field update (2026-08-24): the audit records `b17b4be` clearing both mixed client provider-context errors. The committed `e51c563` corpus artifact materializes the host-spread prompt child after hydration and completes the ordered weather turn without either error. The all-foreign chain and client handoff remain live. The prompt is still absent from server HTML, so mixed server composition remains open under #75; the next client diagnostics are separately tracked by #80 and #81.

## Limits

This is not the general mixed-DOM slot solution. A component with compiled host elements, sibling child topology, conditional/match topology, state, effects, other bindings, or a transformed child keeps the existing bridge path. A bare props-object parameter without an actual JSX spread is not a child carrier, and a spread whose `children` may be overridden does not count. Phase 6C/6D still need the host-closure split, streaming/reveal/error proof, and later Flight-payload identity rather than broadening this marker or falling back the component.
