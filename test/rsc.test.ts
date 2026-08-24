// @vitest-environment happy-dom
//
// Deliberately happy-dom, which is the hostile environment for this test. The
// ssr environment runs in this process, so a fake `document` is present while
// the server renders — and the bridge used to read that as "I am in a browser"
// and emit an empty `<fgr-children>` host, silently, with no error. It now
// reads the declaration the build injects instead, so this passes; if that ever
// regresses to inferring the realm from `document`, this file fails first.
// (The DOM actually under test is still Chromium's, below.)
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
 * `@vitejs/plugin-rsc` dev server, a real Chromium, and the claims that matter
 * — the compiled cart is in the server's HTML, the client adopts those exact
 * nodes, shopping does not re-run any compiled component, and a whole fresh RSC
 * payload replaces the catalog above the seam while the cart underneath keeps
 * its contents, its DOM and its setup count.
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

    // Everywhere else React is deduped, because the bridge reads React's own
    // dispatcher and a second copy fails inside `Bridged` with no hint why.
    expect(plugin.configEnvironment("ssr", { consumer: "server" })?.resolve?.dedupe).toEqual(["react", "react-dom"]);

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

describe("the storefront example", () => {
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

  it("server-renders one page of the catalog, and keeps the compiled cart across every re-render", async () => {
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

    // 1. The HTML the server sends. No browser involved, so this is what a
    //    crawler or a slow connection sees: one page of the catalog, and the
    //    compiled cart's markup with it rather than an empty host.
    const html = await (await fetch(`${origin}/`)).text();
    expect(html).toContain('data-product="lamp"');
    expect(html).toContain('<p class="price">$89.00</p>');
    expect(html).toContain('<span id="cart-count">0</span>');
    expect(html).toContain('id="total">$0.00</dd>');
    expect(html).toContain('<section id="slot-shell" data-shell-count="0" style="display:contents">');
    expect(html).not.toContain("fgr-slot");

    // Pagination is the server's: page one carries four of fifteen products,
    // and the fifth is nowhere in the response.
    expect(html).toContain('<b id="range">1<!-- -->–<!-- -->4</b>');
    expect(html).not.toContain('data-product="clock"');
    expect(html).not.toContain("Untracked Desk Clock");

    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    const problems: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") problems.push(message.text());
    });
    page.on("pageerror", (error) => problems.push(String(error)));

    await page.goto(`${origin}/`, { waitUntil: "networkidle0" });
    await page.waitForFunction(() => (globalThis as any).__shopNavigate, { timeout: 20_000 });

    // Mark the cart the server sent. If any re-render rebuilds the subtree
    // rather than adopting it, the marker goes with the node it replaced.
    await page.evaluate(() => {
      (document.querySelector("#cart") as HTMLElement).dataset.fromServer = "1";
      (document.querySelector("#slot-shell") as HTMLElement).dataset.fromServer = "1";
    });

    const read = () =>
      page.evaluate(() => ({
        category: document.querySelector("#category")?.textContent,
        range: document.querySelector("#range")?.textContent,
        total: document.querySelector("#total-items")?.textContent,
        cards: [...document.querySelectorAll("[data-product]")].map((node) => (node as HTMLElement).dataset.product),
        current: document.querySelector(".page.current")?.textContent,
        prevDisabled: (document.querySelector("#prev") as HTMLButtonElement | null)?.disabled,
        nextDisabled: (document.querySelector("#next") as HTMLButtonElement | null)?.disabled,
        pageButtons: document.querySelectorAll("[data-page]").length,
        cartCount: document.querySelector("#cart-count")?.textContent,
        subtotal: document.querySelector("#subtotal")?.textContent,
        lines: [...document.querySelectorAll("[data-line]")].map((node) => (node as HTMLElement).dataset.line),
        adopted: (document.querySelector("#cart") as HTMLElement | null)?.dataset.fromServer ?? null,
        shellCount: (document.querySelector("#slot-shell") as HTMLElement | null)?.dataset.shellCount,
        shellAdopted: (document.querySelector("#slot-shell") as HTMLElement | null)?.dataset.fromServer ?? null,
        query: window.location.search,
        setups: (globalThis as any).__fgrSetups,
      }));

    // The components that stay mounted are set up once and never again.
    // `AddToCart` and `PickPanel` are deliberately not among them: each page
    // shows different products, and each category streams a different
    // recommendation, so those are real mounts rather than re-renders.
    const persistent = { Cart: 1, CategoryTabs: 1, Pager: 1, SlotShell: 1 };

    expect(await read()).toMatchObject({
      category: "all",
      range: "1–4",
      total: "15",
      cards: ["lamp", "mat", "tray", "riser"],
      current: "1",
      prevDisabled: true,
      nextDisabled: false,
      pageButtons: 4,
      cartCount: "0",
      lines: [],
      adopted: "1",
      shellCount: "0",
      shellAdopted: "1",
      query: "",
      setups: { ...persistent, AddToCart: 4, PickPanel: 1 },
    });

    // 1b. Streaming. The shell is sent before the recommendation resolves, so
    //     the first chunk carries a fallback and the whole catalog, and the
    //     compiled markup arrives in a later one. A server render is a single
    //     synchronous pass, so a compiled boundary cannot reveal itself there —
    //     the bridge suspends to React's boundary, which streams.
    const chunks: Array<{ at: number; fallback: boolean; settled: boolean }> = [];
    const streamed = await fetch(`${origin}/`);
    const decoder = new TextDecoder();
    const started = Date.now();
    for await (const chunk of streamed.body as unknown as AsyncIterable<Uint8Array>) {
      const text = decoder.decode(chunk, { stream: true });
      chunks.push({
        at: Date.now() - started,
        fallback: text.includes('id="pick-pending"'),
        settled: text.includes('id="pick-name"'),
      });
    }
    // The claim is the ordering, not which chunk boundary each lands on: the
    // fallback ships first and the content follows it, later in time.
    const fallbackAt = chunks.findIndex((chunk) => chunk.fallback);
    const settledAt = chunks.findIndex((chunk) => chunk.settled);
    expect(fallbackAt).toBeGreaterThanOrEqual(0);
    expect(settledAt).toBeGreaterThan(fallbackAt);
    expect(chunks[settledAt].at).toBeGreaterThan(chunks[fallbackAt].at);

    // 1c. Local compiled state in the slot shell survives every later payload.
    await page.evaluate(() => {
      document.querySelector("#slot-shell")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await page.waitForFunction(
      () => (document.querySelector("#slot-shell") as HTMLElement | null)?.dataset.shellCount === "1",
    );

    // 2. Two adds, from two different cards.
    await page.click('[data-add="lamp"]');
    await page.click('[data-add="riser"]');
    await page.waitForFunction(() => document.querySelector("#cart-count")?.textContent === "2");
    expect(await read()).toMatchObject({
      cartCount: "2",
      subtotal: "$213.00",
      lines: ["lamp", "riser"],
      shellCount: "1",
      shellAdopted: "1",
      setups: persistent,
    });

    // 3. Next page: a fresh RSC payload, a server-rendered grid of different
    //    products, and a URL that survives a reload. The cart is untouched.
    await page.click("#next");
    await page.waitForFunction(() => document.querySelector(".page.current")?.textContent === "2", {
      timeout: 20_000,
    });
    expect(await read()).toMatchObject({
      range: "5–8",
      cards: ["clock", "notebook", "cards", "legal"],
      current: "2",
      prevDisabled: false,
      nextDisabled: false,
      cartCount: "2",
      subtotal: "$213.00",
      lines: ["lamp", "riser"],
      adopted: "1",
      shellCount: "1",
      shellAdopted: "1",
      query: "?page=2",
      setups: persistent,
    });

    // 4. Jumping to the last page, which is short.
    await page.click('[data-page="4"]');
    await page.waitForFunction(() => document.querySelector(".page.current")?.textContent === "4", {
      timeout: 20_000,
    });
    expect(await read()).toMatchObject({
      range: "13–15",
      cards: ["level", "tweezers", "loupe"],
      nextDisabled: true,
      cartCount: "2",
      adopted: "1",
      shellCount: "1",
      shellAdopted: "1",
      query: "?page=4",
      setups: persistent,
    });

    // 5. A category resets to its own first page and repaginates.
    await page.click('[data-tab="paper"]');
    await page.waitForFunction(() => document.querySelector("#category")?.textContent === "paper", {
      timeout: 20_000,
    });
    expect(await read()).toMatchObject({
      category: "paper",
      range: "1–4",
      total: "5",
      cards: ["notebook", "cards", "legal", "tape"],
      current: "1",
      pageButtons: 2,
      cartCount: "2",
      subtotal: "$213.00",
      lines: ["lamp", "riser"],
      adopted: "1",
      shellCount: "1",
      shellAdopted: "1",
      query: "?category=paper",
      setups: persistent,
    });

    // 6. Newly server-rendered cards are live, and the cart still adds to the
    //    same DOM it was hydrated into four payloads ago.
    await page.click('[data-add="tape"]');
    await page.waitForFunction(() => document.querySelector("#cart-count")?.textContent === "3");
    expect(await read()).toMatchObject({
      cartCount: "3",
      subtotal: "$220.00",
      lines: ["lamp", "riser", "tape"],
      adopted: "1",
      setups: persistent,
    });

    // 6b. The streamed subtree is live after hydration: the category change
    //     re-ran the async Server Component, and the compiled component it
    //     streams received the new pick.
    await page.waitForFunction(
      () => document.querySelector("#pick-name")?.textContent === "Keyed Label Sheets",
      { timeout: 20_000 },
    );

    // 7. Removing the last of a line drops the row, and the totals follow.
    await page.click('[aria-label="one fewer Boundary Tape"]');
    await page.waitForFunction(() => document.querySelectorAll("[data-line]").length === 2);
    expect(await read()).toMatchObject({
      cartCount: "2",
      subtotal: "$213.00",
      lines: ["lamp", "riser"],
      setups: persistent,
    });

    expect(problems).toEqual([]);
  }, 60_000);
});
