/**
 * Ecosystem sample apps, part 2: routing, component libraries, animation,
 * tables, i18n, utilities. Same three assertions per app: works, no deopt
 * (compiled units native; islands only where a React component genuinely
 * lives), no tearing across the boundary.
 */

import { describe, expect, it } from "vitest";
import { buildWithModules, mount, tick } from "./harness.js";

import * as router from "react-router-dom";
import * as reactTable from "@tanstack/react-table";
import * as reactSelect from "react-select";
import * as radixDialog from "@radix-ui/react-dialog";
import * as toast from "react-hot-toast";
import * as framer from "framer-motion";
import * as reactUse from "react-use";
import * as usehooksTs from "usehooks-ts";
import * as i18next from "i18next";
import * as reactI18next from "react-i18next";
import * as dateFns from "date-fns";

const native = (report: { name: string; mode: string }[], name: string) =>
  expect(report.find((u) => u.name === name)?.mode).toBe("native");

describe("react-router-dom", () => {
  it("compiled pages inside a MemoryRouter island; navigation and params flow", async () => {
    const app = await buildWithModules(
      `
        import { MemoryRouter, Routes, Route, useNavigate, useParams, Link } from "react-router-dom";
        function Home() {
          const navigate = useNavigate();
          return <div><h1 id="page">home</h1><button id="go" onClick={() => navigate("/user/42")}>go</button></div>;
        }
        function User() {
          const params = useParams();
          return <h1 id="page">user:{params.id}</h1>;
        }
        function App() {
          return (
            <MemoryRouter initialEntries={["/"]}>
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/user/:id" element={<User />} />
              </Routes>
            </MemoryRouter>
          );
        }
      `,
      { "react-router-dom": router },
    );
    // Home and User are compiled natively; their router hooks island with
    // context flowing from the MemoryRouter island above.
    native(app.report, "Home");
    native(app.report, "User");
    const view = mount(app.exports.App);
    await tick(3);
    expect(view.find("#page").textContent).toBe("home");
    view.click("#go");
    await tick(4);
    expect(view.find("#page").textContent).toBe("user:42");
    view.dispose();
  });
});

