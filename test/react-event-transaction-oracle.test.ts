/**
 * Immutable React 19.2.8 event/checkpoint oracle for #92.
 *
 * The ordinary differential harness runs in happy-dom and wraps React updates
 * in `act`, which erases the browser boundary this fixture measures. This app
 * instead dispatches a real Chromium event against independently served Vite
 * development and production React builds. The checked-in JSON is the oracle;
 * this test only recreates it and fails on any trace drift.
 */
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import puppeteer, { type Browser } from "puppeteer";
import { build as viteBuild, createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const oraclePath = join(repositoryRoot, "test/differential/fixtures/react-event-transaction-oracle.json");

interface Observation {
  reactVersion: string;
  reactDomVersion: string;
  reactDevBuild: boolean;
  buildMode: "development" | "production";
  strictMode: boolean;
  trace: string[];
  dom: string;
}

interface Oracle {
  schemaVersion: 1;
  sourceCommit: string;
  reactVersion: string;
  strictMode: false;
  cases: {
    "three-handler-error-checkpoint": Record<"development" | "production", Observation>;
  };
}

const APP = `
  import { StrictMode, createElement, useEffect, useLayoutEffect, useRef, useState, version } from "react";
  import { version as reactDomVersion } from "react-dom";
  import { createRoot } from "react-dom/client";

  const strictMode = false;
  const trace = [];
  const record = (entry) => trace.push(entry);
  const expectedEventError = new Error("event-boom");

  window.addEventListener("error", (event) => {
    record("window-error:" + (event.error?.message ?? event.message));
    if (event.error === expectedEventError) event.preventDefault();
  });

  function App() {
    const [n, setN] = useState(0);
    const mounted = useRef(false);

    useLayoutEffect(() => {
      if (mounted.current) record("layout:" + n);
    }, [n]);

    useEffect(() => {
      if (mounted.current) record("passive:" + n);
      else {
        mounted.current = true;
        window.__ready = true;
      }
    }, [n]);

    return (
      <section
        id="outer"
        onClickCapture={() => {
          record("error-capture:" + n);
          setN(1);
        }}
        onClick={() => {
          record("error-outer:" + n);
          setN(3);
        }}
      >
        <button
          id="target"
          onClick={() => {
            record("error-inner:" + n);
            setN(2);
            throw expectedEventError;
          }}
        >dispatch</button>
        <output id="value">{n}</output>
      </section>
    );
  }

  const app = <App />;
  createRoot(document.getElementById("root")).render(strictMode ? <StrictMode>{app}</StrictMode> : app);

  window.__runEventOracle = async () => {
    if (window.__eventOracleRan) throw new Error("event oracle may run only once per page");
    window.__eventOracleRan = true;
    trace.length = 0;
    const target = document.getElementById("target");
    const nativeTarget = () => record("native-target:dom=" + document.getElementById("value").textContent);
    target.addEventListener("click", nativeTarget);
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    target.removeEventListener("click", nativeTarget);
    record("after-dispatch:dom=" + document.getElementById("value").textContent);
    // This is the observed caller boundary, not a settling wait. A macrotask or
    // DOM-stability poll would erase #92's requirement that React 19.2.8's
    // discrete-event layout and passive work precede the caller's microtask.
    // Any environment or React patch that changes that order is oracle drift
    // and must fail rather than be normalized.
    await new Promise((resolve) => queueMicrotask(resolve));
    record("caller-microtask:dom=" + document.getElementById("value").textContent);
    return {
      reactVersion: version,
      reactDomVersion,
      reactDevBuild: Object.prototype.hasOwnProperty.call(createElement("div"), "_store"),
      buildMode: import.meta.env.MODE,
      strictMode,
      trace: [...trace],
      dom: document.getElementById("value").textContent,
    };
  };
`;

let browser: Browser | undefined;
let fixtureRoot: string | undefined;

beforeAll(async () => {
  fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), "react-fgr-event-oracle-")));
  await mkdir(join(fixtureRoot, "src"), { recursive: true });
  await symlink(join(repositoryRoot, "node_modules"), join(fixtureRoot, "node_modules"), "dir");
  await Promise.all([
    writeFile(join(fixtureRoot, "package.json"), JSON.stringify({ private: true, type: "module" })),
    writeFile(
      join(fixtureRoot, "index.html"),
      '<!doctype html><html><body><link rel="icon" href="data:," /><div id="root"></div>' +
        '<script type="module" src="/src/main.tsx"></script></body></html>',
    ),
    writeFile(join(fixtureRoot, "src/main.tsx"), APP),
  ]);
  // The page contains only this checked-in generated fixture and both servers
  // bind loopback. Existing repository Chromium tests use the same CI-safe
  // flag; no consumer or remote content is opened in this browser.
  browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
});

