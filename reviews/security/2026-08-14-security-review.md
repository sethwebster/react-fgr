# Security review

> **Superseded** by [`2026-08-17-security-review.md`](./2026-08-17-security-review.md).
> Kept as the original 2026-08-14 point-in-time assessment. Finding IDs are
> unchanged; locations, evidence, and fix proposals in that later document are
> current.

> Point-in-time repository security assessment completed 2026-08-14. This is an
> audit report, not a claim that the package is vulnerability-free. No application
> behavior was changed as part of this review.

## Executive summary

The repository's overall risk is **High until RFX-SEC-001 is fixed**. The
fine-grained DOM runtime does not preserve two security behaviors supplied by
React DOM: it accepts script-bearing URLs and turns lowercase `on*` props into
executable inline event attributes. A component that was safe under React can
therefore become DOM XSS-prone after compilation.

No hard-coded secret was found, the production dependency tree has no known
advisory reported by npm, static JSX template data is escaped, and dynamic text
is inserted as text nodes. The remaining findings concern vulnerable development
dependencies, an exported raw-HTML primitive, and lower-risk benchmark/tooling
hardening.

| Severity | Count | Finding |
| --- | ---: | --- |
| Critical | 0 | None |
| High | 1 | RFX-SEC-001 |
| Medium | 2 | RFX-SEC-002, RFX-SEC-003 |
| Low | 3 | RFX-SEC-004, RFX-SEC-005, RFX-SEC-006 |

Recommended order: fix RFX-SEC-001 before publishing or using compiled output in
an application that renders attacker-influenced values; then update the test
toolchain and make `template()` internal; finally harden the benchmark utilities
and CI/repository controls.

## Scope and threat model

Reviewed surfaces:

- TypeScript compiler, JSX analysis and emitted DOM operations.
- Browser runtime, React compatibility boundary and public exports.
- CLI and Vite plugin.
- Tests, examples, benchmark server, browser automation and report generator.
- npm production and development dependency trees, lockfile and publication
  allowlist.
- Current tracked files and 37 reachable Git commits for high-confidence secret
  signatures.

Primary trust boundaries are application data entering JSX props/children,
compiler-generated code entering the DOM runtime, files passed to local CLI
tools, and third-party code executed during development and tests. The package
contains no backend, authentication, cookie, storage, network client,
`postMessage`, service worker, or production hosting configuration.

Severity reflects practical exposure in this repository, not merely an upstream
advisory's CVSS rating. Development-only and explicit local-tool inputs are
therefore rated below production browser code execution.

## High severity

### RFX-SEC-001: Lowered DOM props bypass React's URL and inline-handler protections

- **Rule ID:** REACT-URL-001, REACT-XSS-002, JS-XSS-004
- **Severity:** High
- **Urgency:** Fix before release or security-sensitive use.
- **Location:** `src/compiler/lower.ts:405-406`,
  `src/compiler/lower.ts:506-519`, `src/runtime/dom.ts:53-66`, and
  `src/runtime/dom.ts:138-158`.

**Evidence**

Dynamic JSX props are sent to `bindProp()` without a security classification:

```ts
if (prop.dynamic) {
  plan.ops.push({ kind: "bind", path, name: prop.name, value: accessor(expr(prop.value, env), env) });
}
```

The runtime recognizes only React-style, case-sensitive `onX` names as events.
Every other name and value reaches a generic `setAttribute()` call:

```ts
if (key.length > 2 && key.startsWith("on") && key[2] === key[2].toUpperCase()) {
  el.addEventListener(key.slice(2).toLowerCase(), value);
  continue;
}
// ...
else el.setAttribute(key, String(value));
```

A local proof compiled and mounted these components with attacker-controlled
props:

```tsx
function Link({ url }) {
  return <a href={url}>go</a>;
}

function Button({ payload }) {
  return <button onclick={payload}>go</button>;
}
```

With `url = "javascript:globalThis.__pwned=1"`, react-fgr emitted:

```html
<a href="javascript:globalThis.__pwned=1">go</a>
```

React 19.2.8 emitted a non-executable `javascript:throw new Error(...)` URL for
the same prop. With a string `onclick` payload, react-fgr emitted an inline event
handler while React omitted the attribute. The compiler therefore weakens the
security behavior of unchanged React source.

`applyProps()` also uses `for...in` without an own-property check. An inherited
lowercase event property can consequently reach the same sink after prototype
pollution.

**Impact**

An attacker who controls a URL prop can execute script in the application's
origin when a victim follows the link or submits the affected control. An
attacker-controlled lowercase `on*` string can execute when the corresponding
event fires. Successful exploitation can read or modify page data and perform
actions with the victim's browser privileges.

