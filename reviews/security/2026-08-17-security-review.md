# Security review

> **RFX-SEC-001 is fixed** (2026-08-17, after this review was written).
> `javascript:` URLs in `src`/`href`/`action`/`formAction`/`xlink:href` are
> neutralized and handler-shaped attribute names are dropped with a
> `miscased-handler` diagnostic — in static templates, dynamic bindings and
> `react-fgr/server` output — with parity against React 19.2.8 asserted in
> `test/differential/injection.test.ts`. RFX-SEC-002 through RFX-SEC-006 remain
> open. The finding text below is the assessment as written, unrevised.

> Revalidation of `reviews/security/2026-08-14-security-review.md`, current as
> of 2026-08-17 (`e3f4bc1`). This is an audit report, not a claim that the
> package is vulnerability-free. No application behavior was changed as part of
> this review. Finding IDs are stable with the 2026-08-14 assessment.

## Executive summary

Overall risk remains **High until RFX-SEC-001 is fixed**. Compiling React
source still drops two React DOM protections: script-bearing URLs are written
through to the DOM, and case-insensitive `on*` strings become inline event
attributes. A component that was safe under React 19.2.8 can become DOM
XSS-prone after compilation. The same sinks feed `react-fgr/server` HTML
output.

The 2026-08-14 findings were re-checked against the current tree. All six are
still valid. Line numbers, event naming (`reactEventName` in
`src/shared/dom-tables.ts`), function-valued form Actions, and server rendering
have moved; the holes have not. Production `npm audit --omit=dev` is still
clean. No hard-coded secret was re-scanned in history this pass.

| Severity | Count | Finding | Status |
| --- | ---: | --- | --- |
| Critical | 0 | None | — |
| High | 1 | RFX-SEC-001 | Open — reproduced 2026-08-16 |
| Medium | 2 | RFX-SEC-002, RFX-SEC-003 | Open |
| Low | 3 | RFX-SEC-004, RFX-SEC-005, RFX-SEC-006 | Open; 006 details stale |

Recommended order: fix RFX-SEC-001 before compiled output handles
attacker-influenced values; un-export `template()`; upgrade the test toolchain;
harden the benchmark HTML/shell helpers; add verify CI and `.env` ignores.

## Disposition vs 2026-08-14

| ID | 2026-08-14 | 2026-08-17 | Notes |
| --- | --- | --- | --- |
| RFX-SEC-001 | High, reproduced | **Confirmed** | Still High. Also `action` / `formAction` URL strings, static template bake, `OnClick` / `ONCLICK`. Function-valued form Actions are a separate, safe path. |
| RFX-SEC-002 | Medium | **Confirmed** | Same locked copies. Nested Vite advisory titles shifted; root `vite@6.4.3` is outside `<=6.4.2`. |
| RFX-SEC-003 | Medium | **Confirmed** | `template()` still public. Server `innerHTML` uses the same helper. |
| RFX-SEC-004 | Low | **Confirmed** | Reports are now hosted via GitHub Pages. `esc()` still misses quotes; more JSON fields are raw than the original listed. |
| RFX-SEC-005 | Low | **Confirmed** | Unchanged `execSync` string helper. |
| RFX-SEC-006 | Low | **Confirmed, details stale** | Pages CI exists but does not verify. `prepare` now runs the build. Pack is 49 files, still allowlisted. |

Stale 2026-08-14 claims, not new findings:

- Line numbers in that writeup.
- “No tracked CI” — `.github/workflows/benchmark-pages.yml` publishes the archive.
- “No root lifecycle scripts” — `package.json` has `"prepare": "npm run build"`.
- Pack file count 31 → 49 (HMR, shared tables, server, extra runtime).
- Event detection is no longer a raw `on` + uppercase check in `applyProps`; it is `reactEventName()`. Lowercase / mixed-case `on*` still fall through to `setAttribute`.

## Scope and threat model

Reviewed surfaces:

- TypeScript compiler, JSX analysis, template serialization, emitted DOM ops.
- Browser runtime, React compatibility boundary, public exports.
- Shared host-prop tables (`src/shared/dom-tables.ts`).
- Server renderer (`react-fgr/server`, `src/runtime/server-dom.ts`).
- CLI and Vite plugin.
- Tests (including `test/differential/`), examples, benchmark server, report generator, Pages archive.
- npm production and development trees, lockfile, publication allowlist.

