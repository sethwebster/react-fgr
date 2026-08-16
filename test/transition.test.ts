import { describe, expect, it } from "vitest";
import {
  batch,
  computed,
  createRoot,
  effect,
  holdFlush,
  isTransitionCommit,
  signal,
  stageWrites,
  trackTransitionThenable,
} from "../src/runtime/signal.js";
import { useDeferredValue, useTransition } from "../src/runtime/semantics.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Transition provenance at the signal layer", () => {
  it("stages synchronous writes, composes functional setters, and commits once", () => {
    const count = signal(0);
    const seen: number[] = [];
    createRoot(() => effect(() => seen.push(count())));
    const staged = stageWrites(() => {
      count.set(1);
      count.set((previous) => previous + 1);
      count.set((previous) => previous * 10);
      return count();
    });
    // Reads inside the Action keep the pre-Action snapshot.
    expect(staged.result).toBe(0);
    expect(seen).toEqual([0]);
    staged.commit();
    expect(seen).toEqual([0, 20]);
  });

  it("nested stageWrites share the outer Action's staging", () => {
    const value = signal("a");
    const outer = stageWrites(() => {
      value.set("b");
      const inner = stageWrites(() => {
        value.set("c");
      });
      inner.commit();
      return value();
    });
    expect(outer.result).toBe("a");
    expect(value()).toBe("a");
    outer.commit();
    expect(value()).toBe("c");
  });

  it("marks sinks reached through equality cutoffs as Transition work", () => {
    const source = signal(1);
    const parity = computed(() => source() % 2);
    const label = computed(() => (parity() ? "odd" : "even"));
    const provenance: boolean[] = [];
    createRoot(() => effect(() => { label(); provenance.push(isTransitionCommit()); }));
    expect(provenance).toEqual([false]);
    stageWrites(() => source.set(3)).commit();
    // parity unchanged: the cutoff stops the value but the sink is not re-run.
    expect(provenance).toEqual([false]);
    stageWrites(() => source.set(4)).commit();
    expect(provenance).toEqual([false, true]);
  });

  it("lets urgent work win when urgent and Transition writes converge on one sink in a held flush", () => {
    const a = signal(0);
    const b = signal(0);
    const provenance: boolean[] = [];
    createRoot(() => effect(() => { a(); b(); provenance.push(isTransitionCommit()); }));
    provenance.length = 0;

    let release = holdFlush();
    a.set(1);
    stageWrites(() => b.set(1)).commit();
    release();
    expect(provenance).toEqual([false]);

    release = holdFlush();
    stageWrites(() => b.set(2)).commit();
    a.set(2);
    release();
    expect(provenance).toEqual([false, false]);

    stageWrites(() => b.set(3)).commit();
    expect(provenance).toEqual([false, false, true]);
  });

  it("keeps two Transitions pending until both settle when they share a sink", async () => {
    const value = signal(0);
    const gates: Array<() => void> = [];
    const [pendingA, startA] = createRoot(() => useTransition());
    const [pendingB, startB] = createRoot(() => useTransition());
    createRoot(() => effect(() => void value()));
    startA(() => new Promise<void>((done) => gates.push(done)).then(() => value.set(1)));
    startB(() => new Promise<void>((done) => gates.push(done)).then(() => value.set(2)));
    await tick();
    expect([pendingA(), pendingB()]).toEqual([true, true]);
    gates[0]();
    await tick();
    expect([pendingA(), pendingB()]).toEqual([false, true]);
    gates[1]();
    await tick();
    expect([pendingA(), pendingB()]).toEqual([false, false]);
    expect(value()).toBe(2);
  });

  it("releases a Transition whose suspended sink is disposed before the thenable settles", async () => {
    const request = signal<PromiseLike<string> | null>(null);
    let resolve!: (value: string) => void;
    const promise = new Promise<string>((done) => (resolve = done));
    const [isPending, startTransition] = createRoot(() => useTransition());
    let dispose!: () => void;
    createRoot((d) => {
      dispose = d;
      effect(() => {
        const current = request();
        if (current) trackTransitionThenable(current);
      });
    });
    startTransition(() => request.set(promise));
    await tick();
    expect(isPending()).toBe(true);
    dispose();
    expect(isPending()).toBe(true);
    resolve("done");
    await tick();
    expect(isPending()).toBe(false);
  });

  it("coalesces repeated deferred inputs so only the latest value publishes", async () => {
    const input = signal(0);
    const seen: number[] = [];
    createRoot(() => {
      const deferred = useDeferredValue(input);
      effect(() => seen.push(deferred()));
    });
    batch(() => {
      input.set(1);
      input.set(2);
    });
    input.set(3);
    expect(seen).toEqual([0]);
    await tick();
    expect(seen).toEqual([0, 3]);
  });
});
