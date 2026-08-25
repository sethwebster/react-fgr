import { createHash } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, relative } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import puppeteer, { type Browser } from "puppeteer";
import { validateChatbotArmManifest, validateChatbotArmResults, type ChatbotArm, type ChatbotRunResult, type ExpectedOutcome, type PackageOverlay } from "./chatbot-arm-contract.js";
import { canonicalServerHtml, canonicalServerStructure } from "./canonical-artifacts.js";
import { canonicalRecordedInputs, recordedInputsIdentity } from "./recorded-inputs.js";

const [consumerRoot, packageRoot, armId] = process.argv.slice(2);
if (!consumerRoot || !packageRoot || !armId) {
  throw new Error("usage: tsx chatbot-arm-runner.ts <consumer-root> <package-root> <arm-id>");
}

const manifest = validateChatbotArmManifest(JSON.parse(readFileSync(new URL("./fixtures/chatbot-arm-manifest.json", import.meta.url), "utf8")));
const frozenResults = validateChatbotArmResults(
  JSON.parse(readFileSync(new URL("./fixtures/chatbot-arm-results.json", import.meta.url), "utf8")),
  manifest,
);
const selectedArm = manifest.arms.find((candidate) => candidate.id === armId);
if (!selectedArm) throw new Error(`unknown chatbot arm ${armId}`);
const arm: ChatbotArm = selectedArm;
const recording = JSON.parse(readFileSync(new URL("./fixtures/chatbot-weather.json", import.meta.url), "utf8"));
const canonicalInputs = canonicalRecordedInputs(recording);
const model = recording.events.filter((event: { channel: string }) => event.channel === "model");
const prompt = model[0].request.prompt as string;
const modelResponses = model.map((event: { response: unknown }) => event.response) as Array<Record<string, unknown>>;
const providerFinish = modelResponses.at(-1);
if (providerFinish?.type !== "finish" || providerFinish.finishReason !== "stop" || !providerFinish.usage) {
  throw new Error("recorded provider stream must end with the pinned stop/usage event");
}
const streamEvents = [
  { type: "start", messageId: "assistant-1" },
  { type: "start-step" },
  ...modelResponses.slice(0, -1),
  { type: "finish-step" },
  { type: "finish", finishReason: providerFinish.finishReason, usage: providerFinish.usage },
];
const sse = streamEvents.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
const weatherText = modelResponses
  .filter((response) => response.type === "text-delta")
  .map((response) => response.delta)
  .join("")
  .trimEnd();
const keyWarning = "react-warning:key-special-prop:Bridged";
const propSourceErrors = [
  keyWarning,
  "react-fgr: an internal signal source reached the `data-type` prop; a value crossed a compiled seam without being read. This is a react-fgr bug — please report it.",
];
const inputWaitByOutcome: Record<ExpectedOutcome, number> = {
  pass: 0,
  "empty-ssr": 0,
  "context-failure": 0,
  "context-failure-uncaught": 0,
  "prop-source-failure": 30_000,
  "server-prop-source-failure": 0,
  "renderable-failure": 0,
};

function assertNeverOutcome(outcome: never): never {
  throw new Error(`chatbot runner has no gate for outcome ${String(outcome)}`);
}

function canonicalBrowserError(message: string): string {
  if (message.includes("`key` is not a prop") && message.includes("Bridged")) return keyWarning;
  return message;
}

function digest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, item]) => [key, canonicalJson(item)]),
  );
}

function git(root: string, ...args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trimEnd();
}

function statusLines(root: string): string[] {
  return git(root, "status", "--porcelain=v1", "--untracked-files=all")
    .split("\n")
    .filter(Boolean);
}

function verifyOverlays(root: string, overlays: PackageOverlay[]): void {
  for (const overlay of overlays) {
    const actual = digest(readFileSync(join(root, overlay.path)));
    if (actual !== overlay.sha256) throw new Error(`${arm.id}: overlay ${overlay.path} has SHA-256 ${actual}`);
    const source = execFileSync("git", ["-C", root, "show", `${overlay.sourceCommit}:${overlay.path}`]);
    if (digest(source) !== overlay.sha256) throw new Error(`${arm.id}: overlay ${overlay.path} does not match ${overlay.sourceCommit}`);
  }
}

function collectFiles(root: string, path: string, files: string[]): void {
  const absolute = join(root, path);
  const stat = statSync(absolute);
  if (stat.isDirectory()) {
    for (const name of readdirSync(absolute).sort()) collectFiles(root, join(path, name), files);
  } else if (stat.isFile()) {
    files.push(path);
  }
}