Primary trust boundaries: application data entering JSX props/children;
compiler-generated markup entering `template()` / `setProp`; files passed to
local CLI tools; third-party code executed in development and tests; committed
benchmark JSON published to GitHub Pages.

The package still has no backend, authentication, cookie, storage, network
client, `postMessage`, service worker, or production hosting configuration
beyond the Pages workflow.

Severity reflects practical exposure here, not upstream CVSS. Development-only
and explicit local-tool inputs stay below production browser code execution.

## High severity

### RFX-SEC-001: Lowered DOM props bypass React's URL and inline-handler protections

- **Rule ID:** REACT-URL-001, REACT-XSS-002, JS-XSS-004
- **Severity:** High
- **Urgency:** Fix before release or security-sensitive use.
- **Location:** `src/compiler/lower.ts` (`serializeElement`, ~541–563),
  `src/compiler/analyze.ts:197-199` (`isHandlerProp`),
  `src/shared/dom-tables.ts:25-30` (`reactEventName`),
  `src/runtime/dom.ts:79-94` (`applyProps`),
  `src/runtime/dom.ts:283-304` (`setProp`),
  `src/runtime/semantics.ts:404-413` (function Actions; string URLs still call `applyProp`).

**Evidence**

CamelCase `onClick` / `onClickCapture` / `onDoubleClick` are mapped by
`reactEventName` and become `addEventListener` / `delegate`. Every other name,
including `onclick`, `OnClick`, and `ONCLICK`, reaches `setProp` →
`setAttribute`. Dynamic URL props go through `bindProp` with no classification.
Static URL / `on*` literals are baked into `template()` HTML:

```ts
if (prop.dynamic) {
  plan.ops.push({ kind: "bind", path, name: prop.name, value: accessor(...) });
  continue;
}
const literal = staticAttrText(prop.value);
if (literal === null || PROPERTY_PROPS.has(prop.name) || prop.name === "style") {
  plan.ops.push({ kind: "set", ... });
  continue;
}
plan.html.push(` ${attr}="${escapeAttr(literal)}"`);
```

```ts
// setProp tail
if (value == null || value === false) el.removeAttribute(key);
else if (value === true) el.setAttribute(key, "");
else el.setAttribute(key, String(value));
```

Differential proof, compiled and mounted against React 19.2.8
(`renderToStaticMarkup` / FGR `render`):

| Input | react-fgr | React 19.2.8 |
| --- | --- | --- |
| `href={javascript:globalThis.__pwned=1}` | live `javascript:` href | `javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')` |
| Static `href="javascript:…"` in `template()` | live `javascript:` href | same React block |
| `action` / `formAction` string URLs | live `javascript:` | blocked |
| leading space / newline / `JavaScript:` / `java\tscript:` | passed through | blocked |
| `onclick={"globalThis.__clicked=1"}` | `<button onclick="…">` | attribute omitted; React warns to use `onClick` |
| `onClick={fn}` | delegated listener (safe) | listener |

`applyProps` still uses `for...in`. An enumerable inherited `onclick` on
`Object.prototype` is written by `h()` / `svg()`. Compiled static templates do
not enumerate props, so they do not inherit that property.

Function-valued `<form action={fn}>` / `formAction={fn}` now go through
`formAction()` and never become URL attributes. A **string** `action` /
`formAction` still calls `applyProp` and is in scope for this finding.

Server rendering uses the same `setProp` / `template()` path.
`ServerElement.setAttribute` stores whatever it is given, so SSR HTML inherits
the hole. Static `javascript:` hrefs baked into a template never pass `setProp`.

**Impact**

An attacker who controls a URL prop can run script in the application's origin
when a victim follows the link or submits the control. An attacker-controlled
case-insensitive `on*` string runs when the event fires. Successful
exploitation can read or modify page data and act with the victim's privileges.

**Surgical fix**

One sanitizer, shared. Do not change `isHandlerProp`. Do not treat `opacity` as
an event (`opacity`.startsWith(`on`)). Do not route a dynamic `href` through
one-shot `applyProp`.

1. Add to `src/shared/dom-tables.ts` (compiler and runtime already import it):

