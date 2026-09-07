import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import puppeteer, { type Browser } from "puppeteer";
import { build, preview, type PreviewServer } from "vite";
import { expect, it } from "vitest";
import reactFgr from "../src/vite.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// #105: the parent bails out (cross-module hook), so `Suspense` stays React's
// while `lazy` is the runtime's. The bridged lazy child must suspend through
// React's boundary instead of throwing its loader promise out of a microtask.
// #107: what the loader delivers decides how it runs — a native target is
// called, a bailout is rendered by React.
it("suspends a bridged lazy child through React's Suspense when the parent bails out", async () => {
  const fixture = await realpath(await mkdtemp(join(tmpdir(), "fgr-bridge-suspense-")));
  let browser: Browser | undefined;
  let server: PreviewServer | undefined;
  try {
    await mkdir(join(fixture, "src"), { recursive: true });
    await symlink(join(repositoryRoot, "node_modules"), join(fixture, "node_modules"), "dir");
    await writeFile(
      join(fixture, "index.html"),
      '<link rel="icon" href="data:"><div id="root"></div><script type="module" src="/src/main.jsx"></script>',
    );
    // Outside the include predicate: the hook the compiler cannot see through.
    await writeFile(
      join(fixture, "src/thing.js"),
      `import { useState } from "react";
       export function useThing() { const [thing] = useState("thing"); return thing; }`,
    );
    // Compiles native: the lazy wrapper calls it in the compiled convention.
    await writeFile(
      join(fixture, "src/dialog.jsx"),
      `export function Dialog() { return <p className="dialog">the lazy dialog mounted</p>; }`,
    );
    // Bails out (cross-module-hook, as the dialog in #107 did): the lazy
    // wrapper must render it through React so its hooks run in a React render.
    await writeFile(
      join(fixture, "src/settings.jsx"),
      `import { useState } from "react";
       import { useThing } from "./thing.js";
       export function Settings({ title }) {
         const thing = useThing();
         const [clicks, setClicks] = useState(0);
         return <p className="settings" onClick={() => setClicks((n) => n + 1)}>{title} {thing} {clicks}</p>;
       }`,
    );
    await writeFile(
      join(fixture, "src/app.jsx"),
      `import { lazy, Suspense, useState } from "react";
       import { useThing } from "./thing.js";
       // The page releases the chunk, so the fallback is observable.
       const released = new Promise((resolve) => { window.__releaseDialog = resolve; });
       const Dialog = lazy(() => released.then(() => import("./dialog.jsx")).then((m) => ({ default: m.Dialog })));
       const Settings = lazy(() => released.then(() => import("./settings.jsx")).then((m) => ({ default: m.Settings })));
       export function App() {
         const thing = useThing();
         const [open, setOpen] = useState(false);
         const [title, setTitle] = useState("settings");
         return (
           <div>
             <button id="open" onClick={() => setOpen(true)}>open the {thing}</button>
             <button id="retitle" onClick={() => setTitle("preferences")}>retitle</button>
             <section id="conditional">
               {open ? <Suspense fallback={<p id="loading">loading…</p>}><Dialog /><Settings title={title} /></Suspense> : null}
             </section>
           </div>
         );
       }`,
    );
    await writeFile(
      join(fixture, "src/main.jsx"),
      `import { StrictMode } from "react";
       import { createRoot } from "react-dom/client";
       import { App } from "./app.jsx";
       createRoot(document.getElementById("root")).render(<StrictMode><App /></StrictMode>);`,
    );

    // `thing.js` stays outside the predicate: `App` bails on cross-module-hook.
    const compiled = /\/src\/(app|dialog|settings)\.jsx$/;
    await build({
      root: fixture,
      configFile: false,
      logLevel: "silent",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      esbuild: { jsxDev: false },
      plugins: [
        reactFgr({
          include: (id) => compiled.test(id),
          runtimeModule: join(repositoryRoot, "src/runtime/index.ts"),
          reactCompatModule: join(repositoryRoot, "src/runtime/react.ts"),
        }),
        react({ exclude: compiled }),
      ],
    });

    server = await preview({ root: fixture, configFile: false, logLevel: "silent", preview: { host: "127.0.0.1", port: 0 } });
    const address = server.httpServer.address();
    if (!address || typeof address === "string") throw new Error("Missing preview port");
    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(String(error)));
    page.on("console", (message) => { if (message.type() === "error") problems.push(message.text()); });
    await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "networkidle0" });
    await page.waitForSelector("#open");
    expect(await page.$eval("#open", (element) => element.textContent)).toBe("open the thing");

    await page.click("#open");
    await page.waitForSelector("#loading");
    expect(await page.$(".dialog")).toBeNull();
    expect(problems).toEqual([]);

    await page.evaluate(() => (window as any).__releaseDialog());
    await page.waitForSelector(".dialog");
    await page.waitForFunction(() => !document.querySelector("#loading"));
    expect(await page.$$eval(".dialog", (elements) => elements.map((element) => element.textContent))).toEqual([
      "the lazy dialog mounted",
    ]);
    expect(await page.$eval(".dialog", (element) => (element as HTMLElement).checkVisibility())).toBe(true);
    expect(await page.$eval("#conditional fgr-children", (element) => (element as HTMLElement).style.display)).toBe("contents");
    // The bailout target rendered through React: its hooks ran, and it still
    // sees the bailed-out parent's props and its own state.
    await page.waitForSelector(".settings");
    expect(await page.$eval(".settings", (element) => element.textContent)).toBe("settings thing 0");
    await page.click(".settings");
    await page.waitForFunction(() => document.querySelector(".settings")?.textContent === "settings thing 1");
    await page.click("#retitle");
    await page.waitForFunction(() => document.querySelector(".settings")?.textContent === "preferences thing 1");
    expect(problems).toEqual([]);
  } finally {
    await browser?.close();
    await new Promise<void>((resolveClose, reject) => {
      if (!server) return resolveClose();
      server.httpServer.close((error) => error ? reject(error) : resolveClose());
    });
    await rm(fixture, { recursive: true, force: true });
  }
}, 60_000);
