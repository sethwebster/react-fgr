# Plan: ecosystem compatibility without per-library shims

Date: 2026-08-17. Status: WP-A through WP-D done (WP-C 2026-08-18).

## Problem

Manifests describe hook shapes only; bare-package components always island;
a hook entry runs non-islanded only when we compiled its body. Runtime-coupled
libs (Motion, router, form) therefore island wholesale. Writing per-library
shims does not scale to the ecosystem.

## Direction

The compiler is the tool; the from→to is a standard package export condition.

1. Library author runs rfx on their own source:
   `rfx build src --out dist/fgr --as <pkg>` → compiled ESM + manifest.
2. package.json:
   ```json
   { "exports": { ".": { "react-fgr": "./dist/fgr/index.js", "default": "./dist/index.js" } },
     "react-fgr": "./dist/fgr/manifest.json" }
   ```
3. Vite plugin adds `resolve.conditions: ["react-fgr"]`; consumers change
   nothing. Packages without the condition resolve to React build → island,
   as today.
4. Escape hatch: author hand-writes the `react-fgr` entry (or parts) binding
   their framework-agnostic core (motion-dom, @remix-run/router, form core).
   `--strict` = CI gate for them.
5. Consumer-side gap filler: `rfx compile-deps <pkgs>` → vendored `.fgr/`
   build + report listing which exports islanded and why. Originally gated
   all-or-nothing per package, because a mixed seam inside a dependency
   boundary would sever context; WP-D removed that constraint, so a package
   compiles as far as it can and the rest islands.
   Rejected: silent live-compilation of node_modules at bundle time.

Manifest may also gain per-export `redirect` (compat-layer pointer) as a
lighter alternative to the export condition; secondary.

## What actually blocks adoption: compiler coverage

Diagnostics on real libraries will refuse the same short list every time:

1. **forwardRef** — first item. Ubiquitous in component libs. React 19
   ref-as-prop makes unwrapping mechanical: compile inner fn with `ref` prop.
2. Context providers/consumers — resolved by WP-D; a provider and its consumer
   may now sit on opposite sides of a seam.
3. Class components (stay islands; document).
4. `cloneElement` / `Children.map` introspection.

## Work packages (proposed)

- WP-A: DONE (2026-08-17). forwardRef is unwrapped to React 19's ref-as-prop
  before the survey, so those units compile natively; `useImperativeHandle`
  takes callback refs. `test/differential/forward-ref.test.ts`.
- WP-B: DONE (2026-08-17). `rfx build <dir> --out <dir> [--as <pkg>]` compiles a
  tree and follows re-export barrels; manifests now carry component modes as
  well as hook shapes; the Vite plugin adds the `react-fgr` resolve condition
  and reads the `react-fgr` field of every installed dependency.
  `test/package-manifest.test.ts`.
- WP-C: DONE (2026-08-18). `rfx compile-deps <pkg…>` compiles the transpiled
  ESM a package actually ships into `node_modules/.fgr`, reports every export
  that stayed on React and why, and the Vite plugin routes only *compiled*
  importers to the result. The all-or-nothing gate is not enforced — see WP-D —
  but a package with a fatal diagnostic is not written at all.
  `test/compile-deps.test.ts`. What it exposed: coverage, not plumbing.
  `hook-params` and `reactive-statement` are most of every refusal.
- WP-D: DONE (2026-08-17). Context crosses the seam in both directions, so a
  package may ship a partial compiled build: its compiled and its islanded
  exports agree about the same provider.
  `test/differential/context-seam.test.ts`, `test/package-manifest.test.ts`
  ("a package whose exports are partly compiled and partly islanded").

Resolved from WP-B (2026-08-17): the manifest carries an `abi`, `rfx build`
stamps it, and a consumer refuses a mismatch with a fatal diagnostic at both
call sites — a component listed `native` and a hook resolved as `compiled`. An
absent `abi` is the first convention, which is what pre-versioning manifests
factually are.
- Validation target: Motion hooks (`useMotionValue`, `useTransform`) compile
  natively; `motion.div` via hand-written condition entry over motion-dom;
  see `2026-08-17-animation-libs-followup.md`.
