/**
 * Form Actions, with React as the oracle, in a real browser.
 *
 * happy-dom cannot submit a form: neither `requestSubmit()` nor a submit
 * button's `click()` produces the event, so React's form-action plugin never
 * runs and any comparison written there passes vacuously against an empty
 * React arm. That is the failure this file exists to prevent, so it asserts
 * React was observed before it compares.
 *
 * One Vite app mounts both arms side by side from one fixture source. The two
 * arm modules differ only in their prelude — React needs a class error
 * boundary and the compiled runtime provides one — so the components under
 * comparison are the same text, not two transcriptions of it.
 */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as React from "react";
import { compile } from "../src/compiler/index.js";
import * as reactCompat from "../src/runtime/react.js";
import * as runtime from "../src/runtime/index.js";
import { renderToString } from "../src/runtime/server.js";
import reactFgr from "../src/vite.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runtimeModule = join(repositoryRoot, "src/runtime/index.ts");
const hydrateModule = join(repositoryRoot, "src/runtime/hydrate.ts");

/** Compiled `hydratable`, as any build with a server side must be. */
function serverRender(source: string): string {
  const result = compile(source, { inject: true, hydratable: true });
  const names = result.ir.components.map((component) => component.name);
  const factory = new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`);
  const exports = factory({ ...runtime, ...reactCompat, React }) as Record<string, any>;
  return renderToString(() => exports.App({}));
}

/**
 * The fixture both engines run. `record` and `ErrorBoundary` arrive from the
 * arm's prelude; everything below is byte-identical across the two.
 */
const BODY = `
  import { useState } from "react";

  function Basic() {
    const [saved, setSaved] = useState("none");
    async function save(data) {
      record("basic:" + data.get("who") + "/" + data.get("note") + "/" + data.get("ok"));
      await Promise.resolve();
      setSaved(String(data.get("who")));
    }
    return (
      <form data-form="basic" action={save}>
        <input name="who" defaultValue="ada" />
        <textarea name="note" defaultValue="hi" />
        <input name="ok" type="checkbox" defaultChecked={true} />
        <button data-go="basic" type="submit">go</button>
        <b data-out="basic">{saved}</b>
      </form>
    );
  }

  function Override() {
    async function base(data) { record("base:" + data.get("intent")); }
    async function extra(data) { record("extra:" + data.get("intent")); }
    return (
      <form data-form="override" action={base}>
        <button data-go="override-base" type="submit" name="intent" value="save">save</button>
        <button data-go="override-extra" type="submit" name="intent" value="draft" formAction={extra}>draft</button>
      </form>
    );
  }

  function Failing() {
    async function boom() {
      record("boom");
      await Promise.resolve();
      throw new Error("save failed");
    }
    return <form data-form="failing" action={boom}><button data-go="failing" type="submit">go</button></form>;
  }

  export function App() {
    return (
      <div>
        <Basic />
        <Override />
        <ErrorBoundary fallback={<p data-out="failing">contained</p>}><Failing /></ErrorBoundary>
      </div>
    );
  }
`;

const REACT_PRELUDE = `
  import { Component } from "react";
  import { record } from "../log-react";
  class ErrorBoundary extends Component {
    constructor(props) { super(props); this.state = { failed: false }; }
    static getDerivedStateFromError() { return { failed: true }; }
    render() { return this.state.failed ? this.props.fallback : this.props.children; }
  }
`;

// `ErrorBoundary` written bare resolves to the runtime's own, which is why the
// compiled arm needs no class and no import for it.
const FGR_PRELUDE = `
  import { record } from "../log-fgr";
`;

/**
 * The pre-hydration fixture. No hooks and no imports, so the same text compiles
 * both here — for the server markup — and through the Vite plugin for the
 * client that adopts it.
 */
const REPLAY_BODY = `
  function Replay() {
    async function save(data) {
      window.__replayed = (window.__replayed || []).concat(data.get("who") + "/" + data.get("intent"));
    }
    async function draft(data) {
      window.__replayed = (window.__replayed || []).concat("draft:" + data.get("who") + "/" + data.get("intent"));
    }
    return (
      <form data-form="replay" action={save}>
        <input name="who" defaultValue="ada" />
        <button data-go="save" type="submit" name="intent" value="save">save</button>
        <button data-go="draft" type="submit" name="intent" value="draft" formAction={draft}>draft</button>
      </form>
    );
  }
  export function App() {
    return (
      <div>
        <Replay />
        <form data-form="url" action="/save"><input name="who" defaultValue="bob" /></form>
      </div>
    );
  }
`;

let browser: Browser | undefined;
let server: ViteDevServer | undefined;
let fixtureRoot: string | undefined;
let page: Page;
let origin = "";
let pageErrors: string[] = [];

beforeAll(async () => {
  fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), "react-fgr-form-actions-")));
  await mkdir(join(fixtureRoot, "src/fgr"), { recursive: true });
  await mkdir(join(fixtureRoot, "src/react"), { recursive: true });
  await symlink(join(repositoryRoot, "node_modules"), join(fixtureRoot, "node_modules"), "dir");

  const log = (engine: string) =>
    `export const record = (event) => { (window.__seen ??= []).push(${JSON.stringify(engine)} + ":" + event); };`;

  await Promise.all([
    writeFile(join(fixtureRoot, "package.json"), JSON.stringify({ private: true, type: "module" })),
    writeFile(
      join(fixtureRoot, "index.html"),
      '<!doctype html><html><body><link rel="icon" href="data:," />' +
        '<main id="react"></main><main id="fgr"></main>' +
        '<script type="module" src="/src/main.tsx"></script></body></html>',
    ),
    // Outside the compiled set on purpose: a `const record = …` declared inside
    // a compiled module would be classified as a unit of the graph.
    writeFile(join(fixtureRoot, "src/log-react.ts"), log("react")),
    writeFile(join(fixtureRoot, "src/log-fgr.ts"), log("fgr")),
    writeFile(join(fixtureRoot, "src/react/App.tsx"), REACT_PRELUDE + BODY),
    writeFile(join(fixtureRoot, "src/fgr/App.tsx"), FGR_PRELUDE + BODY),
    writeFile(join(fixtureRoot, "src/fgr/Replay.tsx"), REPLAY_BODY),
    writeFile(
      join(fixtureRoot, "replay.html"),
      '<!doctype html><html><body><link rel="icon" href="data:," /><div id="root">' +
        serverRender(REPLAY_BODY) +
        '</div><script type="module" src="/src/replay-main.ts"></script></body></html>',
    ),
    // Hydration is called by hand, so a submit can land in the window between
    // the parser reaching the form and the Action attaching — which is the
    // whole subject here and impossible to hit reliably by racing a bundle.
    writeFile(
      join(fixtureRoot, "src/replay-main.ts"),
      `
        import { hydrate } from ${JSON.stringify(hydrateModule)};
        import { App } from "./fgr/Replay";
        window.__hydrate = () => hydrate(() => App({}), document.getElementById("root"));
        window.__ready = true;
      `,
    ),
    writeFile(
      join(fixtureRoot, "src/main.tsx"),
      `
        import { createRoot } from "react-dom/client";
        import { render } from ${JSON.stringify(runtimeModule)};
        import { App as ReactApp } from "./react/App";
        import { App as FgrApp } from "./fgr/App";
        createRoot(document.getElementById("react")).render(<ReactApp />);
        render(() => FgrApp({}), document.getElementById("fgr"));
      `,
    ),
  ]);

  const compiled = /\/src\/fgr\/.*\.[jt]sx?$/;
  server = await createServer({
    root: fixtureRoot,
    configFile: false,
    logLevel: "silent",
    // Its own optimizer cache. The fixture symlinks the repository's
    // `node_modules`, so the default cache directory is shared with every other
    // Chromium fixture running at the same time, and they overwrite each other.
    cacheDir: join(fixtureRoot, ".vite"),
    plugins: [
      reactFgr({ include: (id) => compiled.test(id), runtimeModule, hydratable: true, hydrateModule }),
      react({ exclude: compiled }),
    ],
    server: { host: "127.0.0.1", port: 0, fs: { allow: [fixtureRoot, repositoryRoot] } },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("form-action fixture did not expose a TCP port");

  browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
  page = await browser.newPage();
  page.on("pageerror", (error: unknown) => {
    pageErrors.push(error instanceof Error ? error.message : String(error));
  });
  // Generous: this is one of four Chromium files in the suite and they compete
  // for the machine, so first paint here waits on dependency optimization too.
  origin = `http://127.0.0.1:${address.port}`;
  await page.goto(`${origin}/`, { waitUntil: "domcontentloaded", timeout: 30_000 });
  try {
    await page.waitForSelector('#react [data-form="basic"]', { timeout: 30_000 });
    await page.waitForSelector('#fgr [data-form="basic"]', { timeout: 30_000 });
  } catch (error) {
    throw new Error(`fixture did not mount: ${pageErrors.join("\n") || String(error)}\n${await page.content()}`);
  }
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
});