function artifactHash(root: string, paths: string[]): string {
  const files: string[] = [];
  for (const path of paths) collectFiles(root, path, files);
  const hash = createHash("sha256");
  for (const path of files.sort()) {
    const bytes = readFileSync(join(root, path));
    hash.update(path.replaceAll("\\", "/"));
    hash.update("\0");
    hash.update(String(bytes.length));
    hash.update("\0");
    hash.update(bytes);
  }
  return hash.digest("hex");
}

function packageDirectory(entry: string, name: string): string {
  let current = dirname(entry);
  while (current !== dirname(current)) {
    try {
      const metadata = JSON.parse(readFileSync(join(current, "package.json"), "utf8"));
      if (metadata.name === name) return current;
    } catch {
      // Keep walking until the package root is found.
    }
    current = dirname(current);
  }
  throw new Error(`could not find installed package root for ${name}`);
}

function verifyProvenance(expectedArm: ChatbotArm): {
  consumerCommit: string;
  configSha256: string;
  consumerPackageSha256: string;
  consumerLockSha256: string;
  versions: { ai: string; next: string; react: string; "react-dom": string };
  determinismSha256: string;
  reactFgr: "0" | "1";
  packageCommit: string;
  packageOverlays: PackageOverlay[];
  coreArtifactsSha256: string;
  nextArtifactsSha256: string;
} {
  const consumerCommit = git(consumerRoot, "rev-parse", "HEAD");
  if (consumerCommit !== manifest.consumer.commit) throw new Error(`${arm.id}: consumer is ${consumerCommit}`);
  rmSync(join(consumerRoot, "react-fgr-census.json"), { force: true });
  const actualConsumerChanges = statusLines(consumerRoot).sort();
  const expectedConsumerChanges = [...manifest.consumer.allowedChanges].sort();
  if (JSON.stringify(actualConsumerChanges) !== JSON.stringify(expectedConsumerChanges)) {
    throw new Error(`${arm.id}: consumer changes are ${JSON.stringify(actualConsumerChanges)}`);
  }
  const configSha256 = digest(readFileSync(join(consumerRoot, manifest.consumer.configPath)));
  if (configSha256 !== manifest.consumer.configSha256) throw new Error(`${arm.id}: integration config has SHA-256 ${configSha256}`);
  const packageJson = JSON.parse(readFileSync(join(consumerRoot, "package.json"), "utf8"));
  packageJson.devDependencies["react-fgr"] = "file:<package-root>";
  packageJson.devDependencies["@react-fgr/next"] = "file:<package-root>/packages/next";
  const consumerPackageSha256 = digest(`${JSON.stringify(canonicalJson(packageJson), null, 2)}\n`);
  if (consumerPackageSha256 !== expectedArm.consumerPackageSha256) throw new Error(`${arm.id}: normalized consumer package.json has SHA-256 ${consumerPackageSha256}`);
  const absolutePackageRoot = packageRoot.replaceAll("\\", "/");
  const relativePackageRoot = relative(consumerRoot, packageRoot).replaceAll("\\", "/");
  const normalizedLock = readFileSync(join(consumerRoot, "pnpm-lock.yaml"), "utf8")
    .replaceAll(absolutePackageRoot, "<package-root>")
    .replaceAll(relativePackageRoot, "<package-root>");
  const consumerLockSha256 = digest(normalizedLock);
  if (consumerLockSha256 !== expectedArm.consumerLockSha256) throw new Error(`${arm.id}: normalized consumer lockfile has SHA-256 ${consumerLockSha256}`);
  const determinismPath = join(process.cwd(), manifest.determinism.path);
  const determinismSha256 = digest(readFileSync(determinismPath));
  if (determinismSha256 !== manifest.determinism.sha256) throw new Error(`${arm.id}: determinism preload has SHA-256 ${determinismSha256}`);

  const packageCommit = git(packageRoot, "rev-parse", "HEAD");
  if (packageCommit !== expectedArm.packageCommit) throw new Error(`${arm.id}: package checkout is ${packageCommit}`);
  verifyOverlays(packageRoot, expectedArm.packageOverlays);
  const expectedPackageChanges = expectedArm.packageOverlays.map((overlay) => ` M ${overlay.path}`).sort();
  const actualPackageChanges = statusLines(packageRoot).sort();
  if (JSON.stringify(actualPackageChanges) !== JSON.stringify(expectedPackageChanges)) {
    throw new Error(`${arm.id}: package changes are ${JSON.stringify(actualPackageChanges)}`);
  }

  const requireFromConsumer = createRequire(`${consumerRoot}/package.json`);
  const installedVersion = (name: string): string => {
    const root = packageDirectory(requireFromConsumer.resolve(name), name);
    return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version as string;
  };
  const versions = {
    ai: installedVersion("ai"),
    next: installedVersion("next"),
    react: installedVersion("react"),
    "react-dom": installedVersion("react-dom"),
  };
  if (JSON.stringify(versions) !== JSON.stringify(manifest.consumer.versions)) {
    throw new Error(`${arm.id}: resolved consumer versions are ${JSON.stringify(versions)}`);
  }
  const installedCore = packageDirectory(requireFromConsumer.resolve("react-fgr/runtime"), "react-fgr");
  const installedNext = packageDirectory(requireFromConsumer.resolve("@react-fgr/next"), "@react-fgr/next");
  const corePaths = ["package.json", "bin", "dist"];
  const nextPaths = ["package.json", "loader.cjs", "dist"];
  const coreArtifactsSha256 = artifactHash(packageRoot, corePaths);
  const installedCoreSha256 = artifactHash(installedCore, corePaths);
  if (installedCoreSha256 !== coreArtifactsSha256) throw new Error(`${arm.id}: installed react-fgr does not match the verified checkout`);
  const nextArtifactsSha256 = artifactHash(join(packageRoot, "packages/next"), nextPaths);
  const installedNextSha256 = artifactHash(installedNext, nextPaths);
  if (installedNextSha256 !== nextArtifactsSha256) throw new Error(`${arm.id}: installed @react-fgr/next does not match the verified checkout`);
  return {
    consumerCommit,
    configSha256,
    consumerPackageSha256,
    consumerLockSha256,
    versions,
    determinismSha256,
    reactFgr: expectedArm.reactFgr,
    packageCommit,
    packageOverlays: expectedArm.packageOverlays,
    coreArtifactsSha256,
    nextArtifactsSha256,
  };
}

