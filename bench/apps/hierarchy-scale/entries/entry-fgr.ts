import {
  batch,
  computed,
  createRoot,
  effect,
  projectSource,
  readMutableSource,
  readSource,
  runEvent,
  source,
  stats,
  writeSource,
  writeSourcePath,
  writeSourcePaths,
} from "react-fgr/runtime";

type Shape = "flat" | "balanced";
type Mode = "current" | "projection" | "inferred" | "mutable" | "distributed";
type Operation = "sparse-one" | "sparse-ten" | "full-replace";
type RecordValue = Record<string, any>;

const BRANCHING = 8;
const status = document.getElementById("status")!;

function pathsFor(shape: Shape, leaves: number): string[][] {
  if (shape === "flat") {
    return Array.from({ length: leaves }, (_, index) => [`leaf${index}`, "value"]);
  }
  const depth = Math.max(1, Math.ceil(Math.log(leaves) / Math.log(BRANCHING)));
  return Array.from({ length: leaves }, (_, index) => {
    const path = Array<string>(depth);
    let value = index;
    for (let level = depth - 1; level >= 0; level--) {
      path[level] = `branch${value % BRANCHING}`;
      value = Math.floor(value / BRANCHING);
    }
    return [...path, "value"];
  });
}

function treeFor(paths: string[][]): RecordValue {
  const root: RecordValue = {};
  paths.forEach((path, index) => {
    let current = root;
    for (let part = 0; part < path.length - 1; part++) current = current[path[part]] ||= {};
    current[path.at(-1)!] = index;
  });
  return root;
}

function readPath(root: RecordValue, path: readonly string[]): number {
  let current: any = root;
  for (const key of path) current = current[key];
  return current as number;
}

/** Ordinary immutable update, using the fast simple-object copies developers write today. */
function cloneAtPath(root: RecordValue, path: readonly string[], next: number): RecordValue {
  const parents: RecordValue[] = [root];
  for (let index = 0; index < path.length - 1; index++) parents.push(parents[index][path[index]]);
  let child: RecordValue = { ...parents.at(-1), [path.at(-1)!]: next };
  for (let index = path.length - 2; index >= 0; index--) {
    child = { ...parents[index], [path[index]]: child };
  }
  return child;
}

function incrementTree(value: RecordValue): RecordValue {
  if (typeof value.value === "number" && Object.keys(value).length === 1) return { value: value.value + 1 };
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, incrementTree(child)]));
}

function treeProperties(value: RecordValue): number {
  return Object.values(value).reduce(
    (count: number, child) => count + 1 + (child && typeof child === "object" ? treeProperties(child) : 0),
    0,
  );
}

function copiedProperties(root: RecordValue, path: readonly string[]): number {
  let current = root;
  let count = 0;
  for (let index = 0; index < path.length; index++) {
    count += Object.keys(current).length;
    if (index < path.length - 1) current = current[path[index]];
  }
  return count;
}

function targetIndices(leaves: number, iteration: number, count: number): number[] {
  const first = (Math.imul(iteration + 1, 97) >>> 0) % leaves;
  return Array.from({ length: count }, (_, offset) => (first + offset * 53) % leaves);
}

interface Counters {
  selectorRuns: number;
  sinkRuns: number;
}

interface Case {
  counters: Counters;
  copyProperties: number;
  dispose(): void;
  operation(operation: Operation, iteration: number): void;
  checksum(): number;
  paint(iteration: number): Promise<number>;
}

