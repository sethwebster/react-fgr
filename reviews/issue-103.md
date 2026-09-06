# Issue #103 verification

The Vite plugin now generates React-to-compiled import adapters for components
already selected by an explicit `include` predicate. App source keeps its direct
named or default JSX imports and does not import `bridge`.

## Failure and repair

Before the fix, `test/vite-react-import-link.test.ts` built an ordinary React
parent that imported a compiled button. The production browser failed with
React error #31 for `[object HTMLButtonElement]`. `src/vite.ts` called
`linkReactModule` only when `experimentalTransparentIntegration` was enabled.

The plugin now runs the linker for ordinary application JSX and TSX modules in
every explicit-boundary build. The linker asks the sibling manifest for each
imported export's mode. It bridges native and compat exports while leaving a
bailout as a plain React component. Automatic dependency claiming and
accessor-backed hook spreads remain experimental. `src/compiler/react-link.ts`
returns its generated source map to Vite.

## Browser behavior

The production regression has no `bridge` text in its React parent source. It
tests a named import with an alias and a default import under Strict Mode. Both
compiled components mount, receive updated React props, preserve their DOM
nodes, and produce no browser errors. An exported component that bails remains
on React and keeps its own state. The emitted JavaScript map retains the
original React source.

An unchanged Crew checkout at `a087fd2` was built with a local packed candidate.
Its source contains no bridge imports. The build logged generated adapters for
`AsyncButton`, `HumanMessage`, `LiveTurn`, and `TimelineItem` in the React-owned
`conversation-viewport.jsx`. A production Chromium fixture rendered the earlier
history button plus optimistic, live, and durable turns with no page errors.

## Verification

- `npm run typecheck`
- `npm test`: 1,171 passed, one optional Next-store suite skipped
- Focused Vite, HMR, cross-module, client-boundary, and package-manifest tests:
  47 passed
- `npm run build`
- `node prototype/transparent-integration/run.mjs`
- `npm pack --dry-run`
- `node bin/rfx.js examples/app.tsx --graph`
- Standard demo: state, controlled inputs, context, list updates, and the React
  island worked; compiled `App` setup stayed at one
- Ecosystem demo: query results, store mutation, navigation, form submission,
  and compiled setup counts passed

The release is `react-fgr` 0.2.32. `@react-fgr/next` stays at 0.1.14.
