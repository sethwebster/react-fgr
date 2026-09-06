import { expect, it } from "vitest";
import { localHelperRoster } from "../fixtures/local-helper-roster.js";
import { differential } from "./engines.js";

it("matches React for keyed helper identity, live content and cleanup, including a StrictMode bridge", async () => {
  const result = await differential(localHelperRoster, async (engine, trace) => {
    trace.take(); // StrictMode may replay initial setup; updates must not remount.
    const a = engine.find('[data-bot="a"] .primary img');
    const b = engine.find('[data-bot="b"] .primary img');
    const aside = engine.find('[data-bot="a"] aside img');
    for (const selector of ["#refresh", "#update", '[data-bot="a"] .primary', "#handle"]) {
      await engine.click(selector);
    }
    const updatedTrace = trace.take();
    await engine.click("#reverse");
    trace.take(); // React dev StrictMode can replay effects when moving a row.
    const retained = engine.find('[data-bot="a"] .primary img') === a &&
      engine.find('[data-bot="b"] .primary img') === b &&
      engine.find('[data-bot="a"] aside img') === aside;
    const content = engine.find('[data-bot="a"] .label').textContent;
    const active = a.getAttribute("data-active");
    const handles = !!engine.query(".handle");
    await engine.click("#avatar");
    const changed = { src: a.getAttribute("src"), retained: engine.find('[data-bot="a"] .primary img') === a };
    await engine.click("#remove");
    const removed = !engine.query('[data-bot="a"]');
    const cleanup = trace.take();
    return { retained, content, active, handles, updatedTrace, changed, removed, cleanup };
  }, { strict: true, bridged: ["App"] });
  expect(result.fgr).toEqual(result.react);
  expect(result.bridge).toEqual(result.react);
  expect(result.react).toEqual({
    retained: true, content: "Updated:busy", active: "true", handles: false,
    updatedTrace: [], changed: { src: "/new.png", retained: true }, removed: true,
    cleanup: ["cleanup:a", "cleanup:a"],
  });
});