```ts
const JS_PROTOCOL =
  /^[\u0000-\u001F ]*j[\r\n\t]*a[\r\n\t]*v[\r\n\t]*a[\r\n\t]*s[\r\n\t]*c[\r\n\t]*r[\r\n\t]*i[\r\n\t]*p[\r\n\t]*t[\r\n\t]*:/i;

export const BLOCKED_JS_URL =
  "javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')";

const URL_ATTRS = new Set(["href", "src", "action", "formaction", "xlinkhref", "xlink:href"]);

export function isUrlAttr(name: string) {
  return URL_ATTRS.has(name.toLowerCase());
}

/** HTML event content attributes are case-insensitive. `opacity` is the SVG collision. */
export function isEventAttribute(name: string) {
  const lower = name.toLowerCase();
  return lower.startsWith("on") && lower.length > 2 && lower !== "opacity";
}

export function sanitizeUrl(url: string) {
  return JS_PROTOCOL.test(url) ? BLOCKED_JS_URL : url;
}
```

Regex, replacement string, and URL list match React 19.2.8 (`src`, `href`,
`action`, `formAction`, `xlinkHref`). Do not add `poster`, `cite`, `srcDoc`, or
`data:`.

2. `applyProps`: iterate `Object.keys(props)`. After `reactEventName`, skip
   non-function listeners; `continue` on remaining `isEventAttribute` names so
   lowercase `onclick={fn}` is not treated as a reactive accessor.

3. `setProp`: keep null/false/true handling. Before the string
   `setAttribute`, `if (isEventAttribute(key)) return;` and
   `sanitizeUrl` for `isUrlAttr`. Same write covers client DOM and
   `ServerElement`.

4. `delegate`: ignore a non-function handler. Style object loops: `Object.keys`.

5. In `serializeElement`, extend **only** the existing set-vs-bake predicate
   (~557). Do not insert a branch before `if (prop.dynamic)`:

```ts
if (
  literal === null ||
  PROPERTY_PROPS.has(prop.name) ||
  prop.name === "style" ||
  isUrlAttr(prop.name) ||
  isEventAttribute(prop.name)
) {
  plan.ops.push({ kind: "set", path, name: prop.name, value: expr(prop.value, env, e) });
  continue;
}
```

Dynamic `href={url}` stays `bindProp` → `setProp`. Static `href="javascript:…"`
becomes `applyProp` → `setProp` instead of a trusted template string.

6. Tests in `test/differential/dom.test.ts` or
   `test/differential/security.test.ts` via `differential()`:

   - `href` / `action` / `formAction` + `javascript:`, `JavaScript:`, leading
     space/newline, `java\tscript:` → React’s blocked URL
   - `https://`, `/path`, `#hash`, `mailto:` unchanged
   - `onclick` / `OnClick` / `ONCLICK` strings → no attribute
   - existing `onClick` / `onClickCapture` / `onDoubleClick` tests stay green
   - `onClick={string}` → no attribute, no throw
   - `<circle opacity={0.5} />` kept
   - `h("div", { id })` after enumerable `Object.prototype.onclick` → no `onclick`

   Destructured compiled props are accessors. Prefer literal fixtures. Passing
   a raw string into `readInput` throws (`readInput` treats non-functions as
   sources).

**Mitigation**

Validate untrusted URLs before JSX. Deploy a CSP that does not allow inline
script. Neither repairs the compiler regression.

**False-positive notes**

Reproduced, not pattern-only. Exploitation still needs attacker influence over
the prop and a navigation or event that activates it. `onClick={fn}` is not the
event XSS; lowercase / mixed-case `on*` is. The High rating is carried by URL
props.

## Medium severity

### RFX-SEC-002: Critical and high advisories remain in the development toolchain

- **Rule ID:** REACT-SUPPLY-001
- **Severity:** Medium
- **Urgency:** Upgrade before running development servers or test tooling on
  untrusted input.
- **Location:** `package.json` devDependencies; lockfile copies below.

**Evidence**

2026-08-17 `npm audit --json`: 2 critical, 1 high, 2 moderate. Locked:

- `happy-dom@15.11.7`
- `vitest@2.1.9`
- nested `vite@5.4.21` + `esbuild@0.21.5` (via Vitest)
- root `vite@6.4.3` + `esbuild@0.25.12` (outside current `vite <=6.4.2`)