/** How a submission is started. Each is a thing a real consumer does. */
type Trigger = "click" | "requestSubmit" | "dispatch";

async function submit(form: string, trigger: Trigger, go?: string): Promise<void> {
  pageErrors = [];
  await page.evaluate(
    (formSelector, how, goSelector) => {
      (window as any).__seen = [];
      for (const arm of ["#react", "#fgr"]) {
        const element = document.querySelector(`${arm} ${formSelector}`) as HTMLFormElement;
        const button = goSelector ? (document.querySelector(`${arm} ${goSelector}`) as HTMLButtonElement) : null;
        if (how === "click") (button ?? element.querySelector("button")!).click();
        else if (how === "requestSubmit") element.requestSubmit(button ?? undefined);
        else element.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      }
    },
    form,
    trigger,
    go ?? null,
  );
  await new Promise((settle) => setTimeout(settle, 400));
}

const seen = () => page.evaluate(() => ((window as any).__seen ?? []) as string[]);

/** What one engine recorded, in order. */
const arm = (events: string[], engine: "react" | "fgr") =>
  events.filter((event) => event.startsWith(`${engine}:`)).map((event) => event.slice(engine.length + 1));

/** Both arms agree, and React's arm actually ran. */
function agree(events: string[]): string[] {
  const react = arm(events, "react");
  expect(react, "React's arm recorded nothing; the comparison would be vacuous").not.toEqual([]);
  expect(arm(events, "fgr")).toEqual(react);
  return react;
}

