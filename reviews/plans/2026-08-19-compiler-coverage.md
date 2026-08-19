# Plan: compiler coverage, by shape rather than by diagnostic code

Date: 2026-08-19. Status: not started. Measured at `6be556a`.

## Why now

Every phase on the STATUS list is closed. The remaining work is not integration,
it is the compiler: how much ordinary React source it can lower. Two hook
libraries are the only place that number is measured, and the report has now
named its own successor twice — once after `hook-params` was fixed, once again
after Phase 1 finished. Both times the successor was recorded as a list of
diagnostic codes, and both times that framing was wrong. A code is where the
analyzer gave up. It is not what the developer wrote.

This plan groups by source shape instead. Six shapes account for all 28 units
still on React, and the codes cut across them: three separate shapes report
`control-flow`, and one shape reports `control-flow` and `mutable-reactive`
together on the same three units. Working code by code would fix each shape
partially and none of them completely.

## The measurement

Reproduce with:

~~~bash
npx rfx compile-deps usehooks-ts @uidotdev/usehooks --out /tmp/fgr-deps
~~~

| package | units | native | compat | on React |
| --- | ---: | ---: | ---: | ---: |
| `usehooks-ts` | 32 | 11 | 5 | 16 |
| `@uidotdev/usehooks` | 45 | 33 | 0 | 12 |

Codes on the units that stayed on React. A unit may carry several, so these do
not sum to the totals above.

| code | `usehooks-ts` | `@uidotdev` |
| --- | ---: | ---: |
| `reactive-statement` | 10 | 5 |
| `destructure-shape` | 6 | 2 |
| `control-flow` | 5 | 6 |
| `mutable-reactive` | 3 | 0 |
| `uninitialized` | 1 | 0 |
| `state-pattern` | 1 | 0 |

`effect-alias` appears on 10 more `usehooks-ts` units. It is a warning, not a
bailout: those units compile as `compat`. Phase 1 closed it and it is listed
here only so the report is not misread as 26 failures.

## The six shapes

### A. A hook call in statement position

~~~js
function useHover(elementRef) {
  const [value, setValue] = useState(false);
  useEventListener("mouseenter", () => setValue(true), elementRef);
  useEventListener("mouseleave", () => setValue(false), elementRef);
  return value;
}
~~~

