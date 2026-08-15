import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";
import { build, createServer } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const configFile = path.join(here, "vite.config.ts");

await build({ configFile });

const server = await createServer({
  configFile,
  server: { host: "127.0.0.1", port: 0 },
});
await server.listen();

const address = server.httpServer?.address();
if (!address || typeof address === "string") throw new Error("Prototype server did not expose a TCP port");

const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
const pageErrors = [];
const consoleErrors = [];
const failedRequests = [];
page.on("pageerror", (error) => pageErrors.push(String(error)));
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("requestfailed", (request) => {
  failedRequests.push(`${request.url()}: ${request.failure()?.errorText ?? "unknown failure"}`);
});

try {
  await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "networkidle0" });
  await page.waitForSelector("[data-panel]");

  const initial = await page.evaluate(() => {
    globalThis.__panel = document.querySelector("[data-panel]");
    globalThis.__readout = document.querySelector("[data-readout]");
    return {
      panels: document.querySelectorAll("[data-panel]").length,
      hosts: document.querySelectorAll("fgr-children").length,
      readout: document.querySelector("[data-readout]")?.textContent,
      parent: document.querySelector("[data-parent]")?.textContent,
    };
  });
  assert.deepEqual(initial, {
    panels: 1,
    hosts: 1,
    readout: "count:ready:0/0",
    parent: "React parent: 0",
  });

  await page.click("[data-increment]");
  await page.waitForFunction(() => document.querySelector("[data-readout]")?.textContent === "count:ready:1/2");
  assert.equal(await page.$eval("[data-parent]", (element) => element.textContent), "React parent: 1");

  await page.click("[data-rename]");
  await page.waitForFunction(() => document.querySelector("[data-readout]")?.textContent === "total:ready:1/2");

  const final = await page.evaluate(() => ({
    panels: document.querySelectorAll("[data-panel]").length,
    samePanel: globalThis.__panel === document.querySelector("[data-panel]"),
    sameReadout: globalThis.__readout === document.querySelector("[data-readout]"),
    readout: document.querySelector("[data-readout]")?.textContent,
  }));
  assert.deepEqual(final, {
    panels: 1,
    samePanel: true,
    sameReadout: true,
    readout: "total:ready:1/2",
  });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(failedRequests, []);

  console.log("\ntransparent integration: PASS");
  console.log(JSON.stringify({ initial, final }, null, 2));
} finally {
  await browser.close();
  await server.close();
}
