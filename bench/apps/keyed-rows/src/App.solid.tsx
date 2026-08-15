// Solid arm. NOT the shared source: Solid cannot compile React semantics, so
// this is an idiomatic port implementing the same DOM contract — same ids,
// classes, structure, and (identically seeded) labels. The equivalence gate
// holds it to byte-identical normalized DOM; the "identical source" control
// the other arms share does not apply to this one, and the report says so.
//
// Idiom notes: `createSelector` is Solid's documented pattern for selection
// lists; `<For>` is reference-keyed, so the immutable update op (new objects
// for changed rows) recreates those rows — that is what immutable-style data
// flow costs in Solid, and it is kept to match the app contract of the other
// arms rather than restructured around per-row label signals.

import { createSignal, createSelector, For } from "solid-js";

interface RowData {
  id: number;
  label: string;
}

const ADJECTIVES = [
  "pretty", "large", "big", "small", "tall", "short", "long", "handsome",
  "plain", "quaint", "clean", "elegant", "easy", "angry", "crazy", "helpful",
  "mushy", "odd", "unsightly", "adorable", "important", "inexpensive", "cheap",
  "expensive", "fancy",
];
const COLOURS = ["red", "yellow", "blue", "green", "pink", "brown", "purple", "brown", "white", "black", "orange"];
const NOUNS = ["table", "chair", "house", "bbq", "desk", "car", "pony", "cookie", "sandwich", "burger", "pizza", "mouse", "keyboard"];

let seed = 42;
function random(max: number): number {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed % max;
}

let nextId = 1;
function buildData(count: number): RowData[] {
  const data: RowData[] = [];
  for (let i = 0; i < count; i++) {
    data.push({
      id: nextId++,
      label: `${ADJECTIVES[random(ADJECTIVES.length)]} ${COLOURS[random(COLOURS.length)]} ${NOUNS[random(NOUNS.length)]}`,
    });
  }
  return data;
}

export function App() {
  (globalThis as any).__rc?.("App");
  const [rows, setRows] = createSignal<RowData[]>([]);
  const [selected, setSelected] = createSignal(0);
  const isSelected = createSelector(selected);

  const run = () => {
    setRows(buildData(1000));
    setSelected(0);
  };
  const runLots = () => {
    setRows(buildData(10000));
    setSelected(0);
  };
  const runHuge = () => {
    setRows(buildData(50000));
    setSelected(0);
  };
  const add = () => setRows([...rows(), ...buildData(1000)]);
  const update = () => setRows(rows().map((row, i) => (i % 10 === 0 ? { ...row, label: `${row.label} !!!` } : row)));
  const clear = () => {
    setRows([]);
    setSelected(0);
  };
  const swapRows = () => {
    const current = rows();
    if (current.length > 998) {
      const copy = current.slice();
      const tmp = copy[1];
      copy[1] = copy[998];
      copy[998] = tmp;
      setRows(copy);
    }
  };
  const remove = (id: number) => setRows(rows().filter((row) => row.id !== id));

  return (
    <div class="container">
      <div class="jumbotron">
        <h1>keyed-rows</h1>
        <div class="controls">
          <button id="run" onClick={run}>Create 1,000 rows</button>
          <button id="runlots" onClick={runLots}>Create 10,000 rows</button>
          <button id="runhuge" onClick={runHuge}>Create 50,000 rows</button>
          <button id="add" onClick={add}>Append 1,000 rows</button>
          <button id="update" onClick={update}>Update every 10th row</button>
          <button id="clear" onClick={clear}>Clear</button>
          <button id="swaprows" onClick={swapRows}>Swap Rows</button>
        </div>
      </div>
      <table class="table test-data">
        <tbody>
          <For each={rows()}>
            {(item) => {
              (globalThis as any).__rc?.("Row");
              return (
                <tr class={isSelected(item.id) ? "danger" : ""}>
                  <td class="col-md-1">{item.id}</td>
                  <td class="col-md-4">
                    <a onClick={() => setSelected(item.id)}>{item.label}</a>
                  </td>
                  <td class="col-md-1">
                    <a class="remove" onClick={() => remove(item.id)}>x</a>
                  </td>
                  <td class="col-md-6"></td>
                </tr>
              );
            }}
          </For>
        </tbody>
      </table>
    </div>
  );
}
