import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import puppeteer, { type Browser } from "puppeteer";
import { build, preview, type PreviewServer } from "vite";
import { expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import reactFgr from "../src/vite.js";
import { localHelperRoster } from "./fixtures/local-helper-roster.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

it("preserves loaded avatars through production keyed-roster refreshes (#101)", async () => {
  const fixture = await realpath(await mkdtemp(join(tmpdir(), "fgr-helper-")));
  let browser: Browser | undefined;
  let server: PreviewServer | undefined;
  const requests: string[] = [];
  const problems: string[] = [];
  try {
    await mkdir(join(fixture, "src/fgr"), { recursive: true });
    await symlink(join(repositoryRoot, "node_modules"), join(fixture, "node_modules"), "dir");
    await writeFile(join(fixture, "index.html"), '<link rel="icon" href="data:,"><div id="root"></div><script type="module" src="/src/main.jsx"></script>');
    await writeFile(join(fixture, "src/fgr/App.jsx"), `import { useState, useEffect } from "react";\nconst record = value => window.events.push(value);\n${localHelperRoster}\nexport { App };`);
    await writeFile(join(fixture, "src/main.jsx"), `
      import { StrictMode } from "react";
      import { createRoot } from "react-dom/client";
      import { bridge } from ${JSON.stringify(join(repositoryRoot, "src/runtime/react.ts"))};
      import { App } from "./fgr/App";
      window.events = [];
      const Roster = bridge(App);
      const root = createRoot(document.getElementById("root"));
      window.disposeRoster = () => root.unmount();
      root.render(<StrictMode><Roster /></StrictMode>);
    `);
    expect(compile(localHelperRoster).report.map(unit => unit.mode)).toEqual(["native", "native"]);
    const compiled = /\/src\/fgr\/.*\.[jt]sx?$/;
    await build({
      root: fixture, configFile: false, logLevel: "silent",
      // Vitest sets NODE_ENV=test; the production bundle must use production React.
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      esbuild: { jsxDev: false },
      plugins: [
        reactFgr({
          include: id => compiled.test(id),
          runtimeModule: join(repositoryRoot, "src/runtime/index.ts"),
          reactCompatModule: join(repositoryRoot, "src/runtime/react.ts"),
        }),
        react({ exclude: compiled }),
      ],
    });
    server = await preview({
      root: fixture, configFile: false, logLevel: "silent",
      preview: { host: "127.0.0.1", port: 0 },
      plugins: [{
        name: "fixture-images",
        configurePreviewServer(server) {
          server.middlewares.use((req, res, next) => {
            if (!/^\/(a|b|new)\.png$/.test(req.url ?? "")) return next();
            requests.push(req.url!);
            res.setHeader("Content-Type", "image/png");
            res.setHeader("Cache-Control", "no-store");
            res.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));
          });
        },
      }],
    });
    const address = server.httpServer.address();
    if (!address || typeof address === "string") throw new Error("Missing preview port");
    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    page.on("pageerror", error => problems.push(String(error)));
    page.on("console", message => { if (message.type() === "error") problems.push(message.text()); });
    page.on("requestfailed", request => problems.push(request.url()));
    await page.goto(`http://127.0.0.1:${address.port}`, { waitUntil: "networkidle0" });
    await page.waitForFunction(() => document.querySelectorAll("img").length === 4 &&
      [...document.images].every(img => img.complete && img.naturalWidth > 0));
    const initialRequests = [...requests];
    const initialEvents = await page.evaluate(() => [...(window as any).events]);
    expect(initialEvents.filter(event => event.startsWith("mount:"))).toHaveLength(4);
    await page.evaluate(() => { (window as any).images = [...document.images]; });
    for (let index = 0; index < 3; index++) await page.click("#refresh");
    await page.click("#update");
    await page.click('[data-bot="a"] .primary');
    await page.click("#handle");
    await page.click("#reverse");
    await page.waitForFunction(() => document.querySelector(".row")?.getAttribute("data-bot") === "b" &&
      document.querySelector('[data-bot="a"] .label')?.textContent === "Updated:busy");
    expect(await page.evaluate(() => (window as any).images.every((img: HTMLImageElement) => img.isConnected))).toBe(true);
    expect(await page.$$eval('[data-bot="a"] img', imgs => imgs.map(img => img.getAttribute("data-active")))).toEqual(["true", "true"]);
    expect(await page.$$(".handle")).toHaveLength(0);
    expect(await page.evaluate(() => (window as any).events)).toEqual(initialEvents);
    expect(requests).toEqual(initialRequests);

    await page.click("#avatar");
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('[data-bot="a"] img')]
      .every(img => img.getAttribute("src") === "/new.png" && img.complete && img.naturalWidth > 0));
    expect(requests.filter(url => url === "/new.png").length).toBeGreaterThan(0);
    expect(await page.evaluate(() => (window as any).images.every((img: HTMLImageElement) => img.isConnected))).toBe(true);
    await page.click("#remove");
    await page.waitForFunction(() => !document.querySelector('[data-bot="a"]'));
    expect(await page.evaluate(() => (window as any).events.filter((event: string) => event === "cleanup:a"))).toHaveLength(2);
    await page.evaluate(() => (window as any).disposeRoster());
    expect(await page.evaluate(() => (window as any).events.filter((event: string) => event.startsWith("cleanup:")))).toHaveLength(4);
    expect(problems).toEqual([]);
  } finally {
    await browser?.close();
    await new Promise<void>((resolve, reject) => {
      if (!server) return resolve();
      server.httpServer.close(error => error ? reject(error) : resolve());
    });
    await rm(fixture, { recursive: true, force: true });
  }
}, 60_000);
