import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import puppeteer from "puppeteer";
import { createServer } from "vite";
import { expect, it } from "vitest";
import reactFgr from "../dist/vite.js";

it("preserves an opaque child through package-runtime hot replacement", async () => {
  const repository = resolve(__dirname, "..");
  const fixture = await realpath(await mkdtemp(join(tmpdir(), "prepared-package-")));
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
  try {
    await mkdir(join(fixture, "src/fgr"), {recursive: true});
    await mkdir(join(fixture, "node_modules"));
    await symlink(repository, join(fixture, "node_modules/react-fgr"), "dir");
    for (const name of ["react", "react-dom", "scheduler", "react-refresh"]) {
      await symlink(join(repository, "node_modules", name), join(fixture, "node_modules", name), "dir");
    }
    await writeFile(join(fixture, "package.json"), JSON.stringify({private: true, type: "module"}));
    await writeFile(join(fixture, "index.html"), '<link rel="icon" href="data:,"><main id="root"></main><script type="module" src="/src/main.jsx"></script>');
    await writeFile(join(fixture, "src/main.jsx"), `
      import {useState} from "react";
      import {createRoot} from "react-dom/client";
      import {Leaf} from "./fgr/Leaf";
      import Refresh from "react-refresh/runtime";
      if (typeof Refresh.createSignatureFunctionForTransform !== "function") throw new Error("consumer Refresh import was replaced");
      function Slot() { const [count, setCount] = useState(0); return <button id="slot" onClick={() => setCount(count + 1)}>{count}</button>; }
      createRoot(document.getElementById("root")).render(<Leaf><Slot /></Leaf>);
    `);
    const writeLeaf = (label: string) => writeFile(join(fixture, "src/fgr/Leaf.jsx"), `export function Leaf({children}) { return <section>${label}{children}</section>; }`);
    await writeLeaf("one");
    const selected = /\/src\/fgr\/.*\.jsx$/;
    server = await createServer({
      root: fixture, configFile: false, logLevel: "silent", base: "/nested/",
      plugins: [reactFgr({include: id => selected.test(id)}), react({exclude: selected})],
      optimizeDeps: {include: ["react-fgr/runtime", "react-fgr/runtime/react"]},
      server: {host: "127.0.0.1", port: 0, fs: {allow: [fixture, repository]}},
    });
    await server.listen();
    const address = server.httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing fixture port");
    browser = await puppeteer.launch({headless: true, args: ["--no-sandbox"]});
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(String(error)));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.goto(`http://127.0.0.1:${address.port}/nested/`, {waitUntil: "networkidle0"});
    await page.waitForSelector("#slot");
    await page.click("#slot");
    await page.evaluate(() => { (window as any).slot = document.querySelector("#slot"); });
    await writeLeaf("two");
    await new Promise(resolve => setTimeout(resolve, 1000));
    expect(errors).toEqual([]);
    expect(await page.$eval("section", element => element.textContent)).toBe("two1");
    expect(await page.evaluate(() => (window as any).slot === document.querySelector("#slot"))).toBe(true);
  } finally {
    await browser?.close();
    await server?.close();
    await rm(fixture, {recursive: true, force: true});
  }
}, 60_000);