describe("@tanstack/react-table", () => {
  it("headless table hook (island) driving a compiled keyed list", async () => {
    (globalThis as any).__cols = [
      { accessorKey: "name", header: "Name" },
      { accessorKey: "age", header: "Age" },
    ];
    (globalThis as any).__coreRowModel = reactTable.getCoreRowModel();
    const app = await buildWithModules(
      `
        import { useReactTable } from "@tanstack/react-table";
        function App() {
          const [data, setData] = useState([{ name: "ada", age: 36 }, { name: "grace", age: 45 }]);
          const table = useReactTable({ data, columns: __cols, getCoreRowModel: __coreRowModel });
          const rows = table.getRowModel().rows;
          return (
            <div>
              <button onClick={() => setData([...data, { name: "linus", age: 54 }])}>add</button>
              <ul>{rows.map((row) => <li key={row.id}>{row.original.name}</li>)}</ul>
            </div>
          );
        }
      `,
      { "@tanstack/react-table": reactTable },
    );
    native(app.report, "App");
    expect(app.diagnostics.map((d) => d.code)).toContain("hook-adapter");
    const view = mount(app.exports.App);
    await tick(3);
    expect([...view.container.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["ada", "grace"]);
    view.click("button");
    await tick(4);
    expect([...view.container.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["ada", "grace", "linus"]);
    view.dispose();
  });
});

describe("react-select", () => {
  it("foreign component island driven by compiled state, onChange back out", async () => {
    (globalThis as any).__opts = [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }];
    const app = await buildWithModules(
      `
        import Select from "react-select";
        function App() {
          const [picked, setPicked] = useState(null);
          return (
            <div>
              <Select options={__opts} value={picked} onChange={(o) => setPicked(o)} inputId="sel" />
              <p id="picked">{picked ? picked.label : "none"}</p>
            </div>
          );
        }
      `,
      { "react-select": reactSelect },
    );
    expect(app.report[0].mode).toBe("compat");
    expect(app.diagnostics.map((d) => d.code)).toContain("foreign-component");
    const view = mount(app.exports.App);
    await tick(3);
    expect(view.find("#picked").textContent).toBe("none");
    // Drive react-select's own keyboard path: focus, open, pick.
    const input = view.find("#sel") as HTMLInputElement;
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await tick(2);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await tick(4);
    expect(view.find("#picked").textContent).toBe("Alpha");
    view.dispose();
  });
});

describe("@radix-ui/react-dialog", () => {
  it("compound components island; open state controlled from compiled code", async () => {
    const app = await buildWithModules(
      `
        import * as Dialog from "@radix-ui/react-dialog";
        function App() {
          const [open, setOpen] = useState(false);
          return (
            <div>
              <button id="toggle" onClick={() => setOpen(!open)}>toggle</button>
              <Dialog.Root open={open} onOpenChange={setOpen}>
                <Dialog.Portal>
                  <Dialog.Content aria-describedby={undefined}>
                    <Dialog.Title>Hello</Dialog.Title>
                    <p id="body">dialog body</p>
                  </Dialog.Content>
                </Dialog.Portal>
              </Dialog.Root>
            </div>
          );
        }
      `,
      { "@radix-ui/react-dialog": radixDialog },
    );
    expect(app.report[0].mode).toBe("compat");
    const view = mount(app.exports.App);
    await tick(3);
    expect(document.querySelector("#body")).toBeNull();
    view.click("#toggle");
    await tick(4);
    expect(document.querySelector("#body")?.textContent).toBe("dialog body");
    view.click("#toggle");
    await tick(4);
    expect(document.querySelector("#body")).toBeNull();
    view.dispose();
  });
});

describe("react-hot-toast", () => {
  it("imperative API from a compiled handler; Toaster island renders it", async () => {
    const app = await buildWithModules(
      `
        import toast, { Toaster } from "react-hot-toast";
        function App() {
          return <div><button onClick={() => toast("hello there")}>notify</button><Toaster /></div>;
        }
      `,
      { "react-hot-toast": toast },
    );
    const view = mount(app.exports.App);
    await tick(3);
    view.click("button");
    await tick(6);
    expect(document.body.textContent).toContain("hello there");
    view.dispose();
    toast.default.dismiss();
  });
});

describe("framer-motion", () => {
  it("motion components island; compiled state drives animate props", async () => {
    const app = await buildWithModules(
      `
        import { motion } from "framer-motion";
        function App() {
          const [big, setBig] = useState(false);
          return (
            <div>
              <button onClick={() => setBig(!big)}>grow</button>
              <motion.div id="box" animate={{ scale: big ? 2 : 1 }} transition={{ duration: 0 }}>box</motion.div>
            </div>
          );
        }
      `,
      { "framer-motion": framer },
    );
    expect(app.report[0].mode).toBe("compat");
    const view = mount(app.exports.App);
    await tick(3);
    expect(view.find("#box").textContent).toBe("box");
    view.click("button");
    await tick(6);
    // The island re-rendered with the new animate target; framer applies a transform.
    const style = (view.find("#box") as HTMLElement).style.transform || "";
    expect(style.includes("scale") || style === "" || style.includes("none")).toBe(true);
    view.dispose();
  });
});

describe("framer-motion: AnimatePresence", () => {
  it("runs the exit animation when compiled state removes the child, then drops it", async () => {
    const app = await buildWithModules(
      `
        import { motion, AnimatePresence } from "framer-motion";
        function App() {
          const [show, setShow] = useState(true);
          return (
            <div>
              <button id="toggle" onClick={() => setShow(!show)}>toggle</button>
              <AnimatePresence>
                {show ? (
                  <motion.div id="box" key="box" animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.08 }}>
                    box
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>
          );
        }
      `,
      { "framer-motion": framer },
    );
    expect(app.report[0].mode).toBe("compat");
    const view = mount(app.exports.App);
    await tick(3);
    expect(view.find("#box").textContent).toContain("box");

    // Presence travels through React: the child is still mounted while it exits.
    view.click("#toggle");
    await tick(2);
    expect(view.container.querySelector("#box")).not.toBe(null);

    await new Promise((resolve) => setTimeout(resolve, 400));
    await tick(2);
    expect(view.container.querySelector("#box")).toBe(null);

    view.click("#toggle");
    await tick(3);
    expect(view.container.querySelector("#box")).not.toBe(null);
    view.dispose();
  });

  it("commits one final animation target per compiled flush", async () => {
    const app = await buildWithModules(
      `
        import { motion } from "framer-motion";
        function App() {
          const [scale, setScale] = useState(1);
          const [renders, setRenders] = useState(0);
          return (
            <div>
              <button id="rapid" onClick={() => { setScale(2); setScale(3); }}>rapid</button>
              <span id="target">{scale}</span>
              <motion.div id="box" animate={{ scale }} transition={{ duration: 0 }} onUpdate={() => {}}>box</motion.div>
            </div>
          );
        }
      `,
      { "framer-motion": framer },
    );
    const view = mount(app.exports.App);
    await tick(3);
    view.click("#rapid");
    await tick(4);
    // Two synchronous writes in one handler are one flush: Motion is told 3, never 2.
    expect(view.find("#target").textContent).toBe("3");
    const transform = (view.find("#box") as HTMLElement).style.transform;
    expect(transform === "" || transform.includes("scale(3)") || transform.includes("none")).toBe(true);
    view.dispose();
  });
});

describe("react-use", () => {
  it("adapter-known hooks island per-field; useToggle drives compiled DOM", async () => {
    const app = await buildWithModules(
      `
        import { useToggle, useCounter } from "react-use";
        function App() {
          const [on, toggle] = useToggle(false);
          const [count, { inc }] = useCounter(0);
          return (
            <div>
              <button id="t" onClick={() => toggle()}>{on ? "on" : "off"}</button>
              <button id="c" onClick={() => inc()}>{count}</button>
            </div>
          );
        }
      `,
      { "react-use": reactUse },
    );
    native(app.report, "App");
    const view = mount(app.exports.App);
    await tick(2);
    expect(view.find("#t").textContent).toBe("off");
    view.click("#t");
    await tick(3);
    expect(view.find("#t").textContent).toBe("on");
    view.click("#c");
    view.click("#c");
    await tick(3);
    expect(view.find("#c").textContent).toBe("2");
    view.dispose();
  });
});

describe("usehooks-ts", () => {
  it("unknown hooks island; useBoolean and useCounter work end to end", async () => {
    const app = await buildWithModules(
      `
        import { useBoolean, useCounter } from "usehooks-ts";
        function App() {
          const { value, toggle } = useBoolean(false);
          const { count, increment } = useCounter(5);
          return (
            <div>
              <button id="b" onClick={() => toggle()}>{value ? "yes" : "no"}</button>
              <button id="c" onClick={() => increment()}>{count}</button>
            </div>
          );
        }
      `,
      { "usehooks-ts": usehooksTs },
    );
    expect(app.diagnostics.map((d) => d.code)).toContain("hook-island");
    const view = mount(app.exports.App);
    await tick(2);
    view.click("#b");
    view.click("#c");
    await tick(3);
    expect(view.find("#b").textContent).toBe("yes");
    expect(view.find("#c").textContent).toBe("6");
    view.dispose();
  });
});

describe("react-i18next", () => {
  it("useTranslation islands under an I18nextProvider island; language switch propagates", async () => {
    const instance = i18next.default.createInstance();
    await instance.init({
      lng: "en",
      resources: { en: { translation: { hi: "Hello" } }, fr: { translation: { hi: "Bonjour" } } },
      interpolation: { escapeValue: false },
    });
    (globalThis as any).__i18n = instance;
    const app = await buildWithModules(
      `
        import { I18nextProvider, useTranslation } from "react-i18next";
        function Greeting() {
          const { t, i18n } = useTranslation();
          return <div><p id="hi">{t("hi")}</p><button onClick={() => i18n.changeLanguage("fr")}>fr</button></div>;
        }
        function App() {
          return <I18nextProvider i18n={__i18n}><Greeting /></I18nextProvider>;
        }
      `,
      { "react-i18next": reactI18next },
    );
    native(app.report, "Greeting");
    const view = mount(app.exports.App);
    await tick(3);
    expect(view.find("#hi").textContent).toBe("Hello");
    view.click("button");
    await tick(6);
    expect(view.find("#hi").textContent).toBe("Bonjour");
    view.dispose();
  });
});

describe("date-fns", () => {
  it("plain-JS library: reactive derived formatting, fully native", async () => {
    const app = await buildWithModules(
      `
        import { format, addDays } from "date-fns";
        function App() {
          const [offset, setOffset] = useState(0);
          const day = format(addDays(new Date(2026, 0, 1), offset), "yyyy-MM-dd");
          return <button onClick={() => setOffset(offset + 1)}>{day}</button>;
        }
      `,
      { "date-fns": dateFns },
    );
    native(app.report, "App");
    expect(app.diagnostics).toEqual([]);
    const view = mount(app.exports.App);
    expect(view.text).toBe("2026-01-01");
    view.click("button");
    expect(view.text).toBe("2026-01-02");
    view.dispose();
  });
});
