// js-framework-benchmark keyed contract, written as idiomatic React.
// This exact source builds under every bench target; labels are seeded so the
// DOM is deterministic across targets (required by the equivalence gate).

import { useState } from "react";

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

function Row({ item, selected, onSelect, onRemove }: {
  item: RowData;
  selected: boolean;
  onSelect: (id: number) => void;
  onRemove: (id: number) => void;
}) {
  (globalThis as any).__rc?.("Row");
  return (
    <tr className={selected ? "danger" : ""}>
      <td className="col-md-1">{item.id}</td>
      <td className="col-md-4">
        <a onClick={() => onSelect(item.id)}>{item.label}</a>
      </td>
      <td className="col-md-1">
        <a className="remove" onClick={() => onRemove(item.id)}>x</a>
      </td>
      <td className="col-md-6"></td>
    </tr>
  );
}

export function App() {
  (globalThis as any).__rc?.("App");
  const [rows, setRows] = useState<RowData[]>([]);
  const [selected, setSelected] = useState(0);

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
  const add = () => setRows([...rows, ...buildData(1000)]);
  const update = () => setRows(rows.map((row, i) => (i % 10 === 0 ? { ...row, label: `${row.label} !!!` } : row)));
  const clear = () => {
    setRows([]);
    setSelected(0);
  };
  const swapRows = () => {
    if (rows.length > 998) {
      const copy = rows.slice();
      const tmp = copy[1];
      copy[1] = copy[998];
      copy[998] = tmp;
      setRows(copy);
    }
  };
  const select = (id: number) => setSelected(id);
  const remove = (id: number) => setRows(rows.filter((row) => row.id !== id));

  return (
    <div className="container">
      <div className="jumbotron">
        <h1>keyed-rows</h1>
        <div className="controls">
          <button id="run" onClick={run}>Create 1,000 rows</button>
          <button id="runlots" onClick={runLots}>Create 10,000 rows</button>
          <button id="runhuge" onClick={runHuge}>Create 50,000 rows</button>
          <button id="add" onClick={add}>Append 1,000 rows</button>
          <button id="update" onClick={update}>Update every 10th row</button>
          <button id="clear" onClick={clear}>Clear</button>
          <button id="swaprows" onClick={swapRows}>Swap Rows</button>
        </div>
      </div>
      <table className="table test-data">
        <tbody>
          {rows.map((item) => (
            <Row key={item.id} item={item} selected={item.id === selected} onSelect={select} onRemove={remove} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