async function text(selector: string): Promise<{ react: string; fgr: string }> {
  return page.evaluate(
    (target) => ({
      react: document.querySelector(`#react ${target}`)?.textContent ?? "",
      fgr: document.querySelector(`#fgr ${target}`)?.textContent ?? "",
    }),
    selector,
  );
}

describe("form Actions against React 19, in Chromium", () => {
  it("runs the action with the form's FormData and commits its writes", async () => {
    await submit('[data-form="basic"]', "click", '[data-go="basic"]');
    expect(agree(await seen())).toEqual(["basic:ada/hi/on"]);
    const out = await text('[data-out="basic"]');
    expect(out.fgr).toBe(out.react);
    expect(out.react).toBe("ada");
  }, 20_000);

  // Every uncontrolled default: an input's, a textarea's (its text content) and
  // a checkbox's. A default written as a property rather than an attribute
  // survives until the first reset and then vanishes, which is why all three
  // are dirtied here before the submit that resets them.
  it("resets every uncontrolled field to its default once the action settles", async () => {
    const dirty = () =>
      page.evaluate(() => {
        for (const arm of ["#react", "#fgr"]) {
          const form = document.querySelector(`${arm} [data-form="basic"]`) as HTMLFormElement;
          (form.querySelector('input[name="who"]') as HTMLInputElement).value = "hopper";
          (form.querySelector("textarea") as HTMLTextAreaElement).value = "bye";
          (form.querySelector('input[name="ok"]') as HTMLInputElement).checked = false;
        }
      });
    const fields = () =>
      page.evaluate(() =>
        ["#react", "#fgr"].map((arm) => {
          const form = document.querySelector(`${arm} [data-form="basic"]`) as HTMLFormElement;
          return [
            (form.querySelector('input[name="who"]') as HTMLInputElement).value,
            (form.querySelector("textarea") as HTMLTextAreaElement).value,
            String((form.querySelector('input[name="ok"]') as HTMLInputElement).checked),
          ].join("/");
        }),
      );

    await dirty();
    await submit('[data-form="basic"]', "click", '[data-go="basic"]');
    expect(agree(await seen())).toEqual(["basic:hopper/bye/null"]);
    const [react, fgr] = await fields();
    expect(fgr).toBe(react);
    expect(react).toBe("ada/hi/true");
  }, 20_000);

  it("lets formAction on the submitter override the form's own action", async () => {
    await submit('[data-form="override"]', "click", '[data-go="override-base"]');
    expect(agree(await seen())).toEqual(["base:save"]);

    await submit('[data-form="override"]', "click", '[data-go="override-extra"]');
    expect(agree(await seen())).toEqual(["extra:null"]);
  }, 20_000);

  it("routes a rejected action to the nearest error boundary", async () => {
    await submit('[data-form="failing"]', "click", '[data-go="failing"]');
    expect(agree(await seen())).toEqual(["boom"]);
    const out = await text('[data-out="failing"]');
    expect(out.fgr).toBe(out.react);
    expect(out.react).toBe("contained");
  }, 20_000);

  it("treats requestSubmit as a submission, as React does", async () => {
    await submit('[data-form="basic"]', "requestSubmit", '[data-go="basic"]');
    expect(agree(await seen())).toEqual(["basic:ada/hi/on"]);
  }, 20_000);

  // #28 was filed on the belief that React ignores a dispatched `submit` and we
  // do not. It does not ignore it: React's plugin listens at the root container
  // and a bubbling submit event reaches it like any other. What happy-dom could
  // not do was produce the event at all, from `requestSubmit()` or a click —
  // which read as React declining, and is why measuring in Chromium came first.
  it("runs the action for a bare dispatched submit event, as React does", async () => {
    await submit('[data-form="basic"]', "dispatch");
    expect(agree(await seen())).toEqual(["basic:ada/hi/on"]);
    expect(pageErrors).toEqual([]);
  }, 20_000);
});

