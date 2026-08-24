/** Identical state and DOM; only read/write information available to the compiler differs. */
export function hierarchySource(mode, width = 128, burnIterations = 40_000) {
  if (!["current", "projection", "hierarchy", "mutable"].includes(mode)) {
    throw new Error(`unknown hierarchy benchmark mode: ${mode}`);
  }
  const middle = Math.floor(width / 2);
  const fields = Array.from({ length: width }, (_, index) => `branch${index}: { value: ${index} }`).join(",\n");
  const bindings = Array.from({ length: width }, (_, index) => {
    if (mode === "current") return `const label${index} = burn(state.deep.branch${index}.value);`;
    if (mode === "projection") {
      return `const value${index} = useMemo(() => state.deep.branch${index}.value, [state]);\nconst label${index} = burn(value${index});`;
    }
    return "";
  }).join("\n");
  const leaves = Array.from(
    { length: width },
    (_, index) =>
      mode === "current" || mode === "projection"
        ? `<span id="leaf-${index}">{label${index}}</span>`
        : `<span id="leaf-${index}">{burn(state.deep.branch${index}.value)}</span>`,
  ).join("\n");
  const replacement = Array.from(
    { length: width },
    (_, index) => `branch${index}: { value: state.deep.branch${index}.value + 1 }`,
  ).join(",\n");

  return `
    import { useMemo, useState } from "react";
    ${mode === "mutable" ? 'import { useMutableState } from "react-fgr/state";' : ""}

    function burn(value: number): string {
      globalThis.__hierarchyCalls = (globalThis.__hierarchyCalls ?? 0) + 1;
      let result = value | 0;
      for (let index = 0; index < ${burnIterations}; index++) {
        result = Math.imul(result ^ index, 2654435761);
      }
      return value + ":" + (result >>> 0);
    }

    export function App() {
      const [state, setState] = ${mode === "mutable" ? "useMutableState" : "useState"}({ deep: {
        ${fields}
      } });
      ${bindings}
      return <main>
        <button id="update" onClick={() => ${
          mode === "mutable"
            ? `state.deep.branch${middle}.value = state.deep.branch${middle}.value + 1`
            : `setState({
          ...state,
          deep: {
            ...state.deep,
            branch${middle}: { value: state.deep.branch${middle}.value + 1 },
          },
        })`
        }}>Update one deep leaf</button>
        <button id="replace" onClick={() => setState({ deep: {
          ${replacement}
        } })}>Update every leaf</button>
        <div id="leaves">${leaves}</div>
      </main>;
    }
  `;
}
