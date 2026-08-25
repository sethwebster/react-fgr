import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { build, flushEventCheckpoint, mount, tick } from "./harness.js";
import { h } from "../src/runtime/index.js";

const source = readFileSync(join(process.cwd(), "examples/app.tsx"), "utf8");

describe("DOM materialization lifecycle", () => {
  it("clears queued nested slots when materialization throws", () => {
    const broken = {};
    Object.defineProperty(broken, "nodeType", {
      get() {
        throw new Error("broken child");
      },
    });

    expect(() => h("div", null, [[() => "queued", broken] as any])).toThrow("broken child");
    expect(() => h("div", null, ["next render"])).not.toThrow();
  });
});

function setup() {
  const counts: Record<string, number> = {};
  (globalThis as any).renderCount = (name: string) => {
    counts[name] = (counts[name] ?? 0) + 1;
  };
  const { exports, report, diagnostics } = build(source);
  return { counts, exports, report, diagnostics };
}

describe("the example app", () => {
  it("lowers everything it can and isolates what it cannot", () => {
    const { report, diagnostics } = setup();
    expect(report.map((unit) => `${unit.name}:${unit.mode}`)).toEqual([
      "useFilteredTodos:native",
      "Row:native",
      "ThemeBadge:native",
      "Stats:native",
      "App:native",
    ]);
    // The class component is the only React-side unit, and that is by nature, not failure.
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(diagnostics.filter((d) => d.severity === "warning")).toEqual([]);
    expect(diagnostics.map((d) => d.code)).toContain("class-island");
  });

  it("mounts the React island and feeds it from the graph", async () => {
    const { counts, exports } = setup();
    const view = mount(exports.App);
    await tick();
    expect(view.find(".legacy").textContent).toContain("3 left");

    const before = counts["legacy (React)"];
    // A checkbox's `onChange` is React's, and React dispatches it on `click`,
    // not on the DOM `change` event. `.click()` performs the activation
    // behaviour, so the box toggles and the event carries the new value.
    view.find('li:nth-child(2) input[type="checkbox"]').click();
    flushEventCheckpoint();
    await tick();
    expect(view.find(".legacy").textContent).toContain("2 left");
    // The island re-renders on a prop change, as a React component does.
    expect(counts["legacy (React)"]).toBe(before + 1);
    // Its fine-grained neighbours did not.
    expect(counts.stats).toBe(1);
    expect(counts.app).toBe(1);
    view.dispose();
  });

  it("renders the initial list", () => {
    const { exports } = setup();
    const view = mount(exports.App);
    expect(view.container.querySelectorAll("li")).toHaveLength(4);
    expect(view.find(".stats").textContent).toBe("3 items left of 4");
    view.dispose();
  });

  it("toggles one row without re-running any component function", () => {
    const { counts, exports } = setup();
    const view = mount(exports.App);
    const before = { ...counts };
    const rows = [...view.container.querySelectorAll("li")];

    // A checkbox's `onChange` is React's, and React dispatches it on `click`,
    // not on the DOM `change` event. `.click()` performs the activation
    // behaviour, so the box toggles and the event carries the new value.
    view.find('li:nth-child(2) input[type="checkbox"]').click();
    flushEventCheckpoint();

    expect(view.find(".stats").textContent).toBe("2 items left of 4");
    expect([...view.container.querySelectorAll("li")][1]).toBe(rows[1]);
    // No component re-ran: the change reached the class binding and the stats text directly.
    expect(counts).toEqual(before);
    view.dispose();
  });

  it("filters the list and switches to the empty branch", () => {
    const { exports } = setup();
    const view = mount(exports.App);

    const filter = view.find(".filter") as HTMLInputElement;
    filter.value = "key";
    filter.dispatchEvent(new Event("input", { bubbles: true }));
    flushEventCheckpoint();
    expect(view.container.querySelectorAll("li")).toHaveLength(1);

    filter.value = "zzz";
    filter.dispatchEvent(new Event("input", { bubbles: true }));
    flushEventCheckpoint();
    expect(view.container.querySelectorAll("li")).toHaveLength(0);
    expect(view.find(".empty").textContent).toBe('nothing matches "zzz"');

    filter.value = "";
    filter.dispatchEvent(new Event("input", { bubbles: true }));
    flushEventCheckpoint();
    expect(view.container.querySelectorAll("li")).toHaveLength(4);
    view.dispose();
  });

  it("only renders the row that was added", () => {
    const { counts, exports } = setup();
    const view = mount(exports.App);
    const rowsBefore = counts.row;

    const draft = view.find(".draft") as HTMLInputElement;
    draft.value = "new thing";
    draft.dispatchEvent(new Event("input", { bubbles: true }));
    flushEventCheckpoint();
    view.click("button");

    expect(view.container.querySelectorAll("li")).toHaveLength(5);
    expect(counts.row).toBe(rowsBefore + 1);
    expect(draft.value).toBe("");
    view.dispose();
  });

  it("runs the title effect only when its own input changes", () => {
    const { exports } = setup();
    const view = mount(exports.App);
    expect(document.title).toBe("3 left");

    const filter = view.find(".filter") as HTMLInputElement;
    filter.value = "key";
    filter.dispatchEvent(new Event("input", { bubbles: true }));
    flushEventCheckpoint();
    // Filtering does not change how many are left.
    expect(document.title).toBe("3 left");

    view.find('li input[type="checkbox"]').click();
    flushEventCheckpoint();
    expect(document.title).toBe("2 left");
    view.dispose();
  });
});
