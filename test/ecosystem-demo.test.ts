import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { type Browser } from "puppeteer";
import { createServer, type ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";

/**
 * Browser pass over `examples/ecosystem`: the composite demo (zustand +
 * TanStack Query + react-router + react-hook-form + date-fns) served by the
 * real Vite plugin and driven in Chromium — the one check the jsdom-shaped
 * suites cannot make, since it exercises module resolution, the dev server and
 * a real event loop at once.
 */

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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

describe("ecosystem demo", () => {
  it("navigates, mutates the store and submits a form without re-running compiled components", async () => {
    // An ephemeral port and a private optimizer cache keep this independent of
    // whatever else the suite is serving from the same node_modules.
    cacheDir = await mkdtemp(join(tmpdir(), "react-fgr-demo-"));
    server = await createServer({
      configFile: join(repositoryRoot, "examples/ecosystem/vite.config.ts"),
      cacheDir,
      server: { port: 0 },
    });
    await server.listen();
    const port = server.config.server.port;

    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    // The one accepted dev-mode log: a foreign library render in flight makes
    // React refuse an anti-tearing flushSync (see `flushWhenAllowed`).
    const known = /flushSync was called from inside a lifecycle method/;
    const problems: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error" && !known.test(message.text())) problems.push(message.text());
    });
    page.on("pageerror", (error) => problems.push(String(error)));

    await page.goto(`http://localhost:${port}/`, { waitUntil: "networkidle0" });

    // The query resolves after 400ms; the compiled list renders its result.
    await page.waitForFunction(() => document.querySelectorAll("li").length >= 3, { timeout: 20_000 });
    expect(await page.$$eval("li", (items) => items.map((item) => item.textContent?.replace(" add", "")))).toEqual([
      "compiler",
      "runtime",
      "islands",
    ]);

    // Store write from a compiled handler reaches the islanded nav label.
    await page.click("li button");
    await page.waitForFunction(() => /cart \(1\)/.test(document.querySelector(".nav")?.textContent ?? ""));

    // Route change swaps the compiled route body.
    await page.click(".nav button:nth-child(2)");
    await page.waitForSelector('input[placeholder="promo code"]');
    expect(await page.$$eval("li", (items) => items.map((item) => item.textContent))).toEqual(["compiler"]);

    // react-hook-form registration drives a compiled form.
    await page.type("input", "SAVE10");
    await page.click("button[type=submit]");
    await page.waitForFunction(() => document.body.textContent?.includes("applied SAVE10"));

    // The point of the demo: no compiled component ran twice.
    const counts = await page.$eval("#counts", (el) => el.textContent ?? "");
    expect(counts).toContain("App 1");
    expect(counts).toContain("Nav 1");
    expect(problems).toEqual([]);
  }, 60_000);
});
