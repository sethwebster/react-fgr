# Issue #107 verification

`lazy` now renders what it loaded according to what it is. A compiled target
is called in the compiled convention; a bailout, or a component the compiler
never saw, is islanded so its hooks run inside a React render.

## Failure and repair

Before the fix, the runtime's `lazy` always called its target. The issue's
consumer loaded `SettingsDialog`, a bailout, and React threw error #321
(invalid hook call) from `useState` inside a reactive scope. Nothing at
runtime distinguished a lowered function from a React component.

`src/compiler/lower.ts` now marks every lowered component with
`Symbol.for("react-fgr.compiled")` at the module tail, after the hot-export
reassignment. `src/runtime/semantics.ts` calls a marked target and islands an
unmarked one; the island descriptor moved into `src/runtime/dom.ts` so the
core runtime creates it without React, and `src/runtime/react.ts` re-exports
`island` and renders it as before. A bridged wrapper returning a descriptor is
composed by `ReactiveChildren`; a native parent mounts it through the
registered island hook. When no React compatibility runtime is loaded, `lazy`
throws an error naming the fix instead of calling the component.

## Browser behavior

`test/vite-bridge-suspense.test.ts` now loads two lazy targets under the
bailed-out parent's React `Suspense`: `Dialog` compiles native and `Settings`
bails on `cross-module-hook`. After the chunk is released both mount once,
`Settings` shows the parent's prop and its own `useState`, clicking it updates
its state, retitling the parent updates its prop, and the page logs no
errors. On the unpatched runtime the same test never sees `.settings`.

`test/semantics.test.ts` covers a native parent whose lazy target is an
ordinary React component with state; `test/react-island.test.ts` covers the
issue's shape, a bailout loaded under a bailed-out parent's bridge.

## Verification

- `npm run typecheck`
- `npm test`: 1,177 passed, one optional Next-store suite skipped
- `npm run build`
- `npm pack --dry-run`
- `node bin/rfx.js examples/app.tsx --graph`

The release is `react-fgr` 0.2.34. `@react-fgr/next` stays at 0.1.14.