async function observe(origin: string): Promise<Observation> {
  const page = await browser!.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error: unknown) => {
    pageErrors.push(error instanceof Error ? error.message : String(error));
  });
  try {
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForFunction(() => (window as any).__ready === true, { timeout: 30_000 });
    const result = await page.evaluate(() => (window as any).__runEventOracle() as Promise<Observation>);
    // Let CDP deliver any pageerror raised during the final microtask before
    // the error channel is asserted and the page is closed.
    await page.evaluate(() => new Promise((resolveTask) => setTimeout(resolveTask, 0)));
    expect(pageErrors).toEqual([]);
    // Prove that the empty channel above is caused by the exact-object filter,
    // not by a disconnected Puppeteer listener or blanket error suppression.
    // This deliberate unrelated failure must still cross CDP as `pageerror`.
    await page.evaluate(() => {
      queueMicrotask(() => {
        throw new Error("oracle-pageerror-probe");
      });
    });
    await page.evaluate(() => new Promise((resolveTask) => setTimeout(resolveTask, 0)));
    expect(pageErrors).toHaveLength(1);
    expect(pageErrors[0]).toContain("oracle-pageerror-probe");
    return result;
  } finally {
    await page.close();
  }
}

async function developmentObservations(): Promise<Observation[]> {
  const server: ViteDevServer = await createServer({
    root: fixtureRoot!,
    configFile: false,
    logLevel: "silent",
    cacheDir: join(fixtureRoot!, ".vite-development"),
    plugins: [react()],
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  try {
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("event oracle dev server has no TCP port");
    const origin = `http://127.0.0.1:${address.port}/`;
    return [await observe(origin), await observe(origin)];
  } finally {
    await server.close();
  }
}

const contentTypes: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".map": "application/json",
};

async function staticServer(root: string): Promise<{ origin: string; server: HttpServer }> {
  const server = createHttpServer(async (request, response) => {
    try {
      const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      const relative = pathname === "/" ? "index.html" : pathname.slice(1);
      const body = await readFile(join(root, relative));
      response.writeHead(200, { "content-type": contentTypes[extname(relative)] ?? "application/octet-stream" });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("event oracle static server has no TCP port");
  return { origin: `http://127.0.0.1:${address.port}/`, server };
}

async function productionObservations(): Promise<Observation[]> {
  const outDir = join(fixtureRoot!, "dist");
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await viteBuild({
      root: fixtureRoot!,
      configFile: false,
      logLevel: "silent",
      cacheDir: join(fixtureRoot!, ".vite-production"),
      plugins: [react()],
      build: { outDir, emptyOutDir: true },
    });
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
  const served = await staticServer(outDir);
  try {
    return [await observe(served.origin), await observe(served.origin)];
  } finally {
    served.server.closeAllConnections();
    await new Promise<void>((resolveClose, reject) =>
      served.server.close((error) => (error ? reject(error) : resolveClose())),
    );
  }
}

describe("React 19.2.8 urgent event transaction oracle (#92)", () => {
  it("recreates the immutable development and production checkpoint trace", async () => {
    const oracle = JSON.parse(await readFile(oraclePath, "utf8")) as Oracle;
    expect(oracle).toMatchObject({
      schemaVersion: 1,
      sourceCommit: "413f732ac5fda8a3a64b40a274c78ca74f6645da",
      reactVersion: "19.2.8",
      strictMode: false,
    });

    const expected = oracle.cases["three-handler-error-checkpoint"];
    expect(expected.development).toMatchObject({
      reactVersion: oracle.reactVersion,
      reactDomVersion: oracle.reactVersion,
      reactDevBuild: true,
      buildMode: "development",
      strictMode: oracle.strictMode,
    });
    expect(expected.production).toMatchObject({
      reactVersion: oracle.reactVersion,
      reactDomVersion: oracle.reactVersion,
      reactDevBuild: false,
      buildMode: "production",
      strictMode: oracle.strictMode,
    });
    expect(await developmentObservations()).toEqual([expected.development, expected.development]);
    expect(await productionObservations()).toEqual([expected.production, expected.production]);
  }, 120_000);
});