describe("a form submitted before its Action is attached", () => {
  /** Loads the server-rendered page and stops short of hydrating it. */
  async function load(): Promise<void> {
    pageErrors = [];
    await page.goto(`${origin}/replay.html`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForFunction(() => (window as any).__ready === true, { timeout: 30_000 });
  }

  async function submitEarly(go: string): Promise<void> {
    await page.evaluate((goSelector) => {
      const form = document.querySelector('[data-form="replay"]') as HTMLFormElement;
      form.requestSubmit(document.querySelector(goSelector) as HTMLButtonElement);
    }, go);
  }

  async function hydrate(): Promise<string[] | null> {
    await page.evaluate(() => (window as any).__hydrate());
    await new Promise((settle) => setTimeout(settle, 300));
    return page.evaluate(() => ((window as any).__replayed ?? null) as string[] | null);
  }

  it("replays it once the Action attaches, carrying the submitter's own field", async () => {
    await load();
    // The script deletes itself as it runs, so the markup the client adopts is
    // the markup the server wrote.
    expect(await page.evaluate(() => document.querySelectorAll("script[data-fgr-form-replay]").length)).toBe(0);

    await submitEarly('[data-go="save"]');
    expect(await page.evaluate(() => (window as any).__replayed ?? null)).toBe(null);
    expect(page.url()).toContain("/replay.html");

    expect(await hydrate()).toEqual(["ada/save"]);
    expect(pageErrors).toEqual([]);
  }, 30_000);

  it("resolves the Action through the submitter that named it", async () => {
    await load();
    await submitEarly('[data-go="draft"]');
    // `draft` ran, and the submitter's own name and value stayed out of the
    // FormData, because they chose the handler rather than being a field.
    expect(await hydrate()).toEqual(["draft:ada/null"]);
    expect(pageErrors).toEqual([]);
  }, 30_000);

  it("leaves a form whose action is a real URL untouched", async () => {
    await load();
    expect(
      await page.evaluate(() => {
        const cancelled = (selector: string) =>
          !document
            .querySelector(selector)!
            .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        return [cancelled('[data-form="replay"]'), cancelled('[data-form="url"]')];
      }),
    ).toEqual([true, false]);
  }, 30_000);
});
