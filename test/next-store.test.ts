// @vitest-environment node
//
// Node, not happy-dom: the DOM in this file is Chromium's, and happy-dom's
// fetch cannot reach a real TCP port to wait for `next start`.
/**
 * The Next.js integration, end to end, with mainline React as the oracle.
 *
 * `examples/next-store` is an ecommerce app written in ordinary React and
 * Next idiom — App Router, Server Components, a server action, `next/link`,
 * `next/navigation` — with no react-fgr import anywhere in it. The only wiring
 * is `withReactFgr` in `next.config.mjs`, and `REACT_FGR=0` removes it.
 *
 * The same production build and the same browser flow run twice, once per arm,
 * and every observable — quantities, totals, search results, the order the
 * server action places — must agree. The arms must also *differ* in machinery:
 * the compiled arm carries `fgr-children` bridge hosts and adopts the server's
 * DOM nodes at hydration; the React arm has no hosts at all. Without that
 * check, a loader that silently stopped compiling would pass as a perfect
 * differential.
 *
 * Gated on the example's install: `npm install` in `examples/next-store` first.
 * Each arm builds Next from scratch, so this file takes a few minutes.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appRoot = join(repositoryRoot, "examples/next-store");
const installed = existsSync(join(appRoot, "node_modules/next"));

let browser: Browser | undefined;
let server: ReturnType<typeof execFile> | undefined;

afterAll(async () => {
  await browser?.close();
  server?.kill();
});

interface FlowResult {
  focusBefore: string | null;
  focusAfter: string | null;
  expandClosed: string | null;
  hiddenBefore: number;
  expandOpen: string | null;
  hiddenAfter: number;
  breadcrumb: string | null;
  markImages: string[];
  breadcrumbAfterNavigation: string | null;
  quantity: string | null;
  count: string | null;
  cartTotal: string | null;
  swatch: string;
  countAfterNavigation: string | null;
  searchResults: string[];
  orderId: string | null;
  orderTotal: string | null;
  bridgeHosts: number;
  serverNodesAdopted: boolean;
  errors: string[];
}

async function buildAndStart(compiled: boolean, port: number, bundler: "turbopack" | "webpack" = "turbopack"): Promise<string> {
  const env = { ...process.env, REACT_FGR: compiled ? "1" : "0" };
  rmSync(join(appRoot, ".next"), { recursive: true, force: true });
  rmSync(join(appRoot, "react-fgr-census.json"), { force: true });
  const built = await run("npx", ["next", "build", `--${bundler}`], { cwd: appRoot, env, timeout: 300_000 });
  const buildOutput = `${built.stdout}\n${built.stderr}`;
  server = execFile("npx", ["next", "start", "-p", String(port)], { cwd: appRoot, env });
  const output: string[] = [];
  server.stdout?.on("data", (chunk) => output.push(String(chunk)));
  server.stderr?.on("data", (chunk) => output.push(String(chunk)));
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`);
      if (response.ok) return buildOutput;
    } catch {
      // Not listening yet.
    }
    await new Promise((settle) => setTimeout(settle, 500));
  }
  throw new Error(`next start did not come up:\n${output.join("")}`);
}

// eslint-disable-next-line no-unreachable


/** The purchase flow, identical for both arms. */
async function purchase(page: Page, port: number): Promise<FlowResult> {
  const errors: string[] = [];
  page.on("pageerror", (error: unknown) => errors.push(error instanceof Error ? error.message : String(error)));

  // Tag server-rendered nodes before any script runs, to prove adoption.
  await page.evaluateOnNewDocument(() => {
    document.addEventListener("DOMContentLoaded", () => {
      (window as any).__ssrCartButton = document.querySelector("#cart-button");
    });
  });

  await page.goto(`http://127.0.0.1:${port}/products/ridge-dac`, { waitUntil: "networkidle0", timeout: 30_000 });
  const serverNodesAdopted = await page.evaluate(
    () => (window as any).__ssrCartButton === document.querySelector("#cart-button"),
  );
  const bridgeHosts = await page.evaluate(() => document.querySelectorAll("fgr-children").length);
  // useSelectedLayoutSegment + useParams, server-rendered.
  await page.waitForSelector("#breadcrumb", { timeout: 10_000 }).catch(async () => {
    throw new Error(`no breadcrumb; header: ${await page.$eval("header", (el) => el.innerHTML.slice(0, 400))}`);
  });
  const breadcrumb = await page.$eval("#breadcrumb", (el) => el.textContent);
  // next/image through the adapter (compiled arms) vs the real component
  // (React arm): the rendered img must agree on src and count.
  const markImages = await page.$$eval("img[data-mark]", (imgs) => imgs.map((img) => img.getAttribute("src") ?? ""));

  await page.click(".qty-up");
  await page.click(".qty-up");
  const quantity = await page.$eval(".qty-value", (el) => el.textContent);
  await page.click("#add-to-cart");
  await page.waitForSelector("#cart-drawer", { timeout: 5_000 });
  const count = await page.$eval("#cart-count", (el) => el.textContent);
  const cartTotal = await page.$eval("#cart-total", (el) => el.textContent);

  await page.click('[data-thumb="1"]');
  const swatch = await page.$eval("#gallery-active", (el) => (el as HTMLElement).style.background);

  // Client-side navigation must keep client state alive in both engines.
  await page.click("#cart-close");
  await page.click("#catalog-link");
  await page.waitForSelector("#listing", { timeout: 10_000 });
  const countAfterNavigation = await page.$eval("#cart-count", (el) => el.textContent);
  // The slug must drop out of the breadcrumb on a client-side navigation.
  const breadcrumbAfterNavigation = await page.$eval("#breadcrumb", (el) => el.textContent);

  await page.type("#search", "nas");
  await page.waitForFunction(
    () => document.querySelectorAll("#listing [data-product]").length === 1,
    { timeout: 10_000 },
  );
  const searchResults = await page.$$eval("#listing [data-product]", (els) =>
    els.map((el) => el.getAttribute("data-product")),
  );

  await page.click("#cart-button");
  await page.waitForSelector("#to-checkout", { timeout: 5_000 });
  await page.click("#to-checkout");
  await page.waitForSelector("#checkout", { timeout: 10_000 });
  await page.type('input[name="name"]', "Ada");
  await page.type('input[name="email"]', "ada@example.com");
  await page.click("#place-order");
  await page.waitForSelector("#order-id", { timeout: 10_000 });
  const orderId = await page.$eval("#order-id", (el) => el.textContent);
  const orderTotal = await page.$eval("#order-total", (el) => el.textContent);

  // The /about crash shape from the field: a conditional slot whose fragment
  // sibling is a clientBoundary sibling import (today an island holding a
  // bridge). The page must prerender and the toggle must reveal RSC children.
  await page.goto(`http://127.0.0.1:${port}/expand`, { waitUntil: "networkidle0", timeout: 30_000 });
  const expandClosed = await page.$eval('[data-testid="read-more"]', (el) => el.textContent);
  const hiddenBefore = await page.$$eval('[data-testid="hidden-body"]', (els) => els.length);
  await page.click('[data-testid="read-more"]');
  await page.waitForSelector('[data-testid="hidden-body"]', { timeout: 5_000 });
  const expandOpen = await page.$eval('[data-testid="read-more"]', (el) => el.textContent);
  const hiddenAfter = await page.$$eval('[data-testid="hidden-body"]', (els) => els.length);

  // The ninth field crash's shape: a React (bailed) unit calling a
  // sibling-compiled hook. Prerender must see values through the adapter
  // (isActive false, no document access); the client toggle must work.
  await page.goto(`http://127.0.0.1:${port}/focus`, { waitUntil: "networkidle0", timeout: 30_000 });
  const focusBefore = await page.$eval('[data-testid="focus-toggle"]', (el) => el.textContent);
  await page.click('[data-testid="focus-toggle"]');
  await page.waitForSelector('[data-testid="focus-overlay"]', { timeout: 5_000 });
  const focusAfter = await page.$eval('[data-testid="focus-toggle"]', (el) => el.textContent);

  return {
    focusBefore,
    focusAfter,
    expandClosed,
    hiddenBefore,
    expandOpen,
    hiddenAfter,
    breadcrumb,
    markImages,
    breadcrumbAfterNavigation,
    quantity,
    count,
    cartTotal,
    swatch,
    countAfterNavigation,
    searchResults: searchResults.filter((slug): slug is string => slug !== null),
    orderId,
    orderTotal,
    bridgeHosts,
    serverNodesAdopted,
    errors,
  };
}