Advisories still include Happy DOM VM escape / credential / code-injection
issues, Vitest UI arbitrary file read/execution, and nested Vite/esbuild
development-server issues. Current Vite titles include optimized-deps `.map`
traversal, launch-editor NTLM disclosure, and `server.fs.deny` bypass.

`npm audit --omit=dev --json`: 0. Scripts are `vitest run` / `vitest` — no UI.

**Impact**

Dev/test only; not shipped in the production graph. Exposure rises if
contributors run browser-like tests on untrusted content or expose a test/UI
server past loopback.

**Surgical fix**

```bash
npm install -D happy-dom@20.11.2 vitest@4.1.10
```

`vitest@3.2.6` is the GHSA-5xrq-8626-4rwp floor; **4.1.10** is preferred if it
drops the nested Vite 5 / esbuild 0.21.5 copies. Confirm with `npm ls vite
esbuild` and a full `npm test`. `happy-dom@20` is a major; expect env fallout.
Do not change production dependencies. Do not enable Vitest UI.

**Mitigation**

Bind dev servers to loopback. Do not run Vitest UI against untrusted projects.
Production installs omit devDependencies.

**False-positive notes**

Advisories and versions confirmed. Unreachable UI and dev-only marking keep
this at Medium.

### RFX-SEC-003: A compiler-internal raw-HTML sink is publicly exported

- **Rule ID:** JS-XSS-001, REACT-DOM-001
- **Severity:** Medium
- **Urgency:** Address before documenting runtime helpers as a supported public
  API.
- **Location:** `src/runtime/dom.ts:271-280`, `src/runtime/index.ts:57`,
  `src/runtime/server-dom.ts:175-177`.

**Evidence**

`template(html)` assigns its argument to `innerHTML` (client
`HTMLTemplateElement`, or `ServerElement.innerHTML` when rendering to HTML)
and is re-exported from `react-fgr/runtime`. Static compiler text/attrs are
escaped in `escapeText` / `escapeAttr` before emit. The function itself has no
trusted type, sanitizer, or warning.

**Impact**

A consumer who treats `template()` as a general HTML helper and passes
attacker-controlled markup introduces DOM XSS (or SSR HTML injection) in the
consuming origin.

**Surgical fix**

Un-export; do not add an HTML sanitizer.

1. `src/runtime/internal.ts`: `export * from "./index.js"; export { template } from "./dom.js";`
2. Drop `template` from `src/runtime/index.ts`.
3. `package.json` exports: `"./runtime/internal": "./dist/runtime/internal.js"`.
4. Default `runtimeModule` → `react-fgr/runtime/internal` in
   `src/compiler/index.ts:81`, `src/vite.ts:189`, `src/cli.ts:73` and `:158`.
5. Point every in-repo `runtimeModule` / inject runtime at the internal entry,
   or `inject:true` tests lose `template`:
   - `test/harness.ts`
   - `test/hmr.test.ts`
   - `examples/*/vite.config.ts`, `examples/ecosystem/vite.config.ts`
   - `bench/toolchain/vite.config.mjs`
   - `prototype/transparent-integration/vite.config.ts`

`import { render } from "react-fgr/runtime"` stays valid. Emitted code imports
`template` from the internal specifier. A determined consumer can still
deep-import it; the name is the warning.

**Mitigation**

Document `template()` as compiler-only. CSP + Trusted Types as defense in
depth.

**False-positive notes**

No current compiler path sends runtime attacker input into `template()`. The
risk is the published sink. After RFX-SEC-001, the compiler also stops emitting
`javascript:` / `on*` into the HTML string.

## Low severity

### RFX-SEC-004: Benchmark report generation does not contextually escape JSON data

- **Rule ID:** JS-XSS-001, JS-XSS-004
- **Severity:** Low
- **Urgency:** Fix before publishing reports generated from externally supplied
  artifacts.
- **Location:** `bench/driver/report-html.mjs` (`esc` ~26; interpolations
  throughout the page template).

**Evidence**

`esc()` encodes only `&` and `<`. Used inside quoted `data-tip="..."`.
JSON-derived fields interpolated without `esc`:

