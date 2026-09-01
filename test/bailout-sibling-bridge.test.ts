import * as React from "react";
import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import { build, buildWithModules, mount, tick } from "./harness.js";

/**
 * A bailed-out component rendering a *sibling module's* native component must
 * go through a bridge, exactly like a locally compiled one. Before #96 the
 * emitted `React.createElement(Modal, ...)` handed React the raw compiled
 * function, which returns a DOM node — "Objects are not valid as a React
 * child (found: [object HTMLDialogElement])".
 */

const MODAL = `
  function Modal({ children }) {
    const ref = useRef(null);
    useEffect(() => { ref.current?.showModal?.(); }, []);
    return <dialog id="modal" ref={ref}>{children}</dialog>;
  }
`;

// Bails out: useTheme comes from an uncompiled sibling (cross-module-hook).
const SETTINGS = `
  import { Modal } from "./modal.jsx";
  import { useTheme } from "./theme.js";
  function SettingsDialog() {
    const [mode, setMode] = useTheme();
    return (
      <Modal>
        <section id="theme">Theme: {mode}</section>
        <button id="dark" onClick={() => setMode("dark")}>dark</button>
      </Modal>
    );
  }
`;

const resolveSiblings = (name: string, specifier: string) =>
  specifier === "./modal.jsx" ? ("native" as const) : null;

describe("bailout rendering a native sibling import", () => {
  it("stays a bailout and targets a hoisted bridge alias, not the raw import", () => {
    const { code, report, diagnostics } = compile(SETTINGS, {
      inject: true,
      resolveLocalComponent: resolveSiblings,
    });
    expect(report.find((u) => u.name === "SettingsDialog")?.mode).toBe("bailout");
    expect(diagnostics.some((d) => d.code === "cross-module-hook")).toBe(true);
    expect(code).toContain("const _$bridge_Modal = bridge(Modal)");
    expect(code).toContain("React.createElement(_$bridge_Modal");
    expect(code).not.toMatch(/React\.createElement\(Modal[,)]/);
  });

  it("bridges a compat sibling the same way", () => {
    const { code } = compile(SETTINGS, {
      inject: true,
      resolveLocalComponent: (name, specifier) => (specifier === "./modal.jsx" ? "compat" : null),
    });
    expect(code).toContain("React.createElement(_$bridge_Modal");
  });

  it("leaves a native caller's direct call to the sibling unbridged", () => {
    const { code, report } = compile(
      `
        import { Modal } from "./modal.jsx";
        function Page() { return <Modal><p>ok</p></Modal>; }
      `,
      { inject: true, resolveLocalComponent: resolveSiblings },
    );
    expect(report.find((u) => u.name === "Page")?.mode).toBe("native");
    expect(code).toContain("Modal({");
    expect(code).not.toContain("bridge(Modal)");
  });

  it("leaves a bailout sibling and an unclaimed import unbridged", () => {
    const { code } = compile(
      `
        import { Modal } from "./modal.jsx";
        import { Panel } from "./panel.jsx";
        function Wrapper(props) {
          if (props.legacy) { void 0; }
          return <Modal><Panel /></Modal>;
        }
      `,
      {
        inject: true,
        resolveLocalComponent: (name, specifier) => (specifier === "./modal.jsx" ? "bailout" : null),
      },
    );
    // Both are React components at this call site; raw references are correct.
    expect(code).toContain("React.createElement(Modal");
    expect(code).toContain("React.createElement(Panel");
    expect(code).not.toContain("bridge(");
  });

  it("mounts through a compiled root without handing React a DOM value", async () => {
    const modal = build(MODAL);
    const useTheme = () => React.useState("system");
    const settings = await buildWithModules(
      SETTINGS,
      { "./modal.jsx": { Modal: modal.exports.Modal }, "./theme.js": { useTheme } },
      { resolveLocalComponent: resolveSiblings },
    );
    expect(settings.report.find((u) => u.name === "SettingsDialog")?.mode).toBe("bailout");

    // The compiled root islands the bailed sibling, matching a real build.
    const app = await buildWithModules(
      `
        import { SettingsDialog } from "./settings.jsx";
        function App() { return <main><SettingsDialog /></main>; }
      `,
      { "./settings.jsx": { SettingsDialog: settings.exports.SettingsDialog } },
      { resolveLocalComponent: () => "bailout" as const },
    );

    const view = mount(app.exports.App);
    await tick();

    const dialogs = view.container.querySelectorAll("dialog");
    expect(dialogs.length).toBe(1);
    expect(dialogs[0].querySelector("dialog")).toBeNull();
    expect(view.find("#theme").textContent).toBe("Theme: system");

    // A React state update re-renders the bailout; the bridge identity is
    // stable, so the compiled dialog node must survive.
    const dialog = dialogs[0];
    view.find("#dark").dispatchEvent(new Event("click", { bubbles: true }));
    await tick();
    expect(view.find("#theme").textContent).toBe("Theme: dark");
    expect(view.container.querySelectorAll("dialog").length).toBe(1);
    expect(view.container.querySelector("dialog")).toBe(dialog);

    view.dispose();
  });
});
