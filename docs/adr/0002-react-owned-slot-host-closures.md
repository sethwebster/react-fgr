# Keep slot-bearing host closures React-owned

Status: Accepted. Phase 6B–6D implement mixed outer composition, hydration, streaming, errors/retries, and later payloads. Immutable `c744187` consumer evidence passes; cumulative Phase 0B remains open.

## Context

A compiled parent may choose where an opaque React value appears. The current server bridge renders that value in a detached `renderToString` pass, which cannot render an RSC subtree and caused #58. A client portal can preserve the ambient React tree after mount, but React cannot server-render a portal or hydrate server children directly into a new portal without replacing them.

The crossing must preserve author DOM structure, context, keys, refs, hydration identity, and one host-node mutation owner. It cannot move the whole component to React merely because one value is React-renderable.

## Decision

The smallest slot-bearing host closure is React-owned. Compiled execution may retain the closure's state and computation, but it publishes only committed snapshots through a public external-store contract. React renders the exact author host topology and opaque child in the outer tree on the server, during hydration, and on later updates.

Analysis records `reactOwnedSlot` when exact incoming bridge children reach mixed host topology. Lowering publishes `Symbol.for("react-fgr.react-owned-slot")` on the raw component as an informational execution decision, so ordinary compiled callers remain native. A bridge selects the projection only when it actually receives children.

The compiled graph builds the closure against an object DOM. On the server and the client's hydration render, React converts that graph to ordinary public elements in the outer tree. After commit, one live graph mutates only the object DOM; mutation notifications publish a new snapshot through `useSyncExternalStore`, and React alone reconciles the real host nodes. Opaque children publish through their own committed external store. Compiled and package providers are represented at the same projected position, so context follows the outer fiber tree rather than a detached renderer or sibling portal.

Projection setup prepares insertion, ref, layout, and passive work without exposing it. React first commits the matching host projection and attaches refs, then the prepared effects enter the normal phase queues. A local compiled update does not rerun component setup. Compatible host topology retains the projected shell and opaque child's DOM identity.

The earlier Phase 6C client portal remains the fallback for an unmarked child position. It still resolves from actual compiled placement under the nearest `REACT_HOST`, publishes compiled provider frames, and retains compatible HMR slots. It is no longer the mixed carrier's server/hydration representation.

`ReactiveChildren` stays mounted across a compiled hot revision. Its React host updates the existing portal entry with the rebuilt provider frame. The mount scheduler releases a replaced slot only after pending compiled mounts can retain it, so ordinary deletion stays immediate. A stable host ref carries rebuilt native nodes back from the retained compiler container when an edit removes a composed provider. The React child keeps its fiber, state, and DOM node while topology stays compatible; removing its provider remounts the child with the new context, as React does.

Compiled placement must resolve under a `REACT_HOST`. If code asks for a bridge child slot outside that owner, the runtime throws `react-fgr: a bridge child slot was placed outside its React host`. It does not create a detached root or silently drop provider scope.

Field update (2026-08-25): `b17b4be` first cleared the mixed client provider errors and `e51c563` committed the host-spread prompt child while its server representation remained absent. A fresh `e51c563` predecessor arm and fresh `c744187` candidate now share the current pnpm-normalized consumer lock `93c79b…`; only `c744187` includes the prompt in server HTML. Two clean `c744187` runs find an interactive browser input at the first query after settled navigation and complete the ordered weather turn with zero empty slots or error page. The field arm does not claim DOM identity; the minimized bridge/RSC/HMR proofs below cover hydration identity and setup. The stable fields are identical and only #80/#81 remain. The frozen React, #50, #60, and composed-reference arms are unchanged.

Phase 6D update (2026-08-24): one prepared client graph now supplies both the hydration snapshot and the committed live graph, so a projected component records one setup. Fizz streams an opaque fallback after the mixed shell and reveals the opaque child later; a rejected opaque thenable reports through Fizz's own error path. A React error boundary retries without replacing the shell. The Vite RSC storefront preserves the server shell node, local compiled state, and one setup across four later payloads while its RSC children change.

The ownership-plan edge strategy is `react-owned-slot`. It does not imply React ownership for the enclosing component or unrelated declarations. Inside the closure:

- React alone creates, moves, updates, and removes host nodes.
- Compiled execution never mutates those nodes; it publishes plain committed values.
- The server representation is ordinary public React elements in the outer render.
- Hydration keeps the same React topology and adopts the server nodes.
- A compiled local update may notify the closure, but it does not rerun compiled parent setup.

`test/react-slot-feasibility.test.ts` is the executable Phase 3 spike. It uses the real fine-grained signal/effect runtime for computation and React's public `useSyncExternalStore`, server render, and hydration APIs for the closure. It compares a React control, moves a keyed opaque child, and records ownership counters.

## Consequences

React performs DOM work inside the narrow closure, so that region does not receive fine-grained DOM mutation. Computation outside and behind the published snapshot remains compiled. This is a localized ownership transfer, not a component or module bailout.

Phase 4 uses the closure to expose a real React context provider at a compiled-provider to React-consumer edge. Phase 6B–6D preserve compiled and package provider scope through outer server composition, hydration, streaming, retries, and later RSC payloads, with no FGR host or slot inside the projected closure. Tests cover exact server topology, zero hydration recovery, Strict Mode, provider and child updates, controlled input, refs/effects/cleanup, raw HTML, deletion, retained identity, compatible HMR, Fizz fallback/reveal/error order, and later-payload state/identity. Immutable consumer evidence closes #75's boundary; cumulative Phase 0B remains open on #80/#81 and later roadmap phases.

## Rejected alternatives

- Detached or nested React rendering: loses Flight/ambient render context and caused #58.
- A nested React root: severs context and creates a second scheduler/lifecycle owner.
- Server raw-HTML fragments around a React child: public React has no wrapper-free raw-HTML child primitive, so this changes or invalidates author DOM structure.
- Server inline child followed by a client portal: React does not hydrate the inline fiber into a portal; replacing it loses server node identity.
- A portal created as a sibling of the bridge host: the DOM target is correct, but React context follows fiber ancestry and loses providers around the target.
- Whole-component React fallback: preserves behavior by hiding the unsupported value edge and abandons unrelated compiled work.
