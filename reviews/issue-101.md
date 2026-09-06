# Issue #101 verification

Direct view-position calls to local JSX helpers now mount once and receive a
live argument tuple. Refreshing a keyed item updates the helper's bindings
without replacing its loaded avatar image. The initial regression failed at
`expect(view.find("img")).toBe(avatar)` before the compiler change.

## Boundary

The change is in `src/compiler/analyze.ts`, `src/compiler/ir.ts`, and
`src/compiler/lower.ts`. No runtime API or consumer source rewrite is required.
The analyzer marks direct local calls and reactive helper parameters. The
lowerer generates a live implementation plus the existing plain-value
`renderProp` adapter for callers in other components.

In the production fixture, `/src/fgr/` belongs to react-fgr and is excluded
from the React plugin. `Avatar` and `App` report `native`, with no accepted
islands or bailouts. Raw `App` crosses into React through the module-scope
`Roster = bridge(App)` wrapper in the React-owned entry. Development StrictMode
is covered separately by the differential test. Named helpers passed to both
native and deliberately bailed-out `List` callers retain their plain-value
calling convention.

## Checks

- `npm ci` installed the committed lockfile and ran the build.
- `npm run typecheck` and `npm run build` passed. There is no lint script.
- `npm test` passed 1,170 tests, including the ecosystem demo and compiled-module
  HMR tests. The optional Next-store suite was skipped because its dependencies
  are not installed.
- `npx vitest run test/local-helper-refresh.test.ts` passed all five focused tests.
- `npx vitest run test/local-helper-browser.test.ts` passed against a production
  Vite build and an uncached loopback image server.
- `npm pack --dry-run --cache /tmp/react-fgr-101-pack-cache` passed.
- `node bin/rfx.js examples/app.tsx --graph` passed. This invokes the repository's
  CLI directly, avoiding `npx` resolving the unrelated registry package.
- `npm run demo -- --host 127.0.0.1` passed a Chromium smoke check for controlled
  inputs, derived counts, keyed row identity, context, adding/filtering todos,
  the legacy React island, and one App setup. The unchanged demo lacks
  `/favicon.ico`, its only failed network request. The temporary server was stopped.

The production roster check retains four image nodes across equivalent
refreshes, text/status changes, selection, handle removal, and reorder, with no
additional image requests. A new avatar URL loads while retaining the image
node. Row removal and root disposal clean up the mounted avatars. Browser
console and request-failure checks pass. Hydration adopts the server image and
retains it through an update. React, native FGR, and a StrictMode React bridge
agree on the roster's content, identity, and refresh/removal lifecycle.

## Changed files and remaining scope

Implementation files are listed above. Coverage is in
`test/local-helper-refresh.test.ts`, `test/local-helper-browser.test.ts`,
`test/differential/local-helper-refresh.test.ts`,
`test/fixtures/local-helper-roster.ts`, and `test/hydrate-claim-order.test.ts`.
`JOURNAL.md`, `reviews/STATUS.md`, and this report record the decisions and evidence.

Render props crossing another component still rematerialize on changed plain
arguments. This fix covers direct local-helper calls. The fix is prepared for private release `v0.2.31`; `@react-fgr/next` stays at
`0.1.14`.
