# Plan: ecosystem compatibility without per-library shims

Date: 2026-08-17. Status: WP-A and WP-B done; WP-C and WP-D open.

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
   build + report. Gate: all-or-nothing per package (any export that cannot
   compile natively → whole package islands, report lists which/why). No mixed
   seam inside a dependency boundary (context does not cross the bridge).
   Rejected: silent live-compilation of node_modules at bundle time.

Manifest may also gain per-export `redirect` (compat-layer pointer) as a
lighter alternative to the export condition; secondary.

## What actually blocks adoption: compiler coverage

Diagnostics on real libraries will refuse the same short list every time:

1. **forwardRef** — first item. Ubiquitous in component libs. React 19
   ref-as-prop makes unwrapping mechanical: compile inner fn with `ref` prop.
2. Context providers/consumers (must not cross a seam; native context needed).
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
- WP-C: `rfx compile-deps` with all-or-nothing gate + report. Open.
- WP-D: native context. Open — and it is what would let WP-B relax the
  all-or-nothing rule, since the rule exists because context cannot cross the
  bridge seam.

Resolved from WP-B (2026-08-17): the manifest carries an `abi`, `rfx build`
stamps it, and a consumer refuses a mismatch with a fatal diagnostic at both
call sites — a component listed `native` and a hook resolved as `compiled`. An
absent `abi` is the first convention, which is what pre-versioning manifests
factually are.
- Validation target: Motion hooks (`useMotionValue`, `useTransform`) compile
  natively; `motion.div` via hand-written condition entry over motion-dom;
  see `2026-08-17-animation-libs-followup.md`.