/** Everything both arms must agree on; the machinery fields stay out. */
const observable = (flow: FlowResult) => ({
  breadcrumb: flow.breadcrumb,
  focusBefore: flow.focusBefore,
  focusAfter: flow.focusAfter,
  expandClosed: flow.expandClosed,
  hiddenBefore: flow.hiddenBefore,
  expandOpen: flow.expandOpen,
  hiddenAfter: flow.hiddenAfter,
  markImages: flow.markImages,
  breadcrumbAfterNavigation: flow.breadcrumbAfterNavigation,
  quantity: flow.quantity,
  count: flow.count,
  cartTotal: flow.cartTotal,
  swatch: flow.swatch,
  countAfterNavigation: flow.countAfterNavigation,
  searchResults: flow.searchResults,
  // The order id increments per order in the in-memory book, so each arm —
  // a fresh server — sees the same first id.
  orderId: flow.orderId,
  orderTotal: flow.orderTotal,
  errors: flow.errors,
});

describe.skipIf(!installed)("the Next store, compiled against mainline React", () => {
  it("runs the same purchase flow identically under Turbopack, webpack and mainline React", async () => {
    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });

    // Compiled, on both bundlers Next ships. Turbopack first because it is
    // Next 16's default, so it is what a `next build` with no flags produces.
    const turbopackBuild = await buildAndStart(true, 4361, "turbopack");
    const turbopack = await purchase(await browser.newPage(), 4361);
    server?.kill();

    const webpackBuild = await buildAndStart(true, 4363, "webpack");
    const webpack = await purchase(await browser.newPage(), 4363);
    server?.kill();

    // The diagnostics block (issue #30): the main-process watcher prints the
    // census summary in the build output — including under Turbopack, where
    // the loader's own console never could. Exactly once per build.
    for (const output of [turbopackBuild, webpackBuild]) {
      const summaries = output.split("\n").filter((line) => line.startsWith("react-fgr: "));
      // FocusPanel graduated bailout → compat once createPortal (#47), guard
      // trees (#43) and spread props (#41) landed; the compat is portal-events.
      expect(summaries).toEqual(["react-fgr: 15 native, 1 compat"]);
    }

    // Compiled means compiled: bridge hosts in the DOM, and hydration adopted
    // the server's own nodes rather than rebuilding them.
    for (const arm of [turbopack, webpack]) {
      expect(arm.bridgeHosts).toBeGreaterThan(0);
      expect(arm.serverNodesAdopted).toBe(true);
      expect(arm.errors).toEqual([]);
    }

    // The compilation census (issue #29): the store's expected mode breakdown,
    // pinned so a PR that deopts a store component fails visibly. Written by
    // the webpack build (the most recent compiled arm) and identical under
    // Turbopack — both were hand-checked against the components directory.
    const censusPath = join(appRoot, "react-fgr-census.json");
    const censusArtifact = JSON.parse(readFileSync(censusPath, "utf8"));
    expect(censusArtifact.totals).toEqual({ native: 15, compat: 1, bailout: 0, plain: 0, fallbackModules: 0 });
    expect(censusArtifact.islands).toEqual({});

    await buildAndStart(false, 4362);
    const react = await purchase(await browser.newPage(), 4362);
    server?.kill();

    expect(react.bridgeHosts).toBe(0);
    expect(observable(turbopack)).toEqual(observable(react));
    expect(observable(webpack)).toEqual(observable(react));

    // The flow did what a purchase does, in all three.
    expect(react.quantity).toBe("3");
    expect(react.cartTotal).toBe("$747.00");
    expect(react.searchResults).toEqual(["tarn-nas"]);
    expect(react.breadcrumb).toBe("products/ ridge-dac");
    expect(react.breadcrumbAfterNavigation).toBe("products");
    expect(react.orderId).toMatch(/^Order NS-\d+$/);
  }, 900_000);
});