async function unusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("could not allocate a local port");
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

async function waitForServer(origin: string, child: ChildProcess, logs: () => string): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${arm.id}: server exited ${child.exitCode}\n${logs()}`);
    try {
      const response = await fetch(origin, { redirect: "manual" });
      if (response.status > 0) return;
    } catch {
      // The port is not accepting connections yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${arm.id}: server did not become ready\n${logs()}`);
}

function processGroupExists(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // A detached child's numeric process-group id can be reused after every
    // member exits. EPERM then identifies an unrelated group that this runner
    // must neither wait on nor signal.
    if (code === "ESRCH" || code === "EPERM") return false;
    throw error;
  }
}

async function waitForProcessGroupExit(pid: number, timeout: number): Promise<boolean> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (!processGroupExists(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !processGroupExists(pid);
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (!child.pid || !processGroupExists(child.pid)) return;
  process.kill(-child.pid, "SIGTERM");
  if (await waitForProcessGroupExit(child.pid, 5_000)) return;
  process.kill(-child.pid, "SIGKILL");
  if (!await waitForProcessGroupExit(child.pid, 2_000)) throw new Error(`${arm.id}: server process group ${child.pid} survived SIGKILL`);
}

const provenance = verifyProvenance(arm);
const requireFromConsumer = createRequire(`${consumerRoot}/package.json`);
const { encode } = await import(pathToFileURL(requireFromConsumer.resolve("next-auth/jwt")).href);
const token = await encode({
  token: { email: "guest-1", sub: "guest-1", name: "Guest" },
  secret: "test-secret",
  salt: "authjs.session-token",
});
const cookie = `authjs.session-token=${token}`;
const port = await unusedPort();
const origin = `http://localhost:${port}`;
rmSync(join(consumerRoot, ".next"), { recursive: true, force: true });
const determinismPath = join(process.cwd(), manifest.determinism.path);
let logs = "";
const server = spawn("pnpm", ["dev", "--port", String(port)], {
  cwd: consumerRoot,
  detached: true,
  env: {
    AUTH_SECRET: "test-secret",
    HOME: process.env.HOME ?? "",
    LANG: "C.UTF-8",
    PATH: process.env.PATH ?? "",
    POSTGRES_URL: "postgres://invalid:invalid@127.0.0.1:1/unused",
    REACT_FGR: arm.reactFgr,
    NODE_OPTIONS: `--require=${determinismPath}`,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
const capture = (chunk: Buffer): void => { logs = `${logs}${chunk.toString("utf8")}`.slice(-20_000); };
server.stdout?.on("data", capture);
server.stderr?.on("data", capture);
let browser: Browser | undefined;

try {
  await waitForServer(origin, server, () => logs);
  const response = await fetch(`${origin}/`, { headers: { cookie }, redirect: "manual" });
  const serverHtml = await response.text();
  const responsePath = new URL(response.url).pathname;
  const chatRoute = response.status === 200 && responsePath === "/" && serverHtml.includes("pyodide");
  if (!chatRoute) throw new Error(`${arm.id}: expected HTTP 200 root chat layout, got status=${response.status} path=${responsePath}`);
  const canonicalHtml = canonicalServerHtml(serverHtml);
  const semanticHtml = canonicalServerStructure(serverHtml);
  const repeatResponse = await fetch(`${origin}/`, { headers: { cookie }, redirect: "manual" });
  const repeatServerHtml = await repeatResponse.text();
  const repeatCanonicalHtml = canonicalServerHtml(repeatServerHtml);
  const repeatSemanticHtml = canonicalServerStructure(repeatServerHtml);
  if (repeatCanonicalHtml !== canonicalHtml) {
    let index = 0;
    while (canonicalHtml[index] === repeatCanonicalHtml[index]) index++;
    throw new Error(`${arm.id}: repeated canonical server output differs at byte ${index}\nfirst=${JSON.stringify(canonicalHtml.slice(index - 160, index + 240))}\nsecond=${JSON.stringify(repeatCanonicalHtml.slice(index - 160, index + 240))}`);
  }
  if (repeatSemanticHtml !== semanticHtml) throw new Error(`${arm.id}: repeated semantic server structure differs`);
  const tokens = JSON.parse(canonicalHtml).tokens as Array<{ type: string; name?: string; marker?: string }>;
  const emptySlots: string[] = [];
  for (let index = 0; index <= tokens.length - 4; index++) {
    const slice = tokens.slice(index, index + 4);
    if (
      slice[0].type === "start" && slice[0].name === "fgr-slot" &&
      slice[1].type === "fgr-marker" && slice[1].marker === "&" &&
      slice[2].type === "fgr-marker" && slice[2].marker === "/&" &&
      slice[3].type === "end" && slice[3].name === "fgr-slot"
    ) {
      emptySlots.push("fgr-slot:&:/&");
    }
  }
  const inputInServerHtml = serverHtml.includes("multimodal-input");

  browser = await puppeteer.launch({ headless: true });
  const page = await browser.newPage();
  const browserErrors: string[] = [];
  let promptSubmitted = false;
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(canonicalBrowserError(message.text()));
  });
  page.on("pageerror", (error) => browserErrors.push(canonicalBrowserError(error instanceof Error ? error.message : String(error))));
  await page.setCookie({ name: "authjs.session-token", value: token, url: origin, httpOnly: true, sameSite: "Lax" });
  await page.setRequestInterception(true);
  const localHost = new URL(origin).host;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.host !== localHost) {
      void request.respond({ status: 204, body: "" });
    } else if (url.pathname === "/api/history") {
      void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ chats: [], hasMore: false }) });
    } else if (url.pathname === "/api/messages" || url.pathname === "/api/vote") {
      void request.respond({ status: 200, contentType: "application/json", body: "[]" });
    } else if (url.pathname === "/api/chat") {
      const body = request.postData() ?? "";
      promptSubmitted = request.method() === "POST" && body.includes(prompt);
      void request.respond({ status: 200, headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" }, body: sse });
    } else {
      void request.continue();
    }
  });

  await page.goto(`${origin}/`, { waitUntil: "networkidle0", timeout: 120_000 });
  const initialBodyText = await page.evaluate(() => document.body.innerText);
  const weatherInitiallyAbsent = !initialBodyText.includes(weatherText);
  await page.evaluate(`(() => {
    const expectedPrompt = ${JSON.stringify(prompt)};
    const expectedWeather = ${JSON.stringify(weatherText)};
    const trace = { promptObserved: false, weatherObserved: false, errorObserved: false, sample: 0, events: [] };
    const sample = function () {
      trace.sample += 1;
      const text = document.body.innerText;
      if (!trace.promptObserved && text.includes(expectedPrompt)) {
        trace.promptObserved = true;
        trace.events.push({ name: "prompt", sample: trace.sample });
      }
      if (!trace.weatherObserved && text.includes(expectedWeather)) {
        trace.weatherObserved = true;
        trace.events.push({ name: "weather", sample: trace.sample });
      }
      if (!trace.errorObserved && text.includes("This page couldn’t load")) {
        trace.errorObserved = true;
        trace.events.push({ name: "error-page", sample: trace.sample });
      }
    };
    sample();
    new MutationObserver(sample).observe(document.body, { childList: true, characterData: true, subtree: true });
    window.__fgrTrace = trace;
  })()`);
  let input = await page.$('[data-testid="multimodal-input"]');
  const inputWait = inputWaitByOutcome[arm.expected];
  if (!input && inputWait) {
    input = await page.waitForSelector('[data-testid="multimodal-input"]', { timeout: inputWait }).catch(() => null);
  }
  let weather = false;
  let promptBeforeWeather = false;
  if (input) {
    await input.type(prompt);
    await page.click('[data-testid="send-button"]');
    if (arm.expected === "pass" || arm.expected === "prop-source-failure" || arm.expected === "server-prop-source-failure") {
      await page.waitForFunction(
        (expectedPrompt, expectedWeather) => {
          const text = document.body.innerText;
          if (!text.includes(expectedPrompt) || !text.includes(expectedWeather)) return "";
          return JSON.stringify({ promptBeforeWeather: text.indexOf(expectedPrompt) < text.indexOf(expectedWeather) });
        },
        { timeout: 30_000 },
        prompt,
        weatherText,
      ).catch(() => undefined);
    } else if (arm.expected === "renderable-failure") {
      await page.waitForFunction(
        () => document.body.innerText.includes("This page couldn’t load"),
        { timeout: 30_000 },
      ).catch(() => undefined);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const bodyText = await page.evaluate(() => document.body.innerText);
  const observedTrace = await page.evaluate(
    () => (window as unknown as { __fgrTrace: { promptObserved: boolean; weatherObserved: boolean; errorObserved: boolean; events: Array<{ name: string; sample: number }> } }).__fgrTrace,
  );
  const promptObserved = observedTrace.promptObserved;
  weather = observedTrace.weatherObserved;
  const eventSample = (name: string): number => observedTrace.events.find((event) => event.name === name)?.sample ?? -1;
  promptBeforeWeather = eventSample("prompt") >= 0 && eventSample("prompt") < eventSample("weather");
  const errorObserved = observedTrace.errorObserved;
  const errorAfterWeather = eventSample("weather") >= 0 && eventSample("weather") < eventSample("error-page");
  const contextFailure = browserErrors.some((message) => message.includes("Cannot read properties of undefined (reading 'files')"));
  const errorPage = bodyText.includes("This page couldn’t load");

  if (!weatherInitiallyAbsent) throw new Error(`${arm.id}: weather text existed before the submitted trace`);
  const exactPropSourceErrors = JSON.stringify(browserErrors) === JSON.stringify(propSourceErrors);
  const renderableFailure = browserErrors.some((message) => message.includes("Objects are not valid as a React child (found: [object HTMLDivElement])"));
  switch (arm.expected) {
    case "pass":
      if (!input || !promptSubmitted || !promptObserved || !weather || !promptBeforeWeather || errorObserved || errorAfterWeather || browserErrors.length || errorPage || emptySlots.length !== 0) {
        throw new Error(`${arm.id}: expected passing ordered weather trace, got input=${!!input} weather=${weather} promptBeforeWeather=${promptBeforeWeather} emptySlots=${emptySlots.length} errorPage=${errorPage} body=${JSON.stringify(bodyText.slice(0, 500))} errors=${browserErrors.join(" | ")} server=${JSON.stringify(logs.slice(-2_000))}`);
      }
      break;
    case "empty-ssr":
      if (input || promptSubmitted || promptObserved || weather || promptBeforeWeather || errorObserved || errorAfterWeather || contextFailure || errorPage || emptySlots.length !== 1) {
        throw new Error(`${arm.id}: expected only the empty SSR signature, got input=${!!input} weather=${weather} emptySlots=${emptySlots.length} contextFailure=${contextFailure} errorPage=${errorPage}`);
      }
      break;
    case "context-failure":
      if (input || promptSubmitted || promptObserved || weather || promptBeforeWeather || !errorObserved || errorAfterWeather || !contextFailure || !errorPage || emptySlots.length !== 0) {
        throw new Error(`${arm.id}: expected only the #50 context failure after non-empty SSR`);
      }
      break;
    case "context-failure-uncaught":
      if (input || promptSubmitted || promptObserved || weather || promptBeforeWeather || errorObserved || errorAfterWeather || !contextFailure || browserErrors.length !== 1 || errorPage || emptySlots.length !== 0) {
        throw new Error(`${arm.id}: expected one uncaught context failure before input mount`);
      }
      break;
    case "prop-source-failure":
      if (inputInServerHtml || !input || !promptSubmitted || !promptObserved || !weather || !weatherInitiallyAbsent || !promptBeforeWeather || errorObserved || errorAfterWeather || contextFailure || !exactPropSourceErrors || errorPage || emptySlots.length !== 0) {
        throw new Error(`${arm.id}: expected the ordered client-only weather trace plus only the body-props source failure and key warning, got serverInput=${inputInServerHtml} input=${!!input} promptSubmitted=${promptSubmitted} promptObserved=${promptObserved} weather=${weather} weatherInitiallyAbsent=${weatherInitiallyAbsent} promptBeforeWeather=${promptBeforeWeather} errorObserved=${errorObserved} errorPage=${errorPage} emptySlots=${emptySlots.length} errors=${browserErrors.join(" | ")}`);
      }
      break;
    case "server-prop-source-failure":
      if (!inputInServerHtml || !input || !promptSubmitted || !promptObserved || !weather || !weatherInitiallyAbsent || !promptBeforeWeather || errorObserved || errorAfterWeather || contextFailure || !exactPropSourceErrors || errorPage || emptySlots.length !== 0) {
        throw new Error(`${arm.id}: expected the ordered server-input weather trace with an interactive input at the first query after settled navigation plus only the body-props source failure and key warning, got serverInput=${inputInServerHtml} input=${!!input} promptSubmitted=${promptSubmitted} promptObserved=${promptObserved} weather=${weather} weatherInitiallyAbsent=${weatherInitiallyAbsent} promptBeforeWeather=${promptBeforeWeather} errorObserved=${errorObserved} errorPage=${errorPage} emptySlots=${emptySlots.length} errors=${browserErrors.join(" | ")}`);
      }
      break;
    case "renderable-failure":
      if (!input || !promptSubmitted || !promptObserved || !weather || !promptBeforeWeather || !errorObserved || !errorAfterWeather || !renderableFailure || !errorPage || emptySlots.length !== 0) {
        throw new Error(`${arm.id}: expected observed prompt submission followed by the #51 renderable failure, got input=${!!input} promptSubmitted=${promptSubmitted} promptObserved=${promptObserved} weather=${weather} promptBeforeWeather=${promptBeforeWeather} renderableFailure=${renderableFailure} errorPage=${errorPage} emptySlots=${emptySlots.length} errors=${browserErrors.join(" | ")}`);
      }
      break;
    default:
      assertNeverOutcome(arm.expected);
  }

  const runResult: ChatbotRunResult = {
    schemaVersion: 1,
    arm: arm.id,
    expected: arm.expected,
    inputIdentity: recordedInputsIdentity(recording),
    normalizedInputsSha256: digest(canonicalInputs),
    provenance,
    server: {
      status: response.status,
      path: responsePath,
      chatRoute,
      bytes: Buffer.byteLength(serverHtml),
      canonicalSha256: digest(canonicalHtml),
      semanticSha256: digest(semanticHtml),
      emptySlotSignature: emptySlots,
      inputInServerHtml,
    },
    browser: {
      input: !!input,
      promptSubmitted,
      promptObserved,
      weather,
      weatherInitiallyAbsent,
      promptBeforeWeather,
      errorObserved,
      errorAfterWeather,
      contextFailure,
      errors: browserErrors,
      errorPage,
    },
  };
  const frozen = frozenResults.arms.find((artifact) => artifact.run.arm === arm.id)?.run;
  const stableResult = (result: ChatbotRunResult): ChatbotRunResult => ({
    ...result,
    server: { ...result.server, bytes: 0, canonicalSha256: "<run-specific>" },
  });
  if (!frozen || JSON.stringify(stableResult(runResult)) !== JSON.stringify(stableResult(frozen))) {
    throw new Error(`${arm.id}: live stable output does not exactly match the frozen arm artifact\nlive=${JSON.stringify(runResult)}\nfrozen=${JSON.stringify(frozen)}`);
  }
  process.stdout.write(`${JSON.stringify(runResult, null, 2)}\n`);
} finally {
  await browser?.close().catch(() => undefined);
  await stopServer(server);
}
