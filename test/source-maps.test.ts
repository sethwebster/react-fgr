import { describe, expect, it } from "vitest";
import { compile } from "../src/compiler/index.js";
import reactFgr from "../src/vite.js";

/**
 * A compiled component's stack frame has to name the line the developer wrote.
 *
 * Lowering rebuilds the module, so without positions the emitted code maps back
 * to nothing but the component's declaration — every frame in a component
 * pointed at the same line, whatever went wrong. The deep clone in `rewrite`
 * dropped positions deliberately, on the reasoning that there was no map to
 * feed; asking for one now turns them back on.
 *
 * The assertions decode the map here rather than reading a browser's stack: a
 * runtime stack string carries *generated* positions, and it is the consumer
 * (DevTools, an error reporter) that applies the map. Decoding is what actually
 * shows the mapping is right.
 */

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeVlq(segment: string): number[] {
  const values: number[] = [];
  let shift = 0;
  let value = 0;
  for (const character of segment) {
    const digit = BASE64.indexOf(character);
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
      continue;
    }
    const negative = value & 1;
    value >>= 1;
    values.push(negative ? -value : value);
    shift = 0;
    value = 0;
  }
  return values;
}

/** Every mapping, as generated position -> original position. */
function mappingsOf(map: { mappings: string }): Array<{ gen: number; genCol: number; src: number; srcCol: number }> {
  const out: Array<{ gen: number; genCol: number; src: number; srcCol: number }> = [];
  let source = 0;
  let line = 0;
  let column = 0;
  map.mappings.split(";").forEach((row, index) => {
    let generatedColumn = 0;
    for (const segment of row.split(",").filter(Boolean)) {
      const fields = decodeVlq(segment);
      generatedColumn += fields[0];
      if (fields.length < 4) continue;
      source += fields[1];
      line += fields[2];
      column += fields[3];
      out.push({ gen: index + 1, genCol: generatedColumn, src: line + 1, srcCol: column });
    }
  });
  return out;
}

/** Where a generated line's first mapping points. */
function originOf(map: { mappings: string }, generatedLine: number) {
  return mappingsOf(map).find((entry) => entry.gen === generatedLine) ?? null;
}

const SOURCE = `import { useState } from "react";

export function Counter() {
  const [count, setCount] = useState(0);
  const bump = () => {
    throw new Error("boom");
  };
  return <button onClick={bump}>{count}</button>;
}
`;

describe("source maps", () => {
  it("maps a statement back to the line it was written on", () => {
    const { code, map } = compile(SOURCE, { filename: "/app/src/Counter.tsx", sourceMaps: true });
    expect(map).not.toBeNull();
    expect(map!.sources).toEqual(["/app/src/Counter.tsx"]);
    // Babel opens a source slot it never attributes anything to; left in, a
    // bundler reads that slot as a real file.
    expect(map!.sources.every((entry) => typeof entry === "string")).toBe(true);
    expect(map!.sourcesContent?.[0]).toContain("throw new Error");

    const generatedLine = code.split("\n").findIndex((line) => line.includes('throw new Error("boom")')) + 1;
    expect(generatedLine).toBeGreaterThan(0);
    // Line 6 of the source is the throw.
    expect(originOf(map!, generatedLine)?.src).toBe(6);
  });

  it("maps more than the declaration line", () => {
    // The regression this exists for: with positions dropped in the lowering
    // clone, every mapping in the module collapsed onto the component's own
    // line and a map was worse than useless.
    const { map } = compile(SOURCE, { filename: "/app/src/Counter.tsx", sourceMaps: true });
    const lines = new Set(mappingsOf(map!).map((entry) => entry.src));
    expect(lines.size).toBeGreaterThan(1);
    expect(lines.has(6)).toBe(true);
  });

  it("emits nothing when a map was not asked for", () => {
    expect(compile(SOURCE, { filename: "/app/src/Counter.tsx" }).map).toBeNull();
  });

  it("shifts the map when the plugin injects a registration", () => {
    // A build that hydrates gets an import prepended after the directive. The
    // map has to move with it, or every frame lands a line off.
    const plugin = reactFgr({ include: () => true, hydratable: true });
    plugin.config({}, { command: "serve", mode: "development" });
    const context = {
      warn() {},
      error(message: string): never {
        throw new Error(message);
      },
      environment: { name: "client", config: { consumer: "client" } },
    };
    const source = `"use client";\n${SOURCE}`;
    const result = (plugin.transform as (this: unknown, code: string, id: string) => { code: string; map: any }).call(
      context,
      source,
      "/app/src/Counter.tsx",
    );

    expect(result.code).toContain('import "react-fgr/runtime/hydrate";');
    const generatedLine = result.code.split("\n").findIndex((line) => line.includes('throw new Error("boom")')) + 1;
    // The throw is one line later in this source than in the bare one above.
    expect(originOf(result.map, generatedLine)?.src).toBe(7);
  });
});
