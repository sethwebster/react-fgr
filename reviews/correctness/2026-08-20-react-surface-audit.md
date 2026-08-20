# Audit: React's surface against what the compiler and runtime deliver

Date: 2026-08-20, against `5ea8889`. Every claim below was run, and the
environment is named where it changes the answer.

## Method, and why it is stated

Two sweeps. First a mechanical diff of React 19.2.8's public exports against
`REACT_API` in `src/compiler/react-api.ts`, then a differential comparison of
the DOM prop surface: the same source rendered by React and by the compiled
runtime, with the resulting elements normalised and compared attribute by
attribute.

Anything that reported `native` with no diagnostic got looked at anyway. That is
the dangerous category and the reason for this audit: a bailout is visible and a
`compat` unit carries a warning, but "compiled, no diagnostic" is a claim of
correctness, and three faults found in the last two days all lived there.

Findings that depend on DOM behaviour were re-checked in real Chromium. Two of
them changed when I did, which is recorded below rather than quietly dropped.

## Where the model actually breaks

These are consequences of fine-grained execution, not defects. A component body
runs once, so anything whose meaning comes from running it again has no
translation.

- **Adjusting state during render.** React's idiom compares a prop to state,
  writes state in the body, and relies on the in-flight render being discarded
  and restarted. There is no in-flight render. Refused by name, and four units
  across the two audited hook libraries are this shape.
- **Render counts.** `useIsFirstRender` and `useRenderInfo` return a number of
  renders. The number is always one. No rewrite exists; the use case behind
  them, skipping work on mount, has a direct expression that compiles.
- **A guard has no dependency edge to the bindings below it.** React abandons a
  render at a throwing guard and never evaluates the rest; here the rest still
  evaluates against the invalid argument and can throw on its own, so one bad
  update can report to an error boundary twice. Measured, bounded, documented.
- **Commit shape.** Commits are synchronous rather than time-sliced, and passive
  Effects coalesce per flush: the same end state, fewer invocations. A fixture
  that counts invocations sees a different number.
- **The bridge seam's mount ordering.** A compiled subtree inside React mounts
  from a microtask after the React commit that created its host.

Everything below this line is a defect, not a limit.

## Silent faults, ranked by what a consumer loses

### 1. `onChange` fires on blur, not while typing

React aliases `onChange` to the DOM **`input`** event. `reactEventName` in
`src/shared/dom-tables.ts` lowercases the handler suffix, and `EVENT_TYPES` holds
exactly one entry, `DoubleClick: "dblclick"`. So `onChange` becomes the DOM
`change` event, which fires on commit.

Measured against React 19 with the value tracker defeated, which is how a test
simulates typing:

```
REACT  typing: onChange fired, state -> "typed"    then a change event: nothing
FGR    typing: nothing fired, state stayed "a"     then a change event: onChange fired
```

Every controlled text input written the React way stops updating as the user
types. The field keeps the typed characters, because nothing re-syncs it, so it
does not look frozen — it looks like the application ignores input until you
click away. Search-as-you-type, live validation, character counters and filtered
lists all break, with a clean console.

It went unnoticed because the ecosystem tests that mention `onChange` pass it as
a *component* prop — react-select's own callback — and never as a DOM handler.
Nothing in the suite types into a compiled input.

**Fixed 2026-08-20.** `delegate` now listens on `input`, `change` and `click`
and chooses per target the way React does, with React's value tracker so a click
that toggles nothing stays quiet. Held by
`test/differential/change-events.test.ts`, six cases against React 19.

Three tests in `test/app.test.ts` had to change, and that is worth recording:
they dispatched a bare `change` event at a checkbox and expected `onChange`,
which React would never fire. The suite was asserting the divergence.

### 1b. `onGotPointerCapture` listened for an event that does not exist

Found by auditing every React handler name against its DOM event, which #26
asked for. `reactEventName` strips a trailing `Capture` to mean the capture
phase, so `onGotPointerCapture` resolved to a capture-phase listener for
`gotpointer`. Same for `onLostPointerCapture`. Both never fired.

