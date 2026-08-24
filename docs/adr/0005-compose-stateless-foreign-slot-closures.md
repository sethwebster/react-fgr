# Compose stateless foreign slot closures in the outer React tree

Status: Accepted as the Phase 6A vertical slice. Mixed compiled-DOM slot closures, later Flight payloads, and the field consumer remain open in #75/#58.

## Context

#58 is a compiled client provider wrapper near the App Router root. The bridge passed its RSC children into `createBridgeState.childHost`, which invoked a detached synchronous `react-dom/server` render. That pass had no Flight context and emitted an empty slot.

The wrapper's compiled view is already entirely one foreign React subtree (Radix Provider) and has no state, effects, or local bindings. Building compiled DOM only to portal/string-render the same React subtree creates a false ownership boundary.

## Decision

Analysis marks a component `outerComposable` only when:

- its whole view is a bare-package foreign React component/branch (not a local class or sibling island);
- it has no bindings or effects;
- its view lowers directly to a descriptor (or stable fragment), not a conditional/match thunk;
- its foreign descriptor has no explicit `children`, child/view subtree, or JSX/render props;
- it forwards incoming children through a proven rest/whole-props JSX spread; and
- it already reports `compat` through the foreign-component warning.

Lowering publishes the fact on the raw function with `Symbol.for("react-fgr.outer-composable")`. A React bridge seeing that fact calls the raw descriptor factory with accessor-shaped current props. The opaque `children` accessor is marked foreign, so the foreign descriptor composes the actual React child. The bridge returns that React tree directly, wrapped only in any visible compiled contexts.

Server render, hydration, and later child updates therefore use the same outer React fiber tree. There is no `fgr-children`, `fgr-slot`, portal, nested root, or detached render for this closure. React owns every host node in the closure. Compiled callers still use the raw descriptor path, and unrelated declarations retain their modes.

## Evidence

`test/differential/bridge-server.test.ts` compiles a foreign Provider wrapper, passes an opaque stateful child, and proves provider context, server HTML, zero hydration recovery, server child identity, event liveness, and retained identity after update. The compiler emits `react-owned-slot` and `outer-composable` explicitly.

## Limits

This is not the general mixed-DOM slot solution. A component with compiled host elements, conditional/match topology, explicit `children` or other child/view expressions under the foreign root, state, effects, or other bindings keeps the existing bridge path. A bare props-object parameter without an actual JSX spread is not a child carrier. Such a child can still require detached rendering and remains unsupported for opaque/RSC values. Phase 6B–6D must split a React-owned host closure from compiled computation rather than extending this marker or falling back the component.

The active chatbot arm has not yet been rerun against this uncommitted slice, so #58 stays open until the field result and Phase 0B evidence change reproducibly.
