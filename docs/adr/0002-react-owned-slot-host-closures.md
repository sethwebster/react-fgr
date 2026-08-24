# Keep slot-bearing host closures React-owned

Status: Accepted. Phase 6C implements the mixed-slot client path. Mixed server composition and streaming remain open.

## Context

A compiled parent may choose where an opaque React value appears. The current server bridge renders that value in a detached `renderToString` pass, which cannot render an RSC subtree and caused #58. A client portal can preserve the ambient React tree after mount, but React cannot server-render a portal or hydrate server children directly into a new portal without replacing them.

The crossing must preserve author DOM structure, context, keys, refs, hydration identity, and one host-node mutation owner. It cannot move the whole component to React merely because one value is React-renderable.

## Decision

The smallest slot-bearing host closure is React-owned. Compiled execution may retain the closure's state and computation, but it publishes only committed snapshots through a public external-store contract. React renders the exact author host topology and opaque child in the outer tree on the server, during hydration, and on later updates.

For the Phase 6C client path, `bridge()` does not create the child portal from the bridge fiber before compiled placement. The child host first resolves under its actual compiled owner and nearest React host. That React host mounts the portal, so package providers in the surrounding React tree remain above the child. A committed external-store frame re-provides compiled contexts at the same position. Another committed store carries later React child values without rerunning compiled setup.

`ReactiveChildren` stays mounted across a compiled hot revision. Its React host updates the existing portal entry with the rebuilt provider frame. The mount scheduler releases a replaced slot only after pending compiled mounts can retain it, so ordinary deletion stays immediate. A stable host ref carries rebuilt native nodes back from the retained compiler container when an edit removes a composed provider. The React child keeps its fiber, state, and DOM node while topology stays compatible; removing its provider remounts the child with the new context, as React does.

Compiled placement must resolve under a `REACT_HOST`. If code asks for a bridge child slot outside that owner, the runtime throws `react-fgr: a bridge child slot was placed outside its React host`. It does not create a detached root or silently drop provider scope.

Field update (2026-08-24): the audit records a clean `b17b4be` replay clearing the PromptInput and AlertDialog provider-context errors while the host-spread prompt child remained absent. The committed `e51c563` corpus artifact materializes that child on the client and completes the ordered weather turn. The input remains absent from server HTML because the bridge still uses the detached mixed-child renderer; #75 continues to own that server representation and hydration handoff.

The ownership-plan edge strategy is `react-owned-slot`. It does not imply React ownership for the enclosing component or unrelated declarations. Inside the closure:

- React alone creates, moves, updates, and removes host nodes.
- Compiled execution never mutates those nodes; it publishes plain committed values.
- The server representation is ordinary public React elements in the outer render.
- Hydration keeps the same React topology and adopts the server nodes.
- A compiled local update may notify the closure, but it does not rerun compiled parent setup.

`test/react-slot-feasibility.test.ts` is the executable Phase 3 spike. It uses the real fine-grained signal/effect runtime for computation and React's public `useSyncExternalStore`, server render, and hydration APIs for the closure. It compares a React control, moves a keyed opaque child, and records ownership counters.

## Consequences

React performs DOM work inside the narrow closure, so that region does not receive fine-grained DOM mutation. Computation outside and behind the published snapshot remains compiled. This is a localized ownership transfer, not a component or module bailout.

Phase 4 uses the closure to expose a real React context provider at a compiled-provider to React-consumer edge. Phase 6C now preserves compiled and package provider scope for client portals. Client tests cover Strict Mode replay, provider updates, child updates, and retained child identity. The client change does not solve mixed server representation: the current ordinary bridge still invokes the detached child renderer during a server pass. Server composition, hydration adoption from that representation, streaming, and later Flight payloads remain open under #75.

## Rejected alternatives

- Detached or nested React rendering: loses Flight/ambient render context and caused #58.
- A nested React root: severs context and creates a second scheduler/lifecycle owner.
- Server raw-HTML fragments around a React child: public React has no wrapper-free raw-HTML child primitive, so this changes or invalidates author DOM structure.
- Server inline child followed by a client portal: React does not hydrate the inline fiber into a portal; replacing it loses server node identity.
- A portal created as a sibling of the bridge host: the DOM target is correct, but React context follows fiber ancestry and loses providers around the target.
- Whole-component React fallback: preserves behavior by hiding the unsupported value edge and abandons unrelated compiled work.