Fixed by matching an event whose own name ends in `Capture` before the suffix
can be read as the phase; the doubled form, `onGotPointerCaptureCapture`, still
means that event's capture phase. `test/event-names.test.ts`.

The rest of the sweep came back clean. Every other React handler name — around
eighty of them, across animation, drag, media, pointer, touch, transition and
composition events — lowercases to exactly the DOM event React registers.

**`onFocus`, `onBlur`, `onMouseEnter` and `onMouseLeave` are fine, and I nearly
filed them.** React maps them to `focusin`/`focusout` and synthesises the enter
and leave pair, because none of those bubble and React delegates at a root. A
document-level listener in Chromium sees zero `focus` and zero `mouseenter`
events. The compiler already attaches non-bubbling handlers directly to the
element rather than delegating them, so they work; only `click` and its kind are
delegated.

### 2. SVG camelCase attributes are emitted verbatim

`<path strokeWidth={2} />` compiles `native` and emits `strokeWidth="2"`. SVG
does not recognise that name. Chromium computes `stroke-width` as `1px` against
`2px` for React's `stroke-width="2"`, so the drawing is wrong. `xlinkHref`
likewise stays `xlinkHref` where React writes `xlink:href`.

Client and server both. No diagnostic. This is the highest-impact item after `onChange`,
because camelCase SVG attributes are how every icon set and chart library is
written, and the failure is visual rather than thrown.

**Fixed 2026-08-20.** React's own 87-entry mapping now lives in
`src/shared/dom-tables.ts`, extracted from `react-dom` rather than transcribed,
and both emission paths use it — the compiler for a static attribute, `setProp`
for a bound one. Namespaced names go through `setAttributeNS`, which
`server-dom.ts` gained. Chromium confirms `stroke-width` computes `2px` and
`xlink:href` resolves. `test/differential/svg-attributes.test.ts`.

Worth keeping: the reason HTML never showed this is that HTML attribute names
are case-insensitive, so `setAttribute("crossOrigin", …)` lowercases itself and
the mistake is invisible. SVG names are case-sensitive. One table now answers
both, and the HTML cases are asserted alongside the SVG ones so a future change
cannot fix one by breaking the other.

### 3. A controlled `<select value>` selects the wrong option

`<select value="b">` leaves `select.value === "a"`. The emitted order is
`applyProp(select, "value", "b")` before the options are given their values, and
setting `select.value` before its options exist does not stick — confirmed in
Chromium, where a select populated after the assignment reports `"a"` and one
populated before reports `"b"`.

Client only. The server markup is correct: it emits `<option selected="">` on
the right option, differing from React's only in attribute order.

**Fixed 2026-08-20.** The assignment is retried in the insertion phase, after
the DOM is placed and before paint — React's own timing for this, in
`postMountWrapper`. A value naming no option is now left alone rather than
assigned, because assigning it sets `selectedIndex` to -1 where React leaves the
browser's default; Chromium confirms both halves.
`test/differential/select-value.test.ts` covers static, bound, list-built,
`defaultValue`, `multiple`, and no-match, and reads `select.value` throughout.

**Fixed 2026-08-20, and it was worse than this says.** Not dropped — serialised
as `dangerouslysetinnerhtml="[object Object]"`. It writes the HTML verbatim now,
matching React on the client and in server markup, and sanitizes nothing,
because that is what the name promises and quietly differing from React on an
explicit escape hatch would be its own surprise.

### 4. `dangerouslySetInnerHTML` is dropped

Absent from `src/compiler` and from the runtime's prop handling, so it is
discarded for any element and nothing reports it. Filed as issue #20.