- `op` (keys of `timed`)
- gate step names `s`
- `man.os`, `man.commit`
- `<title>` / some uses of `man.timestamp`
- `man.versions.react`, `man.versions["solid-js"]`
- `man.samples`, `man.cpuThrottle` if not coerced to `Number`

Quote-breakout is real:

```html
<!-- data-tip="${esc('x" onfocus=alert(1) autofocus dummy="')}" -->
<rect data-tip="x" onfocus=alert(1) autofocus dummy=": median 1"/>
```

`.github/workflows/benchmark-pages.yml` now deploys `bench/results` to GitHub
Pages (main only). A hostile committed `samples.json` / `manifest.json` becomes
a hosted XSS. PRs do not deploy Pages.

**Surgical fix**

```js
const esc = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
```

Wrap every JSON-derived string listed above. Leave `LABEL[t]` (fixed map) and
`fmt()` numeric output. Add a fixture op name `x"><img onerror=alert(1) x="`
and assert it does not survive. No schema, no template library.

**Mitigation**

Treat artifacts as trusted local inputs. Do not merge or host report HTML from
untrusted bundles.

**False-positive notes**

Requires attacker-controlled benchmark JSON and then opening or hosting the
output. Normal runs generate numeric and fixed-label data locally.

### RFX-SEC-005: Benchmark metadata commands are assembled through a shell

- **Rule ID:** NODE-CMD-001
- **Severity:** Low
- **Urgency:** Opportunistic hardening.
- **Location:** `bench/driver/run.mjs:33-44`.

**Evidence**

```js
const sh = (cmd) => execSync(cmd, { encoding: "utf8" }).trim();
commit: sh("git -C " + root + " rev-parse HEAD"),
```

`root` comes from `import.meta.url`. Suffixes are constants.

**Impact**

A checkout path with shell metacharacters can run unintended commands as the
developer or CI user. An attacker normally cannot choose that path.

**Surgical fix**

```js
import { execFileSync } from "node:child_process";
const sh = (bin, args) => execFileSync(bin, args, { encoding: "utf8" }).trim();
commit: sh("git", ["-C", root, "rev-parse", "HEAD"]),
```

Same for `git status`, `sw_vers`, and `sysctl` (macOS-only, as today).

**Mitigation**

Run the benchmark only from a trusted path without shell metacharacters.

**False-positive notes**

Only the local installation path is variable.

### RFX-SEC-006: Continuous security and accidental-secret guardrails are incomplete

- **Rule ID:** REACT-SUPPLY-001, REACT-CONFIG-001
- **Severity:** Low
- **Urgency:** Add alongside the dependency upgrades.
- **Location:** repository-wide; `.gitignore`; `.github/workflows/`.

**Evidence**

Still true: no CI job runs `npm ci`, typecheck, tests, or `npm audit`.
`.gitignore` does not ignore `.env` / `.env.*`. No secret scanner in CI or
pre-commit.

Now also true: Pages workflow exists (archive index only). `prepare` runs
`npm run build`. `files` allowlist is still `dist`, `bin`, `README.md`;
`npm pack --dry-run` is 49 expected files, no tests or bench artifacts.

This pass did not repeat the 2026-08-14 historical secret-signature scan.

**Impact**

Vulnerable tools can linger, lockfile drift can reach a release, a future
`.env` can be committed.

**Surgical fix**

- `.gitignore`: `.env`, `.env.*`, `!.env.example`
- `.github/workflows/verify.yml`: `npm ci`, `typecheck`, `test`, `build`,
  `npm audit --omit=dev` (full-tree audit after RFX-SEC-002)

Defer Dependabot and gitleaks. Do not remove `prepare`.

**Mitigation**

Lockfile review and the verification commands before every release.

**False-positive notes**

A control gap, not evidence of a leaked secret.

## Verified controls and non-findings

- Static template text and double-quoted attributes are escaped
  (`escapeText` / `escapeAttr` in `src/compiler/lower.ts`).
- Dynamic child primitives become text nodes; the reactive fast path writes
  `Text.data`.
- JSX spread props bail out to React rather than being guessed.
- CamelCase host events go through `reactEventName` → `delegate` /
  `addEventListener`, including capture and `onDoubleClick`. Covered by
  `test/differential/dom.test.ts`.
