import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { createServer, type ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { injectViteHmr } from "../src/compiler/hmr.js";
import { parseModule } from "../src/compiler/index.js";
import reactFgr from "../src/vite.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runtimeModule = join(repositoryRoot, "src/runtime/index.ts");
const reactCompatModule = join(repositoryRoot, "src/runtime/react.ts");

let browser: Browser | undefined;
let server: ViteDevServer | undefined;
let fixtureRoot: string | undefined;

afterEach(async () => {
  await browser?.close();
  await server?.close();
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
  browser = undefined;
  server = undefined;
  fixtureRoot = undefined;
});

describe("compiled-module HMR", () => {
  it("keeps one React generation during a cold whole-root compatibility startup", async () => {
    fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), "react-fgr-cold-boundary-")));
    await mkdir(join(fixtureRoot, "src"), { recursive: true });
    await symlink(join(repositoryRoot, "node_modules"), join(fixtureRoot, "node_modules"), "dir");

    await Promise.all([
      writeFile(join(fixtureRoot, "package.json"), JSON.stringify({ private: true, type: "module" })),
      writeFile(
        join(fixtureRoot, "index.html"),
        '<link rel="icon" href="data:," /><main id="root"></main><script type="module" src="/src/main.ts"></script>',
      ),
      writeFile(
        join(fixtureRoot, "src/main.ts"),
        `
          import { render } from ${JSON.stringify(runtimeModule)};
          import { App } from "./App";
          const root = document.getElementById("root");
          if (!root) throw new Error("missing root");
          const dispose = render(() => App({}), root);
          if (import.meta.hot) import.meta.hot.dispose(dispose);
        `,
      ),
      writeFile(
        join(fixtureRoot, "src/App.tsx"),
        `
          import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
          const client = new QueryClient();
          export function App() {
            return <QueryClientProvider client={client}><p data-ready>ready</p></QueryClientProvider>;
          }
        `,
      ),
    ]);

    server = await createServer({
      root: fixtureRoot,
      configFile: false,
      logLevel: "silent",
      plugins: [
        reactFgr({
          include: (id) => id.endsWith("/src/App.tsx"),
          runtimeModule,
          reactCompatModule,
        }),
      ],
      optimizeDeps: { force: true },
      server: {
        host: "127.0.0.1",
        port: 0,
        fs: { allow: [fixtureRoot, repositoryRoot] },
      },
    });
    await server.listen();

    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("cold boundary fixture did not expose a TCP port");

    // --no-sandbox: CI runners disable the unprivileged user namespaces Chrome's
    // sandbox needs. The pages here are fixtures this suite generates.
    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    const errors = collectErrors(page);
    // Generous: this fixture forces dependency optimization, and the suite now
    // runs four Chromium files that compete for the same machine.
    await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    // Optimization can reload between finding a node and adopting its handle.
    await page.waitForFunction(() => !!document.querySelector("[data-ready]"), { timeout: 30_000 });
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(
      errors.filter((error) => error.includes("Invalid hook call") || error.includes("reading 'useEffect'")),
    ).toEqual([]);
  }, 60_000);

  it("updates a compiled leaf without refreshing its React parent or sibling", async () => {
    fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), "react-fgr-hmr-")));
    await mkdir(join(fixtureRoot, "src/fgr"), { recursive: true });
    await symlink(join(repositoryRoot, "node_modules"), join(fixtureRoot, "node_modules"), "dir");

    await Promise.all([
      writeFile(join(fixtureRoot, "package.json"), JSON.stringify({ private: true, type: "module" })),
      writeFile(
        join(fixtureRoot, "index.html"),
        '<link rel="icon" href="data:," /><main id="root"></main><script type="module" src="/src/main.tsx"></script>',
      ),
      writeFile(
        join(fixtureRoot, "src/main.tsx"),
        `
          import { StrictMode } from "react";
          import { createRoot } from "react-dom/client";
          import { App } from "./App";
          createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
        `,
      ),
      writeFile(
        join(fixtureRoot, "src/App.tsx"),
        `
          import { useContext, useEffect, useState } from "react";
          import { bridge } from ${JSON.stringify(reactCompatModule)};
          import { Context } from "provider-kit";
          import { Leaf } from "./fgr/Leaf";
          import { Other } from "./fgr/Other";

          const LeafForReact = bridge(Leaf);
          const OtherForReact = bridge(Other);

          function UnrelatedSibling() {
            window.__siblingRenders = (window.__siblingRenders ?? 0) + 1;
            useEffect(() => {
              window.__siblingMounts = (window.__siblingMounts ?? 0) + 1;
            }, []);
            return <aside data-sibling>unchanged sibling</aside>;
          }

          function SlotChild() {
            const [count, setCount] = useState(0);
            const context = useContext(Context);
            return <button data-slot-child onClick={() => setCount((value) => value + 1)}>{context}:slot={count}</button>;
          }

          export function App() {
            window.__appRenders = (window.__appRenders ?? 0) + 1;
            return <><UnrelatedSibling /><LeafForReact><SlotChild /></LeafForReact><OtherForReact /></>;
          }
        `,
      ),
      writeLeaf("version one"),
      writeChild("child one"),
      writeHook("hook one"),
      writeFile(
        join(fixtureRoot, "src/Provider.tsx"),
        `import { createContext } from "react";
         export const Context = createContext("missing");
         export function Provider({ children }) { return <Context.Provider value="provider">{children}</Context.Provider>; }`,
      ),
      writeFile(
        join(fixtureRoot, "src/fgr/Other.tsx"),
        `export function Other() { return <section data-other>independent compiled root</section>; }`,
      ),
    ]);

    const fineGrainedFiles = /\/src\/fgr\/.*\.[jt]sx?$/;
    server = await createServer({
      root: fixtureRoot,
      configFile: false,
      logLevel: "silent",
      plugins: [
        reactFgr({
          include: (id) => fineGrainedFiles.test(id),
          runtimeModule,
          reactCompatModule,
        }),
        react({ exclude: fineGrainedFiles }),
      ],
      resolve: { alias: { "provider-kit": join(fixtureRoot, "src/Provider.tsx") } },
      server: {
        host: "127.0.0.1",
        port: 0,
        fs: { allow: [fixtureRoot, repositoryRoot] },
      },
    });
    await server.listen();

    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("HMR fixture did not expose a TCP port");

    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    const errors = collectErrors(page);
    await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "domcontentloaded", timeout: 5_000 });
    try {
      await page.waitForSelector("[data-leaf]", { timeout: 5_000 });
    } catch (error) {
      throw new Error(`HMR fixture did not mount: ${errors.join("\n") || String(error)}\n${await page.content()}`);
    }
    await page.click("[data-slot-child]");

    const before = await page.evaluate(() => {
      (window as any).__otherNode = document.querySelector("[data-other]");
      (window as any).__slotNode = document.querySelector("[data-slot-child]");
      return {
        appRenders: (window as any).__appRenders,
        siblingRenders: (window as any).__siblingRenders,
        siblingMounts: (window as any).__siblingMounts,
        slotText: document.querySelector("[data-slot-child]")?.textContent,
      };
    });

    await writeLeaf("version two");
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    const after = await page.evaluate(() => ({
      appRenders: (window as any).__appRenders,
      siblingRenders: (window as any).__siblingRenders,
      siblingMounts: (window as any).__siblingMounts,
      text: document.querySelector("[data-leaf]")?.textContent,
      leaves: document.querySelectorAll("[data-leaf]").length,
      others: document.querySelectorAll("[data-other]").length,
      sameOther: (window as any).__otherNode === document.querySelector("[data-other]"),
      sameSlot: (window as any).__slotNode === document.querySelector("[data-slot-child]"),
      slotText: document.querySelector("[data-slot-child]")?.textContent,
      hosts: document.querySelectorAll("fgr-children").length,
    }));

    expect(after).toEqual({
      ...before,
      text: "version twochild onehook oneprovider:slot=1",
      leaves: 1,
      others: 1,
      sameOther: true,
      sameSlot: true,
      hosts: 1,
    });

    await writeLeaf("version three", false);
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    const afterProviderRemoval = await page.evaluate(() => ({
      appRenders: (window as any).__appRenders,
      siblingRenders: (window as any).__siblingRenders,
      siblingMounts: (window as any).__siblingMounts,
      text: document.querySelector("[data-leaf]")?.textContent,
      leaves: document.querySelectorAll("[data-leaf]").length,
      others: document.querySelectorAll("[data-other]").length,
      sameOther: (window as any).__otherNode === document.querySelector("[data-other]"),
      sameSlot: (window as any).__slotNode === document.querySelector("[data-slot-child]"),
      slotText: document.querySelector("[data-slot-child]")?.textContent,
      hosts: document.querySelectorAll("fgr-children").length,
    }));

    expect(afterProviderRemoval).toEqual({
      ...before,
      text: "version threechild onehook onemissing:slot=0",
      leaves: 1,
      others: 1,
      sameOther: true,
      sameSlot: false,
      slotText: "missing:slot=0",
      hosts: 1,
    });
    await page.evaluate(() => { (window as any).__slotNode = document.querySelector("[data-slot-child]"); });
    await page.click("[data-slot-child]");

    await writeChild("child two");
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    const afterDependencyEdit = await page.evaluate(() => ({
      appRenders: (window as any).__appRenders,
      siblingRenders: (window as any).__siblingRenders,
      siblingMounts: (window as any).__siblingMounts,
      text: document.querySelector("[data-leaf]")?.textContent,
      leaves: document.querySelectorAll("[data-leaf]").length,
      children: document.querySelectorAll("[data-child]").length,
      others: document.querySelectorAll("[data-other]").length,
      sameOther: (window as any).__otherNode === document.querySelector("[data-other]"),
      sameSlot: (window as any).__slotNode === document.querySelector("[data-slot-child]"),
      slotText: document.querySelector("[data-slot-child]")?.textContent,
      hosts: document.querySelectorAll("fgr-children").length,
    }));

    expect(afterDependencyEdit).toEqual({
      ...before,
      text: "version threechild twohook onemissing:slot=1",
      leaves: 1,
      children: 1,
      others: 1,
      sameOther: true,
      sameSlot: true,
      slotText: "missing:slot=1",
      hosts: 1,
    });

    await writeHook("hook two");
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    expect(
      await page.evaluate(() => ({
        appRenders: (window as any).__appRenders,
        siblingRenders: (window as any).__siblingRenders,
        siblingMounts: (window as any).__siblingMounts,
        text: document.querySelector("[data-leaf]")?.textContent,
        others: document.querySelectorAll("[data-other]").length,
        sameOther: (window as any).__otherNode === document.querySelector("[data-other]"),
        sameSlot: (window as any).__slotNode === document.querySelector("[data-slot-child]"),
        slotText: document.querySelector("[data-slot-child]")?.textContent,
        hosts: document.querySelectorAll("fgr-children").length,
      })),
    ).toEqual({
      ...before,
      text: "version threechild twohook twomissing:slot=1",
      others: 1,
      sameOther: true,
      sameSlot: true,
      slotText: "missing:slot=1",
      hosts: 1,
    });
    expect(errors).toEqual([]);
  }, 15_000);

  it("falls back to Vite propagation when no React bridge observes the export", async () => {
    fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), "react-fgr-root-hmr-")));
    await mkdir(join(fixtureRoot, "src/fgr"), { recursive: true });
    await symlink(join(repositoryRoot, "node_modules"), join(fixtureRoot, "node_modules"), "dir");

    await Promise.all([
      writeFile(join(fixtureRoot, "package.json"), JSON.stringify({ private: true, type: "module" })),
      writeFile(
        join(fixtureRoot, "index.html"),
        '<link rel="icon" href="data:," /><main id="root"></main><script type="module" src="/src/main.ts"></script>',
      ),
      writeFile(
        join(fixtureRoot, "src/main.ts"),
        `
          import { render } from ${JSON.stringify(runtimeModule)};
          import { RootLeaf } from "./fgr/RootLeaf";
          const root = document.getElementById("root");
          if (!root) throw new Error("missing root");
          const dispose = render(() => RootLeaf({}), root);
          if (import.meta.hot) import.meta.hot.dispose(dispose);
        `,
      ),
      writeRootLeaf("root version one"),
    ]);

    const fineGrainedFiles = /\/src\/fgr\/.*\.[jt]sx?$/;
    server = await createServer({
      root: fixtureRoot,
      configFile: false,
      logLevel: "silent",
      plugins: [
        reactFgr({
          include: (id) => fineGrainedFiles.test(id),
          runtimeModule,
          reactCompatModule,
        }),
      ],
      server: {
        host: "127.0.0.1",
        port: 0,
        fs: { allow: [fixtureRoot, repositoryRoot] },
      },
    });
    await server.listen();

    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("root HMR fixture did not expose a TCP port");

    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    const errors = collectErrors(page);
    await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "domcontentloaded", timeout: 5_000 });
    await page.waitForSelector("[data-root-leaf]", { timeout: 5_000 });

    await writeRootLeaf("root version two");
    await page.waitForFunction(
      () => document.querySelector("[data-root-leaf]")?.textContent === "root version two",
      { timeout: 5_000 },
    );

    expect(await page.$$eval("[data-root-leaf]", (nodes) => nodes.map((node) => node.textContent))).toEqual([
      "root version two",
    ]);
    expect(errors).toEqual([]);
  }, 15_000);

  // The pass now mutates the lowered program instead of re-parsing the emitted
  // code, so that the module is generated once and its source map survives.
  const hotten = (source: string, units: Array<{ name: string; mode: string }>, moduleId: string) => {
    const program = parseModule(source, moduleId).program;
    const applied = injectViteHmr(program, { moduleId, runtimeModule, units });
    return { applied, program };
  };

  it("leaves mixed native and React-bailout modules for Vite to propagate", () => {
    const { applied } = hotten(
      "export function Native() {}\nexport function ReactBailout() {}",
      [
        { name: "Native", mode: "native" },
        { name: "ReactBailout", mode: "bailout" },
      ],
      "/src/fgr/Mixed.tsx",
    );
    expect(applied).toBe(false);
  });

  it("leaves modules with non-compiled runtime exports for Vite to propagate", () => {
    const { applied } = hotten(
      'export const label = "one";\nexport function Native() {}',
      [{ name: "Native", mode: "native" }],
      "/src/fgr/MixedExports.tsx",
    );
    expect(applied).toBe(false);
  });

  it("accepts compiler output that still contains TypeScript for Vite's later transform", () => {
    const { applied, program } = hotten(
      `import type { CSSProperties } from "react";
       export interface NativeProps { style: CSSProperties }
       export function Native(props: NativeProps) { return props.style; }`,
      [{ name: "Native", mode: "native" }],
      "/src/fgr/Typed.tsx",
    );
    expect(applied).toBe(true);
    // Type-only declarations are erased by Vite later; the pass must not choke
    // on them, and must still make the module its own hot endpoint.
    expect(JSON.stringify(program)).toContain("hotUpdateHandled");
  });
});

