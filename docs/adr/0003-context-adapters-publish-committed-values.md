# Publish shared context identities through directional adapters

Status: Accepted for Phase 4. Opaque computed identities and RSC slot transport remain unsupported beyond named evidence.

## Context

React and compiled execution can share the same context object, but they do not share a render lifecycle or value representation automatically. #50 showed the failure mode: a compiled provider handed an accessor-shaped value to a React-owned consumer. A whole-module fallback preserved behavior by hiding the crossing and unrelated compiled work.

Two additional faults appeared under Phase 4 tests. `ContextTap` wrote a compiled source during React render, so a transition later abandoned by Suspense leaked its speculative provider value. Server seeding read React's `_currentValue`, while React DOM Server used another renderer slot and the compiled child rendered the default.

## Decision

A known shared context identity uses a `context-adapter` edge. Direction determines the mechanism:

- React provider → compiled consumer: compiler analysis records module identities, context-valued props, and imported compiled-hook metadata on generated bridge functions. The bridge reads that fixed list with public `useContext` in the outer render and seeds compiled setup. Later values publish from `ContextTap` layout commit before the shared flush hold releases. An abandoned render publishes nothing.
- Compiled provider → compiled consumer: `provideContext` keeps the value as an accessor in the owner scope. Nearest-provider lookup, `Object.is` updates, branch cleanup, and fine-grained DOM remain compiled.
- Compiled provider → React consumer: the compatibility host renders a real React Provider around the React-owned consumer and reads the compiled accessor for each committed React render. Unrelated compiled declarations stay compiled.

On React 19 servers, late compiled context discovery forms a finite loop inside the outer React render. Each newly requested identity is read through public `React.use(Context)`, published into the seam, and the compiled server projection reruns until the requested set and values stabilize. React 18 supports the statically analyzed and direct-prop paths; a late dynamic server identity is refused because React 18 has no loop-safe public context hook. Detached React rendering and renderer-private value slots are not used.

The production ownership-plan contract now carries value role and knowledge. `context-adapter` is valid only for role `context` with knowledge `known`; an opaque identity cannot silently select it.

## Consequences

Known context identities cross without module fallback. Static identities propagate through imported compiled hooks, and direct context props are read by the bridge before setup. Provider updates reach compiled work only after React commits. React consumers receive plain values through React's own context semantics.

Module-wide static metadata is conservative: a bridge may read a known context that one sibling unit, rather than that exact export, consumes. This can schedule an unnecessary bridge render but does not change ownership or values. A later per-declaration plan projection may narrow it without changing the adapter contract.

Opaque computed context identities, defaulted context props, transitions outside the tested Suspense path, and RSC transport are not claimed. At Phase 4 acceptance the active chatbot was still blocked by #58, so PromptInput field success was B-class; the minimized mixed compiled/React fixture was the Phase 4 behavioral proof.

Field update (2026-08-25): `3d41cd2` cleared the direct-hook `attachments.files` role failure and exposed two provider-context errors. The audit records clean `b17b4be` replay clearing both through the nearest-host client slot path; the immutable `c744187` corpus artifact now includes the prompt in server HTML, finds an interactive input at the first query after settled navigation, and completes a turn without either error. The field proves the context directions through the real PromptInput flow; minimized bridge/RSC tests, rather than this field arm, carry hydration identity.

## Rejected alternatives

- Whole-module `context-mixed-mode` fallback: abandons unrelated compiled work and hides the missing value contract.
- Publishing from React render under a delayed flush: the source itself becomes speculative even if effects wait.
- Selecting `_currentValue` or `_currentValue2`: renderer-private and already observed to disagree between client and server.
- A second React root for the consumer: severs the provider tree and duplicates lifecycle ownership.
