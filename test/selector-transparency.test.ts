import { afterEach, describe, expect, it, vi } from "vitest";
import { warnOpaqueSelectors } from "../src/runtime/selector-transparency.js";
import { build, mount, tick } from "./harness.js";

/**
 * #93: `<fgr-island>`/`<fgr-slot>` hosts pass layout through
 * (`display: contents`) but stay in the element tree, so a child combinator
 * crossing the boundary silently stops matching. Development warns with the
 * exact rule and the host-including selector that would match; a rule the
 * host does not defeat stays quiet.
 */

// A control-flow bailout keeps `Header` a React island under a native <main>.
const source = `
  function Header({ label }) {
    if (label) { void 0; }
    return <header id="hd">{label}</header>;
  }
  function App() {
    return (
      <main>
        <Header label="thread" />
      </main>
    );
  }
`;

function addStyle(css: string): HTMLStyleElement {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);
  return style;
}

async function settle() {
  // The check runs a task after mount; the island itself commits on React's
  // schedule first.
  await tick(4);
}

describe("island selector-transparency warning (#93)", () => {
  afterEach(() => {
    document.head.querySelectorAll("style").forEach((style) => style.remove());
    vi.restoreAllMocks();
  });

  it("names a child-combinator rule the island host defeats, with the selector that matches", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const style = addStyle("main > header { color: red }");
    const { exports } = build(source);
    const view = mount(exports.App);
    await settle();

    const messages = warn.mock.calls.map((call) => String(call[0]));
    const hit = messages.find((message) => message.includes("main > header"));
    expect(hit).toBeDefined();
    expect(hit).toContain("Header");
    expect(hit).toContain("main > :is(fgr-island, fgr-slot, fgr-children) > header");

    style.remove();
    view.dispose();
  });

  it("sees through a two-host chain (fgr-island > fgr-children)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const style = addStyle("nav > button { color: red }");
    // An island's compiled children nest two hosts deep.
    document.body.innerHTML =
      "<nav><fgr-island style='display:contents'><fgr-children style='display:contents'>" +
      "<button>go</button></fgr-children></fgr-island></nav>";
    const island = document.querySelector("fgr-island") as HTMLElement;
    warnOpaqueSelectors(island, "the `Chain` island");
    await settle();

    const hit = warn.mock.calls.map((call) => String(call[0])).find((m) => m.includes("nav > button"));
    expect(hit).toContain("Chain");
    expect(hit).toContain(
      "nav > :is(fgr-island, fgr-slot, fgr-children) > :is(fgr-island, fgr-slot, fgr-children) > button",
    );

    style.remove();
    document.body.innerHTML = "";
  });

  it("stays quiet for descendant rules and rules broken away from a host", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The descendant rule matches through the host; the `article > header`
    // rule fails, but not because of a host — there is no <article> at all.
    const style = addStyle("main header { color: red } article > header { color: blue }");
    const { exports } = build(source);
    const view = mount(exports.App);
    await settle();

    expect(warn.mock.calls.map((call) => String(call[0])).filter((m) => m.startsWith("react-fgr:"))).toEqual([]);

    style.remove();
    view.dispose();
  });
});
