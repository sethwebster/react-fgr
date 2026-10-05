import { describe, expect, it, vi } from "vitest";
import {
  batch,
  commitEffects,
  commitRef,
  computed,
  externalComputed,
  createRoot,
  effect,
  layoutEffect,
  holdFlush,
  onCleanup,
  passiveEffect,
  prepareCommitEffects,
  scope,
  setCatcher,
  signal,
  stats,
  stageWrites,
  untrack,
} from "../src/runtime/signal.js";
import { useTransition } from "../src/runtime/semantics.js";

describe("reactive core", () => {
  it("invalidates external computations lazily with equality and batch cutoffs", () => {
    let value = 2;
    const reads = vi.fn(() => value % 2);
    const seen: number[] = [];
    const disconnect = vi.fn();
    createRoot((dispose) => {
      let notify!: () => void;
      const parity = externalComputed(reads, (invalidate) => { notify = invalidate; return disconnect; });
      expect(reads).not.toHaveBeenCalled();
      effect(() => { seen.push(parity()); });
      value = 4; notify();
      expect(reads).toHaveBeenCalledTimes(2);
      expect(seen).toEqual([0]);
      batch(() => { value = 5; notify(); value = 7; notify(); });
      expect(reads).toHaveBeenCalledTimes(3);
      expect(seen).toEqual([0, 1]);
      dispose();
      expect(disconnect).toHaveBeenCalledTimes(1);
      value = 8; notify();
      expect(reads).toHaveBeenCalledTimes(3);
    });
  });

  it("propagates source mutations through memo chains while preserving primitive and ordinary cutoffs", () => {
    createRoot(dispose => {
      let invalidate!: () => void;
      const value = { person: { name: 'Ada' } };
      const external = externalComputed(() => value, notify => { invalidate = notify; }, { equals: false });
      const person = computed(() => external().person, { propagateMutations: true });
      const alias = computed(() => person(), { propagateMutations: true });
      const name = computed(() => alias().name, { propagateMutations: true });
      const plain = computed(() => external().person);
      const objects: string[] = [], names: string[] = [], ordinary: string[] = [];
      effect(() => { objects.push(alias().name); });
      effect(() => { names.push(name()); });
      effect(() => { ordinary.push(plain().name); });
      batch(() => { value.person.name = 'Grace'; invalidate(); invalidate(); });
      expect(objects).toEqual(['Ada', 'Grace']); expect(names).toEqual(['Ada', 'Grace']);
      expect(ordinary).toEqual(['Ada']);
      invalidate();
      expect(objects).toEqual(['Ada', 'Grace', 'Grace']); expect(names).toEqual(['Ada', 'Grace']);
      dispose();
    });
  });

  it("retains immutable snapshot equality and does not carry mutation flags into later updates", () => {
    createRoot(dispose => {
      const stable = { name: 'Ada' };
      const immutable = signal({ person: stable, count: 0 });
      const selection = computed(() => immutable().person, { propagateMutations: true });
      const seen = vi.fn(() => selection()); effect(seen);
      immutable.set({ person: stable, count: 1 }); expect(seen).toHaveBeenCalledTimes(1);
      immutable.set({ person: { name: 'Grace' }, count: 2 }); expect(seen).toHaveBeenCalledTimes(2);

      const mutable = signal(stable, { equals: false });
      const unrelated = signal(0);
      const alias = computed(() => { unrelated(); return mutable(); }, { propagateMutations: true });
      const mutated = vi.fn(() => alias()); effect(mutated);
      stable.name = 'Grace'; mutable.set(stable); expect(mutated).toHaveBeenCalledTimes(2);
      unrelated.set(1); expect(mutated).toHaveBeenCalledTimes(2);
      dispose();
    });
  });

  it("propagates mutations pulled during evaluation after another dependency dirties the memo", () => {
    createRoot(dispose => {
      let invalidate!: () => void;
      const value = { name: 'Ada' };
      const external = externalComputed(() => value, notify => { invalidate = notify; }, { equals: false });
      const counter = signal(0);
      const selected = computed(() => { counter(); return external(); }, { propagateMutations: true });
      const seen: string[] = []; effect(() => { seen.push(selected().name); });
      batch(() => { counter.set(1); value.name = 'Grace'; invalidate(); });
      expect(seen).toEqual(['Ada', 'Grace']);
      dispose();
    });
  });

  it("honors explicit memo comparators even when mutation propagation is enabled", () => {
    createRoot(dispose => {
      const value = { count: 0 };
      const source = signal(value, { equals: false });
      const selected = computed(() => source(), { propagateMutations: true, equals: Object.is });
      const seen = vi.fn(() => selected()); effect(seen);
      value.count++; source.set(value); expect(seen).toHaveBeenCalledTimes(1);
      dispose();
    });
  });

  it("holds external publication atomically and does not stage external state writes", () => {
    let a = 0, b = 0;
    const seen: string[] = [];
    createRoot((dispose) => {
      let notifyLeft!: () => void, notifyRight!: () => void;
      const left = externalComputed(() => a, (notify) => { notifyLeft = notify; });
      const right = externalComputed(() => b, (notify) => { notifyRight = notify; });
      effect(() => { seen.push(`${left()}:${right()}`); });
      const release = holdFlush();
      a = 1; notifyLeft(); b = 2; notifyRight();
      expect(seen).toEqual(["0:0"]);
      release();
      expect(seen).toEqual(["0:0", "1:2"]);
      const pending = stageWrites(() => { a = 3; notifyLeft(); });
      expect(seen).toEqual(["0:0", "1:2", "3:2"]);
      pending.commit();
      expect(seen).toHaveLength(3);
      dispose();
    });
  });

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

  it("flushes more than 100,000 independent effects without mistaking volume for a cycle", () => {
    const source = signal(0);
    let runs = 0;
    let dispose = () => {};

    createRoot((disposeRoot) => {
      dispose = disposeRoot;
      for (let index = 0; index < 100_001; index++) {
        effect(() => {
          source();
          runs++;
        });
      }
    });

    try {
      expect(runs).toBe(100_001);
      expect(() => source.set(1)).not.toThrow();
      expect(runs).toBe(200_002);
    } finally {
      dispose();
    }
  });

  it("stops an effect that keeps re-enqueueing itself", () => {
    const source = signal(0);
    const dispose = effect(() => {
      const value = source();
      if (value > 0) source.set(value + 1);
    });

    try {
      expect(() => source.set(1)).toThrow("effect flush did not converge");
    } finally {
      dispose();
    }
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

  it("unlinks a directly disposed child root from its live parent", () => {
    const graphStats = stats as typeof stats & { ownedLinks?: number };
    const baseline = graphStats.ownedLinks ?? 0;
    const cleaned = vi.fn();
    let disposeParent = () => {};
    let disposeChild = () => {};

    createRoot((dispose) => {
      disposeParent = dispose;
      createRoot((disposeNested) => {
        disposeChild = disposeNested;
        effect(() => onCleanup(cleaned));
      });
    });

    expect(graphStats.ownedLinks).toBe(baseline + 2);
    disposeChild();
    expect(graphStats.ownedLinks).toBe(baseline);
    expect(cleaned).toHaveBeenCalledTimes(1);

    disposeParent();
    expect(graphStats.ownedLinks).toBe(baseline);
    expect(cleaned).toHaveBeenCalledTimes(1);
  });

  it("stores one dependency inline and releases promoted edge arrays", () => {
    const graphStats = stats as typeof stats & { edges?: number; edgeArrays?: number };
    const baselineEdges = graphStats.edges ?? 0;
    const baselineArrays = graphStats.edgeArrays ?? 0;
    const first = signal(1);
    const second = signal(2);
    let dispose = () => {};

    createRoot((disposeRoot) => {
      dispose = disposeRoot;
      effect(() => first());
      expect(graphStats.edges).toBe(baselineEdges + 1);
      expect(graphStats.edgeArrays).toBe(baselineArrays);

      effect(() => first() + second());
      expect(graphStats.edges).toBe(baselineEdges + 3);
      expect(graphStats.edgeArrays).toBe(baselineArrays + 2);
    });

    dispose();
    expect(graphStats.edges).toBe(baselineEdges);
    expect(graphStats.edgeArrays).toBe(baselineArrays);
  });

  it("releases obsolete dynamic dependencies and deduplicates repeated reads", () => {
    const chooseLeft = signal(true);
    const left = signal(1);
    const right = signal(10);
    const seen = vi.fn(() => (chooseLeft() ? left() + left() : right() + right()));
    const dispose = effect(seen);

    expect(seen).toHaveBeenCalledTimes(1);
    left.set(2);
    expect(seen).toHaveBeenCalledTimes(2);
    chooseLeft.set(false);
    expect(seen).toHaveBeenCalledTimes(3);
    left.set(3);
    expect(seen).toHaveBeenCalledTimes(3);
    right.set(11);
    expect(seen).toHaveBeenCalledTimes(4);
    dispose();
  });

  it("preserves sibling cleanup order and skips a sibling disposed during a flush", () => {
    const source = signal(0);
    const cleaned: string[] = [];
    const seen: string[] = [];
    let disposeRoot = () => {};
    let disposeSecond = () => {};

    createRoot((dispose) => {
      disposeRoot = dispose;
      effect(() => {
        const value = source();
        seen.push(`first:${value}`);
        onCleanup(() => cleaned.push("first"));
        if (value === 1) disposeSecond();
      });
      disposeSecond = effect(() => {
        seen.push(`second:${source()}`);
        onCleanup(() => cleaned.push("second"));
      });
    });

    source.set(1);
    expect(seen).toEqual(["first:0", "second:0", "first:1"]);
    expect(cleaned).toEqual(["first", "second"]);
    disposeRoot();
    expect(cleaned).toEqual(["first", "second", "first"]);
  });

  it("supports functional updates", () => {
    const count = signal(1);
    count.set((previous) => previous + 41);
    expect(count()).toBe(42);
  });
});

describe("flush failure safety", () => {
  it("keeps running dirty siblings when a structural effect throws, then rethrows", () => {
    const source = signal(0);
    const seen: number[] = [];
    createRoot(() => {
      effect(() => {
        if (source() > 0) throw new Error("boom");
      });
      effect(() => seen.push(source()));
    });

    expect(() => source.set(1)).toThrow("boom");
    expect(seen).toEqual([0, 1]);
    // The failed effect stays live and rethrows; the sibling keeps updating.
    expect(() => source.set(2)).toThrow("boom");
    expect(seen).toEqual([0, 1, 2]);
  });

  it("aggregates several uncaught effect failures from one flush", () => {
    const source = signal(0);
    createRoot(() => {
      effect(() => {
        if (source() > 0) throw new Error("first");
      });
      effect(() => {
        if (source() > 0) throw new Error("second");
      });
    });

    let caught: unknown;
    try {
      source.set(1);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AggregateError);
    expect((caught as AggregateError).errors.map((e) => (e as Error).message)).toEqual(["first", "second"]);
  });

  it("lets a boundary swallow one failure while unrelated work completes", () => {
    const source = signal(0);
    const seen: number[] = [];
    const caught: unknown[] = [];
    createRoot(() => {
      scope(() => {
        setCatcher((value) => {
          caught.push(value);
          return true;
        });
        effect(() => {
          if (source() > 0) throw new Error("boundary");
        });
      });
      effect(() => seen.push(source()));
    });

    source.set(1);
    source.set(2);
    expect(caught.map((e) => (e as Error).message)).toEqual(["boundary", "boundary"]);
    expect(seen).toEqual([0, 1, 2]);
  });

  it("does not orphan layout/passive setups when a cleanup throws", () => {
    const source = signal(0);
    const log: string[] = [];
    createRoot(() => {
      layoutEffect(() => {
        const value = source();
        log.push(`layout-a:${value}`);
        return () => {
          throw new Error("layout cleanup");
        };
      });
      layoutEffect(() => {
        log.push(`layout-b:${source()}`);
        return () => log.push("layout-b:cleanup");
      });
      passiveEffect(() => {
        log.push(`passive-a:${source()}`);
        return () => {
          throw new Error("passive cleanup");
        };
      });
      passiveEffect(() => {
        log.push(`passive-b:${source()}`);
        return () => log.push("passive-b:cleanup");
      });
    });
    commitEffects();
    log.length = 0;

    let caught: unknown;
    try {
      source.set(1);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AggregateError);
    expect((caught as AggregateError).errors.map((e) => (e as Error).message)).toEqual([
      "layout cleanup",
      "passive cleanup",
    ]);
    expect(log).toEqual([
      "layout-b:cleanup",
      "layout-a:1",
      "layout-b:1",
      "passive-b:cleanup",
      "passive-a:1",
      "passive-b:1",
    ]);
  });

  it("keeps prepared commit effects inert until their host commits", () => {
    const log: string[] = [];
    let dispose!: () => void;
    const prepared = prepareCommitEffects(() =>
      createRoot((rootDispose) => {
        dispose = rootDispose;
        layoutEffect(() => {
          log.push("layout");
          return () => log.push("layout-cleanup");
        });
        passiveEffect(() => {
          log.push("passive");
          return () => log.push("passive-cleanup");
        });
      }),
    );

    expect(log).toEqual([]);
    prepared.commit();
    expect(log).toEqual(["layout", "passive"]);
    prepared.commit();
    expect(log).toEqual(["layout", "passive"]);
    dispose();
    expect(log).toEqual(["layout", "passive", "layout-cleanup", "passive-cleanup"]);
  });

  it("discards an uncommitted prepared graph without undercounting live work", () => {
    const before = { ...stats };
    const input = signal(1);
    let dispose!: () => void;
    const prepared = prepareCommitEffects(() =>
      createRoot((rootDispose) => {
        dispose = rootDispose;
        effect(() => void input());
        layoutEffect(() => {});
      }),
    );

    expect(stats).toEqual(before);
    dispose();
    expect(stats).toEqual(before);
    prepared.commit();
    expect(stats).toEqual(before);
  });

  it("does not roll back committed computation work touched during preparation", () => {
    const input = signal(1);
    const doubled = computed(() => input() * 2);
    expect(doubled()).toBe(2);
    input.set(2);
    const before = stats.computations;

    const prepared = prepareCommitEffects(() => doubled());
    expect(prepared.result).toBe(4);
    expect(stats.computations).toBe(before + 1);
  });

  it("publishes prepared structural dependencies only when the graph commits", () => {
    const input = signal(0);
    const seen: number[] = [];
    const prepared = prepareCommitEffects(() =>
      createRoot(() => {
        effect(() => seen.push(input()));
      }),
    );
    expect(seen).toEqual([0]);
    input.set(1);
    expect(seen).toEqual([0]);
    prepared.commit();
    input.set(2);
    expect(seen).toEqual([0, 2]);
  });

  it("attaches remaining refs and runs later phases when a ref callback throws", () => {
    const log: string[] = [];
    createRoot(() => {
      commitRef(() => {
        throw new Error("ref");
      });
      commitRef(() => log.push("ref-b"));
      layoutEffect(() => log.push("layout"));
      passiveEffect(() => log.push("passive"));
    });
    expect(() => commitEffects()).toThrow("ref");
    expect(log).toEqual(["ref-b", "layout", "passive"]);
  });

  it("surfaces a passive deletion cleanup failure without dropping sibling cleanups", () => {
    const log: string[] = [];
    let dispose!: () => void;
    createRoot((d) => {
      dispose = d;
      passiveEffect(() => () => {
        throw new Error("deletion");
      });
      passiveEffect(() => () => log.push("cleanup-b"));
    });
    commitEffects();
    // Disposal is one batch; deferred passive cleanup drains as it ends.
    expect(() => dispose()).toThrow("deletion");
    expect(log).toEqual(["cleanup-b"]);
  });

  it("settles a Transition's pending state when its commit throws", async () => {
    const source = signal(0);
    const [isPending, startTransition] = createRoot(() => {
      effect(() => {
        if (source() > 0) throw new Error("commit");
      });
      return useTransition();
    });
    // useTransition currently rethrows a failed commit from a microtask;
    // capture it so the assertion below is about pending state, not reporting.
    const background: unknown[] = [];
    const capture = (error: unknown) => void background.push(error);
    process.on("uncaughtException", capture);
    try {
      startTransition(() => source.set(1));
      expect(isPending()).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      process.off("uncaughtException", capture);
    }
    expect(background.map((e) => (e as Error).message)).toEqual(["commit"]);
    expect(isPending()).toBe(false);
    expect(source()).toBe(1);
  });
});

describe("explicit effect dependencies", () => {
  it("tracks dependency readers while keeping an untracked effect body untracked", () => {
    const dependency = signal(0);
    const bodySource = signal(0);
    const seen: number[] = [];
    createRoot(() => {
      passiveEffect(
        () => {
          seen.push(bodySource());
        },
        false,
        [() => dependency()],
      );
    });
    commitEffects();
    expect(seen).toEqual([0]);

    bodySource.set(1);
    expect(seen).toEqual([0]);
    dependency.set(1);
    expect(seen).toEqual([0, 1]);
  });
});

describe("readInput at a component seam", () => {
  it("reads every representation a seam can hand it", async () => {
    const { readInput, source } = await import("../src/runtime/signal.js");
    const node = source(["a", "b"]);
    // A compact source, an accessor over one, an accessor over a value, and a
    // plain value must all read to the same thing. The accessor-over-a-source
    // case is the letters crash: forwarding a whole props object into a hook
    // emits `() => readInput(options)?.x`, a function returning a node.
    expect(readInput(node)).toEqual(["a", "b"]);
    expect(readInput(() => node)).toEqual(["a", "b"]);
    expect(readInput(() => ["a", "b"])).toEqual(["a", "b"]);
    expect(readInput(["a", "b"] as never)).toEqual(["a", "b"]);
  });

  it("never calls a user function twice", async () => {
    const { readInput } = await import("../src/runtime/signal.js");
    // A function-valued prop (a render prop, a callback) unwraps one layer at
    // most; the inner function is the value, returned uncalled.
    const inner = () => {
      throw new Error("must not be invoked");
    };
    expect(readInput(() => inner)).toBe(inner);
  });

  it("identifies compact sources for the seam guards", async () => {
    const { isCompactSource, source, signal } = await import("../src/runtime/signal.js");
    expect(isCompactSource(source(1))).toBe(true);
    expect(isCompactSource(signal(1))).toBe(false); // the public accessor is a function
    expect(isCompactSource({ value: 1 })).toBe(false);
  });
});
