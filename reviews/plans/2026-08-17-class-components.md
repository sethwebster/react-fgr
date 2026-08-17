# Plan: compiling class components

Date: 2026-08-17. Status: sketch, not started. Written down because the analysis
existed only in conversation.

## Why it matters, and why it is not urgent

Class components island today: they keep React's execution model, and React
enters the bundle. The blast radius is one component — a class's compiled
children still run fine-grained — so a legacy application is a scatter of React
leaves rather than a React tree.

The case for doing this is *migrating an existing large application*, not making
the ecosystem faster: classes inside npm packages arrive as compiled `dist` and
are unreachable either way, and the one class-only React API — error boundaries
— already has a native replacement here. It therefore ranks below hydration and
native context unless whole-application migration becomes the goal.

## Tier 1 — mechanical, and probably most classes in the wild

`state` + `setState` + `render` + `componentDidMount` + `componentWillUnmount`.

- State fields become signals; `setState`'s partial merge falls out if each key
  is its own signal. `this.state` read as a whole object needs a computed that
  reassembles it.
- `render()`'s JSX lowers exactly as a function component's does.
- The instance survives: construct it once, define `props` and `state` as
  getters over signals. Bound methods, `this.handleClick`, and instance methods
  a parent calls through a ref keep working.
- `componentDidMount`/`componentWillUnmount` are a mount effect and its cleanup.

## Tier 2 — maps onto a divergence already accepted

`componentDidUpdate(prevProps, prevState)` becomes a tracked effect that
receives the previous values. Invocation *count* differs — once per flush rather
than once per render — which is exactly the coalesced-passive-Effect divergence
already documented in the README. No new bargain.

`getSnapshotBeforeUpdate` needs a read-DOM-before-commit slot; the commit phases
exist, so it is plausible but fiddly.

## Tier 3 — refuse, do not fake

- `shouldComponentUpdate` returning **false** is a render gate, and there are no
  renders to gate. `PureComponent`/`memo` semantics are free (nothing to skip);
  a genuine `false` would need a freeze flag on every binding in the component.
  Diagnose it.
- `UNSAFE_componentWillMount`/`ReceiveProps`/`Update` are render-phase hooks
  defined by the render loop. Out.
- Unknown base classes and mixins, string refs, legacy `contextTypes`. Out.

`forceUpdate` is the interesting exception: a hidden generation signal that every
binding in the class reads, injected only when `forceUpdate` appears in the
source, so nothing else pays for it.

## Sequencing

Ship tier 1 alone first, with diagnostics naming every tier-2 and tier-3
construct it declined. That measures how often the hard lifecycles actually
appear instead of guessing, and the answer decides whether tier 2 is worth
building.