**Fixed 2026-08-20**, and measuring it first changed what the fix had to be.
The gap was not a missing warning-suppressor: without recovery a subtree whose
text legitimately differs *threw*, and `hydrate()` empties the container before
claiming, so the page went blank. React recovers either way — client's value and
a report, or with the flag the server's value and silence. Both halves hold now,
and a refusal restores the server's markup before rethrowing.

### 5. `suppressHydrationWarning` is rendered, and does nothing

It reaches the markup as a literal `suppresshydrationwarning=""` attribute,
which React never writes. The directive is also ignored, so a mismatch React
tolerates by design throws here. Two faults from one unrecognised prop.

### 6. A numeric style value is invalid in server markup

`style={{ marginTop: 4 }}` serialises to `margin-top:4` where React writes
`margin-top:4px`. The browser drops the declaration on parse, so a
server-rendered page has no margin until the client takes over.

**Fixed 2026-08-20, and the entry below was wrong — this was never server-only.**

The audit recorded the client as fine because Chromium coerced
`element.style.marginTop = 4` to `4px`. That measurement was taken in
`about:blank`, which is **quirks mode**. With a doctype, which every real page
has, Chromium rejects it outright: `setProperty("margin-top", "4")` and
`style.marginTop = 4` both leave the attribute absent and the computed value
`0px`, and `style="margin-top:4"` parsed from markup computes `0px` too.

So `style={{ marginTop: 4 }}` was dropped on the client as well as the server —
a common React idiom producing no margin at all, silently. React's
unitless-property table is now in `src/shared/dom-tables.ts`, taken from
`react-dom` rather than transcribed, and `cssValue` applies it at both call
sites. `test/differential/style-units.test.ts`.

The exceptions matter as much as the rule: 71 properties take a bare number, and
`lineHeight`, `flexGrow`, `zIndex` and `opacity` were all already correct, so a
naive "append px to every number" would have been a regression. A CSS custom
property is exempt too — `--gap: 4` is whatever the author's `var()` makes of
it, not a length.

**Original entry, wrong in the direction of understating it:** In happy-dom the
client-side assignment is rejected too, and I recorded it as a client bug.
Chromium coerces `element.style.marginTop = 4` to `4px` on its own, so the
client is fine and only the server path is wrong. React has a unitless-property
table; this codebase has none, and the browser has been standing in for it.

### 7. An unrecognised React export passes through with no diagnostic

`startTransition`, `flushSync`, `cache`, `preload` and `requestFormReset` all
compile `native` with nothing reported. Their imports survive, so the calls
resolve to React's own implementations. Two costs, neither signalled:

- **Semantics.** The runtime has no free `startTransition` — it exists only
  inside `useTransition` — so React's ambient version cannot mark a compiled
  signal write as a transition. The call succeeds and does nothing.
- **The bundle.** `import { flushSync } from "react-dom"` pulls react-dom into a
  build that may have had no React in it. That is Risk 1 in `reviews/STATUS.md`
  firing invisibly, and it is the single strongest argument for a diagnostic
  here: the compiler already knows the name is not in `REACT_API`.

The named cases behave correctly by contrast: `useFormStatus`, `useFormState`
and `useDebugValue` become hook islands, `Activity` and `Profiler` become
foreign components, and `createPortal` refuses as `jsx-expression`. The gap is
specifically the plain function exports.

**Fixed 2026-08-20.** `startTransition` is lowered — the runtime exports
`useTransition`'s second element without the pending flag — and everything else
unhandled is reported under `react-import-unknown` or `react-import-inert`,
depending on whether the cost is the bundle or the call doing nothing. Both are
derived from `REACT_API`. `test/react-imports.test.ts`,
`test/differential/start-transition.test.ts`.

**Closed 2026-08-20**, as measured rather than assumed: Chromium reports the
same attribute name and the same behaviour for `contentEditable="true"` and
`contenteditable="true"`. Ours is lowercased because our markup is parsed from a
template and React's is concatenated. The values now agree in every case.

### 8. `contentEditable` markup differs, harmlessly

