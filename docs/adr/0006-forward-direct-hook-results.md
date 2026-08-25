# Forward direct hook results in the compiled convention

Status: Accepted and field-proven for #76.

## Context

A normal hook binding gives analysis a declarator that names the result shape. A direct return does not: `return useContext(Ctx)` reached hook-signature inference as an ordinary call expression and was labeled a plain value. In the chatbot, `useOptionalProviderAttachments` therefore advertised no reactive result. `usePromptInputAttachments` lowered `local ?? provider` as `local() ?? provider`, returned the accessor function itself, and consumers crashed on `attachments.files`.

Treating the wrapper or its module as React would preserve behavior by discarding compiled work and would leave the missing calling-convention rule unresolved.

## Decision

A custom hook that directly returns a hook call forwards that call's known result shape and roles:

- Compiled custom hooks and native built-ins keep the whole compiled result. Arguments cross with the callee's existing raw/accessor policy, and the wrapper publishes the same object, array, or value signature under its own name.
- `useState`, `useRef`, `useMemo`, and `useCallback` reuse their existing specialized declarations, then return the declared result.
- A React-owned foreign hook still runs through one hook island. A closed known object/array shape is reconstructed from the island's published fields; an open-ended object rest is refused because the adapter cannot enumerate unknown fields.
- A React hook with no result, such as `useEffect`, refuses under `hook-return` instead of manufacturing a value.

Analysis still checks the written return before substituting the forwarded result. JSX or a React-renderable helper hidden in a direct callback therefore keeps its existing refusal.

TypeScript's transparent `as`, non-null, `satisfies`, and parenthesized wrappers do not change the call contract and are unwrapped for this decision.

## Evidence

`test/direct-hook-forward.test.ts` covers state, reducer, memo, compiled object results with accessor arguments, effect refusal, and JSX refusal. `test/external-hooks.test.ts` forwards an unknown foreign hook through one island. `test/foreign-context.test.ts` pins the chatbot shape: a direct `useContext` wrapper, a local/provider nullish choice, property reads, and a live provider update.

At the `3d41cd2` checkpoint, the clean chatbot replay removed the old `Cannot read properties of undefined (reading 'files')` error. Both attachment hooks remained native and published accessor roles. The arm then advanced to two exact provider-scope errors in separately bridged React children, which #75 Phase 6C owned.

The audit records clean `b17b4be` replay also clearing those two provider-scope errors. Immutable `c744187` corpus evidence includes the prompt child in server HTML, finds an interactive input at the first query after settled navigation, and completes the ordered weather turn; neither attachment hook nor either provider error regresses. It does not claim field DOM identity; minimized bridge/RSC tests carry that proof. The next failure is #80's body-destructured prop source.

## Limits

This decision applies only to an unconditional direct hook-call return. Conditional hook calls remain subject to the Rules of Hooks. An open-ended object or empty declared array returned from a React hook island remains unforwardable until its fields are declared; compiled hooks can forward their own open result because they already share the compiled convention. Sparse array manifests preserve only declared indexes. Context scope for React children crossing a mixed compiled bridge is separate from hook-result forwarding and is implemented by ADR 0002's React-owned host projection.
