export interface AttributionChunk {
  fileName: string;
  /** Exact emitted UTF-8 JavaScript bytes after minification. */
  codeBytes: number;
  /** Rollup renderedLength weight by module id, before final chunk minification. */
  modules: Record<string, number>;
}

export interface BundleAttribution {
  methodVersion: 1;
  method: "proportional-rendered-module-weight";
  reactRuntime: number;
  compiledRuntime: number;
  adapters: Record<string, number>;
  application: number;
  total: number;
  chunks: number;
}

export interface AttributionOptions {
  /** Checked-out react-fgr roots whose src/ and packages/next/ modules are first-party runtime code. */
  reactFgrRoots?: string[];
}

type Category = "react-runtime" | "compiled-runtime" | "application" | `adapter:${string}`;

const byCodeUnit = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

function modulePath(id: string): string {
  return id.replace(/^\0/, "").split("?")[0].replaceAll("\\", "/");
}

function categoryOf(id: string, workspaceRoots: string[]): Category {
  const path = modulePath(id);
  if (/\/node_modules\/(?:react|react-dom|scheduler)(?:\/|$)/.test(path)) return "react-runtime";
  const installedFgr = path.match(/\/node_modules\/react-fgr\/(.*)$/)?.[1];
  const installedNext = /\/node_modules\/@react-fgr\/next\//.test(path);
  const workspace = workspaceRoots.find((root) => path === root || path.startsWith(`${root}/`));
  const relative = installedFgr ?? (workspace ? path.slice(workspace.length + 1) : null);
  if (installedNext || relative?.startsWith("packages/next/")) return "adapter:next";
  if (relative && /^(?:src|dist)\/runtime\/react(?:-server)?\.[cm]?[jt]s$/.test(relative)) {
    return "adapter:react-interop";
  }
  if (relative && /^(?:src|dist)\/runtime\/hydrate\.[cm]?[jt]s$/.test(relative)) return "adapter:hydration";
  if (relative && /^(?:src|dist)\/(?:runtime|shared)\//.test(relative)) return "compiled-runtime";
  return "application";
}

function nonNegativeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} must be a non-negative integer`);
  return value;
}

function allocateChunk(chunk: AttributionChunk): Array<{ id: string; bytes: number }> {
  const bytes = nonNegativeInteger(chunk.codeBytes, `${chunk.fileName} codeBytes`);
  const modules = Object.entries(chunk.modules).sort(([left], [right]) => byCodeUnit(left, right));
  for (const [id, weight] of modules) {
    if (!Number.isFinite(weight) || weight < 0) {
      throw new Error(`${chunk.fileName} module ${id} weight must be a non-negative finite number`);
    }
  }
  const totalWeight = modules.reduce((sum, [, weight]) => sum + weight, 0);
  if (modules.length === 0 || totalWeight === 0) return [{ id: `<generated:${chunk.fileName}>`, bytes }];

  const allocated = modules.map(([id, weight]) => {
    const exact = (bytes * weight) / totalWeight;
    return { id, bytes: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });
  let remaining = bytes - allocated.reduce((sum, item) => sum + item.bytes, 0);
  const remainderOrder = [...allocated].sort(
    (left, right) => right.remainder - left.remainder || byCodeUnit(left.id, right.id),
  );
  for (let index = 0; index < remaining; index++) remainderOrder[index].bytes++;
  return allocated.map(({ id, bytes: moduleBytes }) => ({ id, bytes: moduleBytes }));
}

/**
 * Partitions exact emitted JS totals. Category shares are a deterministic
 * proportional attribution using Rollup's pre-minification rendered lengths;
 * minification removes exact per-module byte boundaries.
 */
export function attributeProductionJs(input: AttributionChunk[], options: AttributionOptions = {}): BundleAttribution {
  const chunks = [...input].sort((left, right) => byCodeUnit(left.fileName, right.fileName));
  const workspaceRoots = (options.reactFgrRoots ?? []).map(modulePath).sort(byCodeUnit);
  const seen = new Set<string>();
  let reactRuntime = 0;
  let compiledRuntime = 0;
  let application = 0;
  let total = 0;
  const adapters = new Map<string, number>();

  for (const chunk of chunks) {
    if (seen.has(chunk.fileName)) throw new Error(`duplicate emitted chunk ${chunk.fileName}`);
    seen.add(chunk.fileName);
    total += nonNegativeInteger(chunk.codeBytes, `${chunk.fileName} codeBytes`);
    for (const allocation of allocateChunk(chunk)) {
      const category = categoryOf(allocation.id, workspaceRoots);
      if (category === "react-runtime") reactRuntime += allocation.bytes;
      else if (category === "compiled-runtime") compiledRuntime += allocation.bytes;
      else if (category === "application") application += allocation.bytes;
      else {
        const name = category.slice("adapter:".length);
        adapters.set(name, (adapters.get(name) ?? 0) + allocation.bytes);
      }
    }
  }

  const adapterRecord = Object.fromEntries([...adapters].sort(([left], [right]) => byCodeUnit(left, right)));
  const partitioned = reactRuntime + compiledRuntime + application + [...adapters.values()].reduce((a, b) => a + b, 0);
  if (partitioned !== total) throw new Error(`bundle attribution lost ${total - partitioned} emitted bytes`);
  return {
    methodVersion: 1,
    method: "proportional-rendered-module-weight",
    reactRuntime,
    compiledRuntime,
    adapters: adapterRecord,
    application,
    total,
    chunks: chunks.length,
  };
}

/** Converts Vite's write:false Rollup output into the stable input above. */
export function chunksFromViteOutput(input: unknown): AttributionChunk[] {
  const results = Array.isArray(input) ? input : [input];
  const chunks: AttributionChunk[] = [];
  for (const result of results) {
    if (!result || typeof result !== "object" || !("output" in result)) {
      throw new Error("Vite build did not return Rollup output");
    }
    const output = (result as { output?: unknown }).output;
    if (!Array.isArray(output)) throw new Error("Vite build did not return Rollup output");
    for (const item of output) {
      if (!item || typeof item !== "object" || !("type" in item) || (item as { type?: unknown }).type !== "chunk") continue;
      const chunk = item as { fileName?: unknown; code?: unknown; modules?: unknown };
      if (typeof chunk.fileName !== "string" || typeof chunk.code !== "string" || !chunk.modules || typeof chunk.modules !== "object" || Array.isArray(chunk.modules)) {
        throw new Error("Vite chunk has an invalid output shape");
      }
      const modules: Record<string, number> = {};
      for (const [id, value] of Object.entries(chunk.modules as Record<string, unknown>)) {
        if (!value || typeof value !== "object" || !("renderedLength" in value)) {
          throw new Error(`Vite module ${id} has no renderedLength`);
        }
        const renderedLength = (value as { renderedLength?: unknown }).renderedLength;
        if (typeof renderedLength !== "number") throw new Error(`Vite module ${id} has an invalid renderedLength`);
        modules[id] = renderedLength;
      }
      chunks.push({ fileName: chunk.fileName, codeBytes: Buffer.byteLength(chunk.code), modules });
    }
  }
  return chunks;
}
