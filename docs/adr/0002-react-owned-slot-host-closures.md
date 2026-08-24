# Keep slot-bearing host closures React-owned

Status: Accepted for Phase 3 feasibility. Production lowering and runtime integration remain Phases 4–6.

## Context

A compiled parent may choose where an opaque React value appears. The current server bridge renders that value in a detached `renderToString` pass, which cannot render an RSC subtree and caused #58. A client portal can preserve the ambient React tree after mount, but React cannot server-render a portal or hydrate server children directly into a new portal without replacing them.

The crossing must preserve author DOM structure, context, keys, refs, hydration identity, and one host-node mutation owner. It cannot move the whole component to React merely because one value is React-renderable.

## Decision

The smallest slot-bearing host closure is React-owned. Compiled execution may retain the closure's state and computation, but it publishes only committed snapshots through a public external-store contract. React renders the exact author host topology and opaque child in the outer tree on the server, during hydration, and on later updates.

The ownership-plan edge strategy is `react-owned-slot`. It does not imply React ownership for the enclosing component or unrelated declarations. Inside the closure:

- React alone creates, moves, updates, and removes host nodes.
- Compiled execution never mutates those nodes; it publishes plain committed values.
- The server representation is ordinary public React elements in the outer render.
- Hydration keeps the same React topology and adopts the server nodes.
- A compiled local update may notify the closure, but it does not rerun compiled parent setup.

`test/react-slot-feasibility.test.ts` is the executable Phase 3 spike. It uses the real fine-grained signal/effect runtime for computation and React's public `useSyncExternalStore`, server render, and hydration APIs for the closure. It compares a React control, moves a keyed opaque child, and records ownership counters.

## Consequences

React performs DOM work inside the narrow closure, so that region does not receive fine-grained DOM mutation. Computation outside and behind the published snapshot remains compiled. This is a localized ownership transfer, not a component or module bailout.

Phase 4 may use the closure to expose a real React context provider at a compiled-provider → React-consumer edge. Phase 6 may use it for opaque RSC slots, but must still specify representation generation, streaming, later Flight payloads, and production hydration handoff. The Phase 3 spike does not claim those capabilities.

## Rejected alternatives

- Detached or nested React rendering: loses Flight/ambient render context and caused #58.
- A nested React root: severs context and creates a second scheduler/lifecycle owner.
- Server raw-HTML fragments around a React child: public React has no wrapper-free raw-HTML child primitive, so this changes or invalidates author DOM structure.
- Server inline child followed by a client portal: React does not hydrate the inline fiber into a portal; replacing it loses server node identity.
- Whole-component React fallback: preserves behavior by hiding the unsupported value edge and abandons unrelated compiled work.