**Fix**

Centralize host-prop handling and match or exceed React DOM's behavior:

1. Reject script-bearing URL schemes, including whitespace/control-character
   obfuscations, for URL-bearing HTML and SVG attributes. Preserve intentionally
   supported relative and non-script schemes with an explicit per-attribute
   policy.
2. Reject every case-insensitive `on*` attribute unless it is routed through
   `addEventListener()` with a function value. Never serialize event-handler
   strings.
3. Iterate only own properties (`Object.keys()` or an explicit own-property
   check) in prop and style objects.
4. Add differential regression tests for `href`, `formAction`, SVG URL props,
   mixed-case/whitespace-obfuscated `javascript:` values, lowercase event names,
   non-function handlers, and inherited props. Compare compiled behavior with the
   supported React versions.

**Mitigation**

Applications should validate untrusted URLs before passing them to JSX and deploy
a strict Content Security Policy that does not allow inline script. This reduces
exposure but does not repair the compiler's semantic regression.

**False-positive notes**

This is reproduced, not pattern-only. Exploitation still requires attacker
influence over the prop value and an event or navigation that activates it.

## Medium severity

### RFX-SEC-002: Critical and high advisories remain in the development toolchain

- **Rule ID:** REACT-SUPPLY-001
- **Severity:** Medium
- **Urgency:** Upgrade before running development servers or test tooling on
  untrusted input.
- **Location:** `package.json:38-45`, `package-lock.json:1853-1866`,
  `package-lock.json:2467-2488`, `package-lock.json:2920-3006`, and
  `package-lock.json:3437-3494`.

**Evidence**

On 2026-08-14, `npm audit --json` reported five vulnerable packages: two
critical, one high and two moderate. The relevant locked versions are
`happy-dom@15.11.7`, `vitest@2.1.9`, nested `vite@5.4.21`, and nested
`esbuild@0.21.5`.

The advisories include:

- Happy DOM VM escape/RCE
  ([GHSA-37j7-fg3j-429f](https://github.com/advisories/GHSA-37j7-fg3j-429f)),
  credential disclosure
  ([GHSA-w4gp-fjgq-3q4g](https://github.com/advisories/GHSA-w4gp-fjgq-3q4g)),
  and code injection
  ([GHSA-6q6h-j7hj-3r64](https://github.com/advisories/GHSA-6q6h-j7hj-3r64)).
- Vitest UI arbitrary file read and execution
  ([GHSA-5xrq-8626-4rwp](https://github.com/advisories/GHSA-5xrq-8626-4rwp)).
- Nested Vite path disclosure issues, including
  [GHSA-fx2h-pf6j-xcff](https://github.com/advisories/GHSA-fx2h-pf6j-xcff),
  and the older esbuild development-server request issue
  ([GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99)).

`npm audit --omit=dev --json` reported zero production vulnerabilities. The
direct `vite@6.4.3` is outside the reported Vite ranges; the vulnerable Vite and
esbuild copies are pulled through Vitest. `npm ls --all` also reports an invalid
Vite peer relationship between the Vite 6 root and Vitest 2-era tooling.

**Impact**

The vulnerable packages execute only in development/test contexts, so they are
not shipped in react-fgr's production dependency graph. Exposure increases when
contributors run browser-like tests against untrusted content or expose a test/UI
server beyond loopback. Depending on the feature used, impact includes local code
execution, file disclosure or credential leakage.

**Fix**

- Upgrade `happy-dom` to at least `20.8.9`; npm currently proposes `20.11.2`.
- Upgrade `vitest` to at least `3.2.6`; npm currently proposes `4.1.10`, which
  should also remove the vulnerable nested Vite/esbuild copies and resolve the
  Vite peer mismatch.
- Regenerate the lockfile, run the entire test suite, and require a clean
  full-tree `npm audit` in CI.

**Mitigation**

Keep all development and test servers bound to loopback, do not enable the Vitest
UI against untrusted projects, and run only trusted test inputs until upgraded.
Production installs should omit development dependencies.

**False-positive notes**

The advisories and versions are confirmed, but configured project scripts do not
enable the Vitest UI, and all affected packages are marked development-only. That
reduced reachability is why this is rated Medium rather than Critical.

### RFX-SEC-003: A compiler-internal raw-HTML sink is publicly exported

- **Rule ID:** JS-XSS-001, REACT-DOM-001
- **Severity:** Medium
- **Urgency:** Address before documenting the runtime helpers as a supported
  public API.
- **Location:** `src/runtime/dom.ts:121-135` and `src/runtime/index.ts:20-34`.

**Evidence**

`template(html)` assigns its argument directly to `HTMLTemplateElement.innerHTML`
and is re-exported from the public `react-fgr/runtime` entry point:

```ts
export function template(html: string): () => Element {
  // ...
  host.innerHTML = html;
}
```

The normal compiler path is safe from simple markup breakout because
`src/compiler/lower.ts:321-327` escapes static text and quoted attribute values
before emitting a template. The exported function itself has no trusted type,
sanitizer or warning, however.

**Impact**

A consumer who treats `template()` as a general rendering helper and passes
attacker-controlled HTML introduces DOM XSS in the consuming application's
origin.

**Fix**

Remove `template` from the public runtime export, move it to an explicitly
internal compiler-runtime entry point, or require a branded/TrustedHTML-like value
that only the compiler emitter can create. If arbitrary rich HTML is an intended
feature, sanitize it with a reviewed allowlist sanitizer in a separately named
API.

**Mitigation**

Document that `template()` accepts compiler-generated trusted constants only,
and use CSP plus Trusted Types as defense in depth.

**False-positive notes**

No current compiler path sends runtime attacker input into this function. The
risk exists because the raw sink is part of the published API surface.

## Low severity

### RFX-SEC-004: Benchmark report generation does not contextually escape JSON data

- **Rule ID:** JS-XSS-001, JS-XSS-004
- **Severity:** Low
- **Urgency:** Fix before publishing reports generated from externally supplied
  artifacts.
- **Location:** `bench/driver/report-html.mjs:10-19`,
  `bench/driver/report-html.mjs:59-72`, and
  `bench/driver/report-html.mjs:221-225`.

**Evidence**

The generator reads a caller-selected `manifest.json` and `samples.json`. Its
`esc()` function encodes only `&` and `<`, even when used inside a quoted
attribute, and some JSON-derived values such as operation names, OS/version
fields and commit text are interpolated without escaping.

**Impact**

A malicious or modified result artifact can inject markup or event attributes
into `report.html`. The payload executes when a developer opens the report or if
the report is later hosted. The current tracked benchmark inputs contain only
locally generated values.

**Fix**

Validate the JSON against a strict schema and use context-specific escaping:
encode `&`, `<`, `>`, `"`, and `'` for HTML attributes, and encode all text-node
values. Prefer DOM construction or a templating library with automatic escaping.
Add a regression fixture containing markup and quote characters.

**Mitigation**

Treat benchmark artifacts as trusted local inputs and do not publish generated
HTML from pull requests or downloaded result bundles.

**False-positive notes**

This requires processing attacker-controlled benchmark JSON and then opening or
hosting the output; the normal benchmark run generates numeric and fixed-label
data locally.

### RFX-SEC-005: Benchmark metadata commands are assembled through a shell

- **Rule ID:** NODE-CMD-001
- **Severity:** Low
- **Urgency:** Opportunistic hardening.
- **Location:** `bench/driver/run.mjs:16-40`.

**Evidence**

The helper passes concatenated command strings to `execSync()`, including the
repository path derived from `import.meta.url`:

```js
const sh = (cmd) => execSync(cmd, { encoding: "utf8" }).trim();
commit: sh("git -C " + root + " rev-parse HEAD"),
```

**Impact**

If the checkout path contains shell metacharacters, running the benchmark can
execute unintended commands with the developer or CI account's privileges. An
attacker normally cannot choose that path, so practical exposure is low.

**Fix**

Replace the helper with `execFileSync()` and argument arrays, for example
`execFileSync("git", ["-C", root, "rev-parse", "HEAD"], ...)`. Invoke `sw_vers`
and `sysctl` the same way.

**Mitigation**

Run the benchmark only from a trusted checkout path without shell metacharacters.

**False-positive notes**

All command suffixes are constants; only the local installation path is variable.

### RFX-SEC-006: Continuous security and accidental-secret guardrails are absent

- **Rule ID:** REACT-SUPPLY-001, REACT-CONFIG-001
- **Severity:** Low
- **Urgency:** Add alongside the dependency upgrades.
- **Location:** repository-wide; `.gitignore:1-6` and absence of tracked CI or
  dependency-update configuration.

**Evidence**

The repository has a package lock and `prepublishOnly` build, but no tracked CI
workflow enforces `npm ci`, tests, typechecking, an audit threshold, or automated
dependency updates. `.gitignore` does not ignore common local secret files such as
`.env` and `.env.*`.

No high-confidence private-key or provider-token signature was found in current
tracked files or the 37 reachable commits. No lifecycle script is declared by the
root package, and the npm publication allowlist limits the tarball to `dist/`,
`bin/`, `README.md`, and `package.json`.

**Impact**

Known vulnerable tools can remain unnoticed, dependency/lockfile drift can reach
releases, and a future local environment file can be committed accidentally.

**Fix**

- Add CI that uses `npm ci`, `npm run typecheck`, `npm test`, `npm run build`, and
  an agreed `npm audit` policy.
- Enable automated dependency update review.
- Ignore `.env`, `.env.*`, npm debug logs and local coverage output while
  explicitly allowing a documented `.env.example` if needed.
- Add a dedicated secret scanner in CI and pre-commit; the signature scan in this
  review is not a substitute for entropy and provider-aware scanning.

**Mitigation**

Require lockfile review and run the verification commands manually before every
release.

**False-positive notes**

This is a prevention/control gap, not evidence of an existing leaked secret.

## Verified controls and non-findings

- Static template text and double-quoted attributes are escaped in
  `src/compiler/lower.ts:321-327` and used at `src/compiler/lower.ts:415-416`.
- Dynamic child primitives become text nodes in `src/runtime/dom.ts:177-194`; the
  reactive fast path writes `Text.data` at `src/runtime/dom.ts:235-240`.
- JSX spread props bail out to React rather than being guessed
  (`src/compiler/analyze.ts:273-280`).
- The benchmark server normalizes and bounds requested paths and listens on
  `127.0.0.1` (`bench/driver/serve.mjs:11-27`).
- No app network calls, credentialed requests, web-storage tokens, cross-window
  messaging, service workers, remote scripts, upload handling or auth decisions
  exist in the reviewed source.
- The root package has a lockfile, no root install lifecycle scripts and an npm
  publication `files` allowlist. `npm pack --dry-run --json` included 31 expected
  files and no source maps, tests, benchmark data or local artifacts.
- `npm audit --omit=dev --json` reported zero production vulnerabilities.
- The explicit uses of `new Function()` are test/benchmark harness evaluation of
  repository-owned compiled code and fixed operation predicates, not remote
  runtime input.
- Example and live-stat `innerHTML` calls currently consume fixed internal labels;
  they should be changed to safe DOM construction if those labels ever cross a
  user-controlled boundary.
- CSP and related response headers are not visible in this repository. The HTML
  files are local examples and benchmark artifacts, not a production deployment.
  If hosted, set CSP, clickjacking protection, `nosniff`, `Referrer-Policy`, and an
  appropriate `Permissions-Policy` at the serving edge.

## Verification performed

| Check | Result |
| --- | --- |
| `npm run build` | Passed |
| `npm run typecheck` | Passed |
| `npm test -- --run` | Passed: 97 tests in 5 files |
| Differential React/FGR URL and event-attribute proof | Reproduced RFX-SEC-001 |
| `npm audit --json` | 5 vulnerable dev packages: 2 critical, 1 high, 2 moderate |
| `npm audit --omit=dev --json` | 0 vulnerabilities |
| `npm ci --ignore-scripts --dry-run` | Lockfile/package manifest accepted |
| `npm ls --all --omit=optional` | Reported the Vitest/Vite peer mismatch noted in RFX-SEC-002 |
| `npm pack --dry-run --json` | Expected 31-file package; no unintended files |
| Current/history high-confidence secret signature scan | No matches |

## Limitations

- No deployment or edge configuration was present, so production response headers,
  TLS, access controls and hosting behavior were not testable.
- `gitleaks`, Semgrep, OSV-Scanner and Trivy were unavailable. The review used
  manual data-flow analysis, targeted pattern searches, npm's advisory service and
  a high-confidence signature scan; it did not perform a full entropy-based secret
  audit.
- No browser-matrix fuzzing, malicious corpus, third-party penetration test or
  formal verification was performed.
- Generated `dist/` output was rebuilt and package contents were inspected, but
  ignored build output and the pre-existing untracked `graphify-out/` directory
  are not source-of-truth review scope.

## Reference guidance

- [OWASP DOM-based XSS Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/DOM_based_XSS_Prevention_Cheat_Sheet.html)
- [OWASP Cross Site Scripting Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html)
- [OWASP NPM Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/NPM_Security_Cheat_Sheet.html)
- [MDN: `innerHTML` security considerations](https://developer.mozilla.org/en-US/docs/Web/API/Element/innerHTML#security_considerations)
- [npm audit documentation](https://docs.npmjs.com/cli/commands/npm-audit/)
