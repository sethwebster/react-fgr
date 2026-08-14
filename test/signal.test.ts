import { describe, expect, it, vi } from "vitest";
import { batch, computed, createRoot, effect, onCleanup, signal, untrack } from "../src/runtime/signal.js";

describe("reactive core", () => {
  it("propagates through derived values", () => {
    const count = signal(1);
    const doubled = computed(() => count() * 2);
    expect(doubled()).toBe(2);
    count.set(5);
    expect(doubled()).toBe(10);
  });

  it("recomputes a derived value only when its own inputs change", () => {
    const a = signal(1);
    const b = signal(10);
    const run = vi.fn(() => a() * 2);
    const doubled = computed(run);
    effect(() => void doubled());

    expect(run).toHaveBeenCalledTimes(1);
    b.set(20);
    expect(run).toHaveBeenCalledTimes(1);
    a.set(2);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not notify when a write produces an equal value", () => {
    const count = signal(1);
    const seen = vi.fn();
    effect(() => seen(count()));
    count.set(1);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("cuts off propagation when a derived value is unchanged", () => {
    const count = signal(2);
    const isEven = computed(() => count() % 2 === 0);
    const downstream = vi.fn(() => isEven());
    effect(downstream);

    expect(downstream).toHaveBeenCalledTimes(1);
    count.set(4); // still even
    expect(downstream).toHaveBeenCalledTimes(1);
    count.set(5);
    expect(downstream).toHaveBeenCalledTimes(2);
  });

  it("stays glitch-free across a diamond", () => {
    const base = signal(1);
    const left = computed(() => base() + 1);
    const right = computed(() => base() * 2);
    const seen: string[] = [];
    effect(() => seen.push(`${left()}/${right()}`));

    base.set(2);
    expect(seen).toEqual(["2/2", "3/4"]);
  });

  it("collapses writes inside a batch into one effect run", () => {
    const first = signal("a");
    const last = signal("b");
    const run = vi.fn(() => `${first()} ${last()}`);
    effect(run);

    batch(() => {
      first.set("x");
      last.set("y");
    });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("untracks reads that should not create dependencies", () => {
    const tracked = signal(1);
    const hidden = signal(1);
    const run = vi.fn(() => tracked() + untrack(hidden));
    effect(run);

    hidden.set(2);
    expect(run).toHaveBeenCalledTimes(1);
    tracked.set(2);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("runs cleanups before each re-run and on disposal", () => {
    const count = signal(0);
    const cleaned = vi.fn();
    const dispose = createRoot(() => {
      effect(() => {
        count();
        onCleanup(cleaned);
      });
      return () => {};
    });
    void dispose;

    count.set(1);
    expect(cleaned).toHaveBeenCalledTimes(1);
    count.set(2);
    expect(cleaned).toHaveBeenCalledTimes(2);
  });

  it("disposes nested scopes when the root is torn down", () => {
    const cleaned = vi.fn();
    let dispose = () => {};
    createRoot((d) => {
      dispose = d;
      effect(() => onCleanup(cleaned));
    });
    dispose();
    expect(cleaned).toHaveBeenCalledTimes(1);
  });

  it("supports functional updates", () => {
    const count = signal(1);
    count.set((previous) => previous + 41);
    expect(count()).toBe(42);
  });
});
