# Escape JSX as React values at foreign callback edges

Status: Accepted for Phase 5 synchronous render callbacks. Stored/asynchronous callbacks and opaque DOM sinks remain refused.

## Context

#51 passed a compiled `<Toast />` through `sonnerToast.custom`. The compiler lowered `Toast` to a DOM-producing function but left the callback's JSX for a downstream React transform. React then called the raw compiled function and received an `HTMLDivElement` as a child.

The source has two owners: `Toast` is a compiled component; lowercase `toast()` is an ordinary function producing a value for a foreign React API. Moving the module or `Toast` to React would preserve behavior by discarding unrelated compiled work.

## Decision

JSX ownership follows the value edge:

- An ordinary top-level function containing residual JSX is a React-value producer. Its JSX lowers to `React.createElement`, and any compiled component it references is bridged once.
- In a compiled component or hook, analysis marks JSX inside an inline callback argument to an unknown foreign call as a `callback-adapter` edge. Lowering transforms only that raw statement to React JSX; the unit's own state, computation, return, and view remain compiled. The unit reports `compat` with a named diagnostic.
- When compiled view position calls an ordinary React-value producer, that one dynamic value becomes a React island descriptor. Reactive arguments wake the descriptor; the compiled parent and its host topology remain compiled.
- Known collection, promise, timer, and event callbacks are not render sinks. JSX there is refused with `callback-phase` until scheduler entry, committed context, cleanup, and error routing are specified.
- JSX handed directly to an opaque call is refused with `jsx-expression`; a DOM sink requires an explicit DOM contract.

The ownership-plan contract carries role `render-callback`, knowledge `known` or `opaque`, and strategy `callback-adapter`. The callback returns an ordinary React element. A compiled component behind that element crosses through its stable bridge, so props, context, keys, refs, setup count, and cleanup use the existing React→compiled seam.

## Consequences

The minimized sonner shape returns a valid keyed React element while `Toast` stays native. Repeating the same callback/key retains the compiled DOM node and setup. Compiled component and hook callers remain lowered as `compat`, and an unrelated declaration stays native with one setup. Calling an ordinary React-value helper from compiled view position creates one narrow island; reactive updates retain its bridged child and parent setup.

The module imports React whenever a raw callback is transformed, including a host-only callback with no compiled component bridge. It imports the compatibility runtime only when the edge bridges a compiled component or adapts a React-value helper into compiled view position. A module with no such edge keeps the existing bundle shape.

## Limits

The supported phase is a synchronous foreign render-callback invocation whose result React reconciles. A stored callback invoked from a promise, timer, event subscription, or another undocumented phase is refused, including when that deferred callback is nested inside an otherwise render-capable callback. Exact React error-boundary routing for errors thrown later during compiled setup is not claimed here. Opaque sinks requiring DOM nodes are refused rather than handed React elements. An ordinary React-value helper adapts only when its direct call or a local holding its result is rendered in child position; array nesting, attributes, opaque arguments, and other sinks refuse with `react-value-position`. Object-literal JSX methods remain a pre-existing unsupported producer shape. RSC transport and streaming remain Phase 6.

At Phase 5 acceptance the active chatbot could not reach the real weather-toast turn because of #58, so that field outcome was B-class. The composed #50+#60 reference remained evidence that the recorded trace reached #51, not active policy.

Field update (2026-08-25): immutable `c744187` evidence reaches the real weather-toast turn after including the prompt in server HTML and finding an interactive input at the first query after settled navigation: the prompt submits before the complete weather text and no error page replaces it. The callback-edge adaptation is therefore exercised in the active arm. This field arm does not prove hydration identity; minimized bridge/RSC tests do. The remaining toast diagnostic is #80's body-destructured prop source at `data-type`, not the Phase 5 renderable-value failure; #81 independently records the bridged `key` warning. The composed #50+#60 arm stays comparison evidence only.