React writes `contenteditable="true"`, we write `contenteditable=""`. Chromium
reports `isContentEditable === true` for both, so this is cosmetic — except
against React's own server markup, where the strings must match.

## What was checked and matches

Events and refs came through clean, which narrows where the remaining risk is.
Bubbling, `stopPropagation` across the delegation boundary, `currentTarget`
identity, `onDoubleClick`, and the non-bubbling `focus`, `blur` and
`mouseEnter` all match React exactly. So does React 19's ref-cleanup form: a
`ref` callback returning a function has that function called on removal rather
than being re-invoked with `null`, in both engines.


`htmlFor`, `className`, `aria-*`, `data-*`, boolean attributes true and false,
`tabIndex`, `colSpan`, `srcSet`, `crossOrigin`, a null prop, an undefined prop, a
numeric child, a false child, unitless style properties, CSS custom properties,
keyed lists, `defaultValue`, `defaultChecked`, and `<textarea value>` on the
server. Fifteen of seventeen in the first sweep, and the two that differed are
items 6 and 8.

## Follow-up: which claims have React as their oracle

Run the same day, after `onChange` showed that a test can assert our divergence
and pass for months. Of the 23 Ready claims in `reviews/STATUS.md` carrying test
evidence: 8 rest on `test/differential/`, 5 are mixed, 10 rested on our own
output alone.

Most of that 10 is fine, because React is not the oracle for it — cross-module
compilation, HMR, package publishing, `compile-deps`, the calling convention,
the RSC plugin wiring, the demo app, and the ecosystem suites, which run real
libraries whose own behaviour is the standard. Two were pure React semantics:

**The core hook surface** now has `test/differential/core-hooks.test.ts`. Nine
cases: batching in a handler, lazy initializers, nested context providers,
`forwardRef` with `useImperativeHandle`, `useSyncExternalStore`, `useMemo` and
`useCallback`, and `useId`. Everything matches React except one inherent
difference — a `useCallback`'s identity is stable for the life of the component,
so an Effect keyed on it runs once here and twice in React. Documented, and
bounded by an assertion that calling it still gives React's answer, which is the
whole reason React changes the identity.

**Form Actions cannot be checked here at all**, and that is worse than a gap.
React's machinery is wired in happy-dom — it renders its own `javascript:throw`
sentinel into the form — but neither `requestSubmit()` nor a button click
reaches it, so React's arm runs nothing. A comparison written against it would
pass vacuously. Filed as #27; it needs one of the repository's Chromium
harnesses.

Two things I got wrong while writing that suite, both my own tests rather than
the product: a fixture whose `<button id="b">` collided with a component's
`slot="b"` made `useId` look like it produced duplicates, and a `record()` call
in a component body is a bare reactive statement, so the fixture bailed to React
and the comparison compared React with React. Print the values before believing
a structural assertion.

## Two lessons about the harness, not the compiler

**A probe environment has now misled me three times.** happy-dom twice, both in
the direction that made a fault look worse than it is — and once the other way,
which was more costly: `about:blank` is quirks mode, so the numeric-style
measurement said the client was fine when a real page's client was broken too.
Set a doctype before measuring CSS. It rejects a numeric style assignment
Chromium accepts. Earlier the same day it reported the opposite of Chromium on
whether React executes `<script>{code}</script>`.

**The `inject: true` harness mode fabricates a failure.** It destructures every
name from the runtime object rather than emitting imports, so an unrecognised
React export appears as `ReferenceError: startTransition is not defined`. A real
module compile keeps the import and the call works. I recorded the
`ReferenceError` as a finding before checking, and it was wrong.

Assert DOM behaviour in Chromium, and assert module shape with `compileModule`
rather than `build`.

## Suggested order

Items 1, 2 and 3 are visible breakage a consumer hits without knowing why, and
item 1 breaks a pattern present in almost every form. Item 7 is one diagnostic
and closes a whole class. Items 5, 6 and 8 are server-markup and hydration
correctness. Item 4 is already tracked.