- Function-valued form Actions are intercepted and never serialized as URLs.
- Benchmark server normalizes paths and listens on `127.0.0.1`
  (`bench/driver/serve.mjs`).
- No app network calls, credentialed requests, web-storage tokens,
  cross-window messaging, service workers, remote scripts, upload handling, or
  auth decisions in reviewed source.
- Lockfile present; `prepublishOnly` blocks registry publish; `files`
  allowlist. Pack contents inspected 2026-08-17 (49 files).
- `npm audit --omit=dev --json`: 0.
- `new Function()` uses are test/benchmark evaluation of repository-owned
  compiled code, not remote input.
- `dangerouslySetInnerHTML` is not implemented as HTML; it would stringify as
  an attribute.
- Example / live-stat `innerHTML` calls currently consume fixed internal
  labels.
- CSP and related headers are not in this repository. Local HTML is examples
  and bench artifacts. If hosted, set CSP, clickjacking protection, `nosniff`,
  `Referrer-Policy`, and `Permissions-Policy` at the edge.
- Server rendering has no hydration. Islands are refused on the server. That
  is a completeness limit, not a finding, except that SSR HTML still carries
  RFX-SEC-001.

## Verification performed

| Check | Result |
| --- | --- |
| Differential React/FGR URL and event-attribute proof | Reproduced RFX-SEC-001 (2026-08-16) |
| `onclick` / static `href` compiled output | `bindProp` / `template("<a href=\"javascript:…\">")` |
| `npm audit --json` (2026-08-17) | 5 vulnerable dev packages: 2 critical, 1 high, 2 moderate |
| `npm audit --omit=dev --json` | 0 |
| Locked happy-dom / vitest / nested vite+esbuild | Unchanged from 2026-08-14 |
| `npm pack --dry-run --json` | 49 expected files |
| `.gitignore` / CI / `prepare` | Confirmed current state of RFX-SEC-006 |
| Historical secret-signature scan | Not repeated this pass |

## Recommended PR split

| PR | Scope |
| --- | --- |
| 1 | **RFX-SEC-001** — `dom-tables.ts` + `dom.ts` + `lower.ts` + differential tests |
| 2 | **RFX-SEC-003** — internal entry + every `runtimeModule` / harness path |
| 3 | **RFX-SEC-002** — `happy-dom` + `vitest` lockfile |
| 4 | **RFX-SEC-004 + 005** — `report-html.mjs` + `run.mjs` |
| 5 | **RFX-SEC-006** — gitignore + verify workflow |

PR 1 is the only one that must land before compiled output (client or server)
handles attacker-influenced URLs or `on*` strings.

## Open questions

- Blocked `javascript:` URL: keep React’s exact `throw new Error(...)` string
  (needed for differential parity), or `removeAttribute`?
- Vitest: 3.2.6 (advisory floor) or 4.1.10 (clears nested Vite)?
- Public runtime after 003: drop only `template`, or also `h` / `bindProp` /
  `applyProp`? (001 makes the latter safe.)
- CI audit: `--omit=dev` until 002, or fail the full tree now?

## Limitations

- No deployment or edge configuration was present beyond Pages, so TLS, access
  controls, and production response headers were not testable.
- `gitleaks`, Semgrep, OSV-Scanner and Trivy were not run. This pass used
  manual data-flow analysis, the 2026-08-16 differential proof, and npm’s
  advisory service. It did not repeat the 2026-08-14 entropy/signature secret
  scan.
- No browser-matrix fuzzing, malicious corpus, third-party pentest, or formal
  verification.
- Generated `dist/` was not treated as source of truth.

## Reference guidance

- [OWASP DOM-based XSS Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/DOM_based_XSS_Prevention_Cheat_Sheet.html)
- [OWASP Cross Site Scripting Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html)
- [OWASP NPM Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/NPM_Security_Cheat_Sheet.html)
- [MDN: `innerHTML` security considerations](https://developer.mozilla.org/en-US/docs/Web/API/Element/innerHTML#security_considerations)
- [npm audit documentation](https://docs.npmjs.com/cli/commands/npm-audit/)
- React 19.2.8 `sanitizeURL` / `isJavaScriptProtocol` in
  `node_modules/react-dom/cjs/react-dom-client.development.js` (~3166, ~25135)