function createCase(mode: Mode, shape: Shape, leaves: number): Case {
  const paths = pathsFor(shape, leaves);
  const counters: Counters = { selectorRuns: 0, sinkRuns: 0 };
  let paintIndex = -1;
  let dispose = () => {};
  let copyProperties = 0;

  if (mode === "distributed") {
    const nodes = paths.map((_, index) => source(index));
    createRoot((disposeRoot) => {
      dispose = disposeRoot;
      nodes.forEach((node, index) => {
        effect(() => {
          const value = readSource(node);
          counters.sinkRuns++;
          if (index === paintIndex) status.textContent = String(value);
        });
      });
    });
    counters.sinkRuns = 0;

    const update = (indices: number[]) =>
      runEvent(() => {
        for (const index of indices) writeSource(nodes[index], readSource(nodes[index]) + 1);
      });
    const operation = (name: Operation, iteration: number) => {
      if (name === "full-replace") batch(() => nodes.forEach((node) => writeSource(node, readSource(node) + 1)));
      else update(targetIndices(leaves, iteration, name === "sparse-one" ? 1 : 10));
    };
    return {
      counters,
      copyProperties,
      dispose,
      operation,
      checksum: () => nodes.reduce((sum, node) => sum + readSource(node), 0),
      paint: async (iteration) => {
        paintIndex = targetIndices(leaves, iteration, 1)[0];
        const start = performance.now();
        operation("sparse-one", iteration);
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        return performance.now() - start;
      },
    };
  }

  const node = source(treeFor(paths));
  createRoot((disposeRoot) => {
    dispose = disposeRoot;
    paths.forEach((path, index) => {
      if (mode === "current") {
        effect(() => {
          const value = readPath(readSource(node), path);
          counters.selectorRuns++;
          counters.sinkRuns++;
          if (index === paintIndex) status.textContent = String(value);
        });
        return;
      }
      const selected =
        mode === "projection"
          ? computed(() => {
              counters.selectorRuns++;
              return readPath(readSource(node), path);
            })
          : projectSource(node, path, (root) => {
              counters.selectorRuns++;
              return readPath(root, path);
            });
      effect(() => {
        const value = selected();
        counters.sinkRuns++;
        if (index === paintIndex) status.textContent = String(value);
      });
    });
  });
  counters.selectorRuns = 0;
  counters.sinkRuns = 0;

  const updatePaths = (indices: number[]) => {
    if (mode === "mutable") {
      runEvent(() => {
        for (const index of indices) {
          const current = readMutableSource(node);
          writeSourcePath(node, paths[index], readPath(current, paths[index]) + 1);
        }
      });
      return;
    }
    let next = node.value;
    for (const index of indices) next = cloneAtPath(next, paths[index], readPath(next, paths[index]) + 1);
    if (mode === "inferred") writeSourcePaths(node, next, indices.map((index) => paths[index]));
    else writeSource(node, next);
  };
  const operation = (name: Operation, iteration: number) => {
    copyProperties = 0;
    if (name === "full-replace") {
      if (mode === "mutable") copyProperties = treeProperties(node.value);
      writeSource(node, incrementTree(node.value));
    }
    else {
      const indices = targetIndices(leaves, iteration, name === "sparse-one" ? 1 : 10);
      if (mode === "mutable") {
        copyProperties = indices.reduce((sum, index) => sum + copiedProperties(node.value, paths[index]), 0);
      }
      updatePaths(indices);
    }
  };

  return {
    counters,
    get copyProperties() {
      return copyProperties;
    },
    dispose,
    operation,
    checksum: () => paths.reduce((sum, path) => sum + readPath(node.value, path), 0),
    paint: async (iteration) => {
      paintIndex = targetIndices(leaves, iteration, 1)[0];
      const start = performance.now();
      operation("sparse-one", iteration);
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      return performance.now() - start;
    },
  };
}

const heap = (): number | null =>
  (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null;
const collect = () => (globalThis as typeof globalThis & { gc?: () => void }).gc?.();

async function sample(
  mode: Mode,
  shape: Shape,
  leaves: number,
  iterations: number,
  minDurationMs: number,
  includePaint: boolean,
) {
  collect();
  const heapBefore = heap();
  const liveBefore = stats.liveComputations;
  const setupStart = performance.now();
  const testCase = createCase(mode, shape, leaves);
  const setupMs = performance.now() - setupStart;
  const heapAfter = heap();
  const liveComputations = stats.liveComputations - liveBefore;
  const operations = {} as Record<Operation, Record<string, number>>;

  for (const operation of ["sparse-one", "sparse-ten", "full-replace"] as const) {
    testCase.counters.selectorRuns = 0;
    testCase.counters.sinkRuns = 0;
    const before = { computations: stats.computations, effects: stats.effects, writes: stats.writes };
    const start = performance.now();
    let completed = 0;
    let elapsed = 0;
    do {
      for (let iteration = 0; iteration < iterations; iteration++) {
        testCase.operation(operation, completed + iteration);
      }
      completed += iterations;
      elapsed = performance.now() - start;
    } while (elapsed < minDurationMs && completed < 5_000);
    operations[operation] = {
      ms: elapsed / completed,
      iterations: completed,
      selectorRuns: testCase.counters.selectorRuns / completed,
      sinkRuns: testCase.counters.sinkRuns / completed,
      computations: (stats.computations - before.computations) / completed,
      effects: (stats.effects - before.effects) / completed,
      writes: (stats.writes - before.writes) / completed,
      copyProperties: testCase.copyProperties,
    };
  }

  const paintMs = includePaint ? await testCase.paint(iterations + 1) : null;
  const checksum = testCase.checksum();
  testCase.dispose();
  collect();
  return {
    setupMs,
    heapBytes: heapBefore === null || heapAfter === null ? null : heapAfter - heapBefore,
    liveComputations,
    operations,
    paintMs,
    checksum,
  };
}

async function correctness(mode: Mode, shape: Shape, leaves: number) {
  const testCase = createCase(mode, shape, leaves);
  const observed: Record<string, Counters> = {};
  for (const operation of ["sparse-one", "sparse-ten", "full-replace"] as const) {
    testCase.counters.selectorRuns = 0;
    testCase.counters.sinkRuns = 0;
    testCase.operation(operation, 0);
    observed[operation] = { ...testCase.counters };
  }
  const checksum = testCase.checksum();
  testCase.dispose();
  return { observed, checksum };
}

(globalThis as typeof globalThis & { __hierarchyScale?: unknown }).__hierarchyScale = {
  sample,
  correctness,
};
status.textContent = "ready";
