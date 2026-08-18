// @vitest-environment node
//
// Deliberately not happy-dom. The ssr environment runs in this process, and the
// bridge decides it is server-rendering by the absence of a `document` — a fake
// one here would leave every compiled subtree an empty host, which is exactly
// the hole this example exists to disprove. The DOM under test is Chromium's.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { type Browser } from "puppeteer";
import { createServer, type ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import reactFgr from "../src/vite.js";

/**
 * react-fgr inside a React Server Components graph.
 *
 * RSC is three module graphs at once, and the whole integration turns on
 * putting each file in exactly one of them:
 *
 *   - the `react-server` graph holds Server Components, which are React's and
 *     are never compiled;
 *   - `"use client"` names the seam React resolves across, so a compiled module
 *     carrying it publishes bridges rather than raw compiled functions;
 *   - the ssr and client graphs load that same module, and the markup one
 *     produced is adopted by the other.
 *
 * The browser pass at the bottom is the one that cannot be faked: a real
 * `@vitejs/plugin-rsc` dev server, a real Chromium, and the four claims that
 * matter — the compiled subtree is in the server's HTML, the client adopts
 * those exact nodes, a local update does not re-run the component, and a fresh
 * server render changes the props reaching it without disturbing either.
 */

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const CLIENT_MODULE = `"use client";
  import { useState } from "react";
  export function Counter({ label }) {
    const [n, setN] = useState(0);
    return <button onClick={() => setN(n + 1)}>{label} {n}</button>;
  }
  export default function Panel() { return <div><Counter label="in-module" /></div>; }
`;

describe("the client boundary", () => {
  it("publishes compiled components as bridges, and keeps the raw function for callers in the module", () => {
    const { code, componentModes } = compile(CLIENT_MODULE, { clientBoundary: true });

    // What leaves the module is a React component, under the same export names.
    expect(code).toMatch(/export \{ _\$bridge_Counter as Counter \}/);
    expect(code).toMatch(/export \{ _\$bridge_Panel as default \}/);
    expect(code).toMatch(/const _\$bridge_Counter = bridge\(Counter\)/);
    expect(code).toMatch(/import \{ bridge \} from "react-fgr\/runtime\/react"/);

    // Inside the module the compiled function is still called directly: the
    // seam is the export, not every reference.
    expect(code).toMatch(/insert\(_\$r, Counter\(\{/);

    // And an importer is told what it will actually receive.
    expect(componentModes).toEqual({ Counter: "bailout", default: "bailout" });

    // The directive still has to be the first thing in the file.
    expect(code.startsWith('"use client";')).toBe(true);
    expect(code.indexOf('"use client"')).toBeLessThan(code.indexOf("import"));
  });

  it("changes nothing in a build that has no server side", () => {
    const { code, componentModes } = compile(CLIENT_MODULE);
    expect(code).toMatch(/export function Counter\(props\)/);
    expect(code).not.toMatch(/bridge\(/);
    expect(componentModes).toEqual({ Counter: "native", default: "native" });
  });
});

describe("the react-server graph", () => {
  const context = () => ({ warn() {}, error(message: string): never { throw new Error(message); } });
  const source = `export function Server() { return <p>server</p>; }`;

  it("is left entirely alone", () => {
    const plugin = reactFgr();
    plugin.config({}, { command: "build", mode: "production" });

    // Nothing is added to it — a compiled package resolved through the
    // `react-fgr` condition has no business in a Server Component graph.
    expect(plugin.configEnvironment("rsc", { resolve: { conditions: ["react-server"] } })).toBeUndefined();

    const rsc = { ...context(), environment: { name: "rsc", config: { resolve: { conditions: ["react-server"] } } } };
    expect((plugin.transform as any).call(rsc, source, join(repositoryRoot, "Server.jsx"))).toBeNull();

    // The same file in the ssr graph is compiled as usual.
    const ssr = { ...context(), environment: { name: "ssr", config: { consumer: "server" } } };
    expect((plugin.transform as any).call(ssr, source, join(repositoryRoot, "Server.jsx"))?.code).toContain("template(");
  });

  it("turns the client boundary on for the whole build once it sees one", () => {
    const plugin = reactFgr();
    plugin.config({}, { command: "build", mode: "production" });
    plugin.configEnvironment("rsc", { resolve: { conditions: ["react-server"] } });

    const client = { ...context(), environment: { name: "client", config: { consumer: "client" } } };
    const result = (plugin.transform as any).call(client, CLIENT_MODULE, join(repositoryRoot, "Counter.jsx"));
    expect(result?.code).toMatch(/export \{ _\$bridge_Counter as Counter \}/);
  });
});

describe("the RSC example", () => {
  let browser: Browser | undefined;
  let server: ViteDevServer | undefined;
  let cacheDir: string | undefined;

  afterEach(async () => {
    await browser?.close();
    await server?.close();
    if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
    browser = undefined;
    server = undefined;
    cacheDir = undefined;
  });

  it("server-renders the compiled subtree, adopts it, and keeps it through a fresh server render", async () => {
    cacheDir = await mkdtemp(join(tmpdir(), "react-fgr-rsc-"));
    server = await createServer({
      configFile: join(repositoryRoot, "examples/rsc/vite.config.ts"),
      cacheDir,
      server: { port: 0 },
      logLevel: "warn",
    });
    await server.listen();
    const address = server.httpServer?.address();
    const port = typeof address === "object" && address ? address.port : server.config.server.port;
    const origin = `http://localhost:${port}`;

    // 1. The HTML the server sends. No browser involved, so this is exactly
    //    what a crawler or a slow connection sees: the compiled component's
    //    markup, with the props the Server Component passed it, rather than an
    //    empty host to be filled in after boot.
    const html = await (await fetch(`${origin}/`)).text();
    expect(html).toContain('<section id="counter">');
    expect(html).toContain('<p id="label">fine-grained</p>');
    expect(html).toContain('<span id="count">3</span>');
    expect(html).toContain('<span id="doubled">6</span>');

    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    const problems: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") problems.push(message.text());
    });
    page.on("pageerror", (error) => problems.push(String(error)));

    await page.goto(`${origin}/`, { waitUntil: "networkidle0" });
    await page.waitForFunction(() => (globalThis as any).__rscRefresh, { timeout: 20_000 });

    // Mark the node the server sent. If hydration rebuilt the subtree rather
    // than adopting it, the marker goes with the node it replaced.
    await page.evaluate(() => {
      (document.querySelector("#count") as HTMLElement).dataset.fromServer = "1";
    });

    const read = () =>
      page.evaluate(() => ({
        seed: document.querySelector("#seed")?.textContent,
        label: document.querySelector("#label")?.textContent,
        count: document.querySelector("#count")?.textContent,
        doubled: document.querySelector("#doubled")?.textContent,
        adopted: (document.querySelector("#count") as HTMLElement | null)?.dataset.fromServer ?? null,
        setups: (globalThis as any).__fgrSetups,
      }));

    expect(await read()).toEqual({
      seed: "1",
      label: "fine-grained",
      count: "3",
      doubled: "6",
      adopted: "1",
      setups: 1,
    });

    // 2. A local update: the two bound text nodes change and nothing else does.
    //    `setups` is how many times the compiled function has been *called*.
    await page.click("#bump");
    await page.click("#bump");
    await page.waitForFunction(() => document.querySelector("#count")?.textContent === "5");
    expect(await read()).toEqual({
      seed: "1",
      label: "fine-grained",
      count: "5",
      doubled: "10",
      adopted: "1",
      setups: 1,
    });

    // 3. A fresh RSC payload: React re-renders the entire tree above the seam
    //    and the compiled component is handed a new `label`. It must take the
    //    new prop, keep its own state, keep the server's DOM node, and still
    //    not re-run.
    await page.click("#refresh");
    await page.waitForFunction(() => document.querySelector("#seed")?.textContent === "2", { timeout: 20_000 });
    await page.waitForFunction(() => document.querySelector("#label")?.textContent === "no re-render");
    expect(await read()).toEqual({
      seed: "2",
      label: "no re-render",
      count: "5",
      doubled: "10",
      adopted: "1",
      setups: 1,
    });

    // 4. And it is still live afterwards.
    await page.click("#bump");
    await page.waitForFunction(() => document.querySelector("#count")?.textContent === "6");
    expect(await read()).toMatchObject({ count: "6", doubled: "12", adopted: "1", setups: 1 });

    expect(problems).toEqual([]);
  }, 60_000);
});