async function writeLeaf(label: string, provider = true): Promise<void> {
  if (!fixtureRoot) throw new Error("HMR fixture is not initialized");
  const view = `<section data-leaf>${label}<Child />{message}{children}</section>`;
  await writeFile(
    join(fixtureRoot, "src/fgr/Leaf.tsx"),
    `
      import { Child } from "./Child";
      import { useMessage } from "./useMessage";
      import { Provider } from "provider-kit";
      export function Leaf({ children }) {
        const message = useMessage();
        return ${provider ? `<Provider>${view}</Provider>` : view};
      }
    `,
  );
}

async function writeChild(label: string): Promise<void> {
  if (!fixtureRoot) throw new Error("HMR fixture is not initialized");
  await writeFile(
    join(fixtureRoot, "src/fgr/Child.tsx"),
    `export function Child() { return <span data-child>${label}</span>; }`,
  );
}

async function writeRootLeaf(label: string): Promise<void> {
  if (!fixtureRoot) throw new Error("HMR fixture is not initialized");
  await writeFile(
    join(fixtureRoot, "src/fgr/RootLeaf.tsx"),
    `export function RootLeaf() { return <section data-root-leaf>${label}</section>; }`,
  );
}

async function writeHook(label: string): Promise<void> {
  if (!fixtureRoot) throw new Error("HMR fixture is not initialized");
  await writeFile(
    join(fixtureRoot, "src/fgr/useMessage.ts"),
    `export function useMessage() { return ${JSON.stringify(label)}; }`,
  );
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error: unknown) =>
    errors.push(error instanceof Error ? (error.stack ?? error.message) : String(error)),
  );
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}
