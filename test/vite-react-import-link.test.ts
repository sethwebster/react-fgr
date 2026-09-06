import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import puppeteer, { type Browser } from "puppeteer";
import { build, preview, type PreviewServer } from "vite";
import { expect, it } from "vitest";
import reactFgr from "../src/vite.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

it("links an explicit compiled import for an ordinary React parent without source changes", async () => {
  const fixture = await realpath(await mkdtemp(join(tmpdir(), "fgr-react-import-")));
  let browser: Browser | undefined;
  let server: PreviewServer | undefined;
  try {
    await mkdir(join(fixture, "src/fgr"), { recursive: true });
    await symlink(join(repositoryRoot, "node_modules"), join(fixture, "node_modules"), "dir");
    await writeFile(
      join(fixture, "index.html"),
      '<link rel="icon" href="data:"><div id="root"></div><script type="module" src="/src/main.tsx"></script>',
    );
    await writeFile(
      join(fixture, "src/fgr/AsyncButton.tsx"),
      `export function AsyncButton({ label }) { return <button id="compiled">{label}</button>; }`,
    );
    await writeFile(
      join(fixture, "src/fgr/Card.tsx"),
      `export default function Card({ label }) { return <section id="card">{label}</section>; }`,
    );
    await writeFile(
      join(fixture, "src/fgr/ReactButton.tsx"),
      `
        import { useState } from "react";
        export function ReactButton({ stuck }) {
          const [count, setCount] = useState(0);
          while (stuck) {}
          return <button id="bailout" onClick={() => setCount(value => value + 1)}>React {count}</button>;
        }
      `,
    );
    const reactParent = `
      import { StrictMode, useState } from "react";
      import { createRoot } from "react-dom/client";
      import { AsyncButton as LoadButton } from "./fgr/AsyncButton";
      import Card from "./fgr/Card";
      import { ReactButton } from "./fgr/ReactButton";
      function App() {
        const [count, setCount] = useState(0);
        return <main>
          <button id="parent" onClick={() => setCount(value => value + 1)}>update</button>
          <LoadButton label={"load " + count} />
          <Card label={"card " + count} />
          <ReactButton />
        </main>;
      }
      createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
    `;
    expect(reactParent).not.toContain("bridge");
    await writeFile(join(fixture, "src/main.tsx"), reactParent);

    const compiled = /\/src\/fgr\/.*\.[jt]sx?$/;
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
      build: { sourcemap: true },
    });
    const assets = join(fixture, "dist/assets");
    const mapFile = (await readdir(assets)).find((file) => file.endsWith(".js.map"));
    if (!mapFile) throw new Error("Production build did not emit a JavaScript source map");
    const map = JSON.parse(await readFile(join(assets, mapFile), "utf8")) as { sourcesContent?: string[] };
    expect(map.sourcesContent).toContain(reactParent);

    server = await preview({ root: fixture, configFile: false, logLevel: "silent", preview: { host: "127.0.0.1", port: 0 } });
    const address = server.httpServer.address();
    if (!address || typeof address === "string") throw new Error("Missing preview port");
    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(String(error)));
    page.on("console", (message) => { if (message.type() === "error") problems.push(message.text()); });
    await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "networkidle0" });
    await new Promise((settle) => setTimeout(settle, 250));
    if (!await page.$("#compiled")) throw new Error(`Compiled import did not render: ${problems.join(" | ")}`);
    await page.evaluate(() => {
      (window as any).__compiled = document.querySelector("#compiled");
      (window as any).__card = document.querySelector("#card");
    });
    expect(await page.$eval("#compiled", (element) => element.textContent)).toBe("load 0");
    expect(await page.$eval("#card", (element) => element.textContent)).toBe("card 0");
    expect(await page.$eval("#bailout", (element) => element.textContent)).toBe("React 0");
    await page.click("#parent");
    await page.waitForFunction(() => document.querySelector("#compiled")?.textContent === "load 1" &&
      document.querySelector("#card")?.textContent === "card 1");
    expect(await page.evaluate(() => (window as any).__compiled === document.querySelector("#compiled"))).toBe(true);
    expect(await page.evaluate(() => (window as any).__card === document.querySelector("#card"))).toBe(true);
    await page.click("#bailout");
    await page.waitForFunction(() => document.querySelector("#bailout")?.textContent === "React 1");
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