`analyzeStatements` sees an `ExpressionStatement`, asks `analyzeEffect` whether
it is a `useEffect`-family call, is told no, finds the arguments read a reactive
value, and bails as `reactive-statement`. The message ("bare expression
statements that read reactive values have no place in the graph") is true of a
bare expression and false of this: it is a hook call whose result is discarded.

The lowering already exists. `const x = useEventListener(...)` compiles today.
The only difference is that nothing binds the result.

Offenders: `useClickAnyWhere`, `useHover`, `useOnClickOutside`, `useCountdown`,
`useIntersectionObserver`, `useLocalStorage`, `useInterval` and the rest of the
15 `reactive-statement` units. Largest single cluster in both packages.

### B. An argument guard that throws

~~~js
function useBoolean(defaultValue = false) {
  if (typeof defaultValue !== "boolean") {
    throw new Error("defaultValue must be `true` or `false`");
  }
  ...
}
~~~

`earlyReturn` accepts an `if` that returns markup. It does not accept one that
throws, so this reports `control-flow`. `useCounter` in `@uidotdev` has two of
them.

React runs the guard on every render. A compiled body runs once, so a guard
whose test reads a reactive value has to re-check. The `ref-write` lowering
added in Phase 1 is the same problem solved: a render effect, eager and re-run
on change. A guard with a non-reactive test is an ordinary setup statement.

This shape is worth more than its two units suggest. Validating an argument and
throwing is common outside these two packages, and it currently costs the whole
hook.

### C. A `let` narrowed by a guard

~~~js
function useWindowSize(options = {}) {
  let { initializeWithValue = true } = options;
  if (IS_SERVER) {
    initializeWithValue = false;
  }
  ...
}
~~~

`useWindowSize`, `useScreen` and `useReadLocalStorage` are the whole of
`mutable-reactive`, and three of the five `usehooks-ts` `control-flow` units are
these same three hooks. One shape, reported twice, on one set of units.

The binding is assigned once per branch. It is a conditional derived value
written imperatively, and rewriting it to `const initializeWithValue = IS_SERVER
? false : (options.initializeWithValue ?? true)` is behavior-preserving. The
rule to implement: a `let` whose only writes are direct assignments inside guard
`if`s at the same block level becomes a derived const. Anything else keeps
refusing, as today.

### D. Adjusting state during render

~~~js
function usePrevious(value) {
  const [current, setCurrent] = React.useState(value);
  const [previous, setPrevious] = React.useState(null);
  if (value !== current) {
    setPrevious(current);
    setCurrent(value);
  }
  return previous;
}
~~~

This is React's documented idiom for reacting to a changed prop: compare, write,
and rely on React discarding the in-flight render and starting over. There is no
in-flight render to discard here. The body runs once.

`useIsFirstRender` and `useRenderInfo` make the incompatibility explicit — they
return a render *count*, which the README already lists as a deliberate
divergence. `useHistoryStateReducer` and `useDebounceValue` are the same shape
with more code around it.

This is not a coverage gap. It should be refused by its own name rather than
folded into `control-flow`, so the report distinguishes work not yet done from
work that will not be done. Five units get an honest label and none of them
compiles. That is the whole deliverable, and it is worth doing because the
current label implies otherwise.

### E. Not a hook

~~~js
const useLocalStorageSubscribe = (callback) => {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
};
~~~

Five of the twelve `@uidotdev` bailouts are module-level arrow functions that
take a callback, register a listener, and return an unsubscribe. They call no
hook and close over nothing reactive. They are counted as units because the name
matches `^use`, and they are the argument `useSyncExternalStore` takes.

So "33 of 45" is measuring against the wrong denominator, and has been in every
report this repository has quoted. A `use*` function that calls no hook and
reads no reactive value is a plain function: leave it alone and do not report it
as a unit.

### F. The tail

`destructure-shape` on `useIntersectionObserver` and `useLongPress` (computed or
rest patterns), `uninitialized` on a bare `let parsed;`, `state-pattern` on
`useResizeObserver`. Four units, four unrelated causes. Case by case, and only
if the numbers after A through E still justify it.

## Work packages

Ordered by units freed per unit of work, not by difficulty.

**WP-1 — Shape E.** Stop counting a non-hook as a unit. Smallest change here,
and it goes first because every number the later packages report is wrong until
it lands.

**WP-2 — Shape A.** A known hook called in statement position lowers like the
same call bound to a discarded name. The largest cluster: 15 units carry
`reactive-statement`.

**WP-3 — Shape C.** Single-assignment `let` becomes a derived const. Three
units, two codes cleared.

**WP-4 — Shape B.** A throwing guard becomes a render effect when its test is
reactive and a setup statement when it is not. Two units here, more outside.

**WP-5 — Shape D.** A new refusal, `render-phase-state`, replacing
`control-flow` on the five units that adjust state during render. Document it
in the README beside the other deliberate divergences.

**WP-6 — Shape F.** Only if the remaining count justifies it.

Each package needs a behavioural test that holds its guarantee rather than its
compilation. Phase 1 set that precedent and it is the reason its three fixes are
still trustworthy: `test/effect-alias.test.ts` asserts which branch wins, not
that the unit compiled.

## What this should produce

`usehooks-ts` 16 of 32 compiled today. Shapes A, B and C reach roughly 26.
`@uidotdev` 33 of 45 today, which is 33 of 40 once WP-1 stops counting the
subscribe functions, and roughly 38 of 40 after WP-2.

The number that matters is neither of those. It is Risk 1 in STATUS: React ships
the moment one dependency islands, so a package is either fully compiled or it
costs the full React bundle. Getting `usehooks-ts` from 16 to 26 does not remove
React from a consumer's bundle. Getting it to 32 does. That is the argument for
finishing the shapes rather than stopping when the percentage looks good.

## What this does not cover

Class components stay unphased (`reviews/plans/2026-08-17-class-components.md`):
one islands itself and the blast radius is one component.

Nothing here changes the runtime, so nothing here can move the benchmark. If a
lowering does add runtime code, run `bench/driver/ab.mjs` against it before
claiming otherwise — that is the control built for the question.

## Unresolved questions

1. Shape B guard with a reactive test: render effect, or refuse? A render effect
   throws later than React does.
2. Shape D refusal name: `render-phase-state`, or reuse `control-flow` with a
   better message?
3. Is `usehooks-ts` at 32 of 32 a goal, or is 26 enough to move on?
4. Should WP-1 drop non-hooks from the report entirely, or list them as a third
   outcome so the change in denominator is visible?
