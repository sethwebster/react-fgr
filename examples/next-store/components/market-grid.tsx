"use client";
import { useEffect, useState } from "react";

interface MarketRowData {
  id: number;
  symbol: string;
  company: string;
  venue: string;
  open: number;
  price: number;
  bid: number;
  ask: number;
  high: number;
  low: number;
  volume: number;
  velocity: number;
  signal: "BUY" | "HOLD" | "SELL";
}

const COMPANY_PREFIXES = [
  "Axiom", "Northstar", "Vanta", "Helix", "Meridian", "Vector", "Cinder", "Lattice",
  "Summit", "Nova", "Orbit", "Copper", "Atlas", "Nimbus", "Beacon", "Sterling",
];
const COMPANY_SUFFIXES = [
  "Systems", "Energy", "Robotics", "Capital", "Biotech", "Networks", "Mobility", "Cloud",
  "Materials", "Foods", "Aerospace", "Health", "Logistics", "Media", "Quantum", "Industries",
];
const VENUES = ["NAS", "NYS", "ARC", "BZX", "IEX"];

let seed = 104729;
let nextId = 1;
let marketTick = 0;

function random(max: number): number {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed % max;
}

/**
 * Deterministic per call, unlike the bench original: this page server-renders,
 * and module-level PRNG state advances differently on the server (which may
 * render more than once) than on the client, so hydration would refuse the
 * mismatched numbers. `start` threads the id sequence for `add`.
 */
function buildDataPure(count: number, start = 1): MarketRowData[] {
  const outerSeed = seed;
  const outerId = nextId;
  seed = (104729 + start * 7919) >>> 0;
  nextId = start;
  try {
    return buildData(count);
  } finally {
    seed = outerSeed;
    nextId = Math.max(outerId, start + count);
  }
}

function symbolFor(id: number): string {
  let value = id * 7919 + 17;
  let symbol = "";
  for (let index = 0; index < 4; index++) {
    symbol = String.fromCharCode(65 + (value % 26)) + symbol;
    value = Math.floor(value / 26);
  }
  return symbol;
}

function signalFor(changePct: number): "BUY" | "HOLD" | "SELL" {
  if (changePct > 1.1) return "BUY";
  if (changePct < -1.1) return "SELL";
  return "HOLD";
}

function buildData(count: number): MarketRowData[] {
  const data: MarketRowData[] = [];
  for (let index = 0; index < count; index++) {
    const id = nextId++;
    const open = 8 + random(42000) / 100;
    const movement = (random(1201) - 600) / 100;
    const price = Math.max(0.5, open + movement);
    const spread = 0.01 + random(18) / 100;
    const changePct = ((price - open) / open) * 100;
    data.push({
      id,
      symbol: symbolFor(id),
      company: `${COMPANY_PREFIXES[random(COMPANY_PREFIXES.length)]} ${COMPANY_SUFFIXES[random(COMPANY_SUFFIXES.length)]}`,
      venue: VENUES[random(VENUES.length)],
      open,
      price,
      bid: price - spread / 2,
      ask: price + spread / 2,
      high: Math.max(open, price) + random(240) / 100,
      low: Math.max(0.1, Math.min(open, price) - random(240) / 100),
      volume: 25000 + random(9800000),
      velocity: movement * 0.7,
      signal: signalFor(changePct),
    });
  }
  return data;
}

function moveRow(row: MarketRowData, tick: number, magnitude: number): MarketRowData {
  const rawMove = ((row.id * 17 + tick * 13) % 19) - 9;
  const movement = rawMove * 0.017 * magnitude;
  const price = Math.max(0.1, row.price + movement);
  const spread = 0.01 + ((row.id + tick) % 17) / 100;
  const changePct = ((price - row.open) / row.open) * 100;
  return {
    ...row,
    price,
    bid: price - spread / 2,
    ask: price + spread / 2,
    high: Math.max(row.high, price),
    low: Math.min(row.low, price),
    volume: row.volume + Math.round(Math.abs(movement) * 82000) + 100,
    velocity: movement * 8,
    signal: signalFor(changePct),
  };
}

function signed(value: number, digits = 2): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;
}

function MarketRow({ item, selected, onSelect, onRemove }: {
  item: MarketRowData;
  selected: boolean;
  onSelect: (id: number) => void;
  onRemove: (id: number) => void;
}) {
  (globalThis as any).__rc?.("MarketRow");
  const change = item.price - item.open;
  const changePct = (change / item.open) * 100;
  const direction = change >= 0 ? "positive" : "negative";
  return (
    <tr className={selected ? "danger" : ""} data-direction={direction}>
      <td className="row-number">{item.id}</td>
      <td className="symbol-cell col-md-4"><a onClick={() => onSelect(item.id)}>{item.symbol}</a></td>
      <td className="company-cell">{item.company}</td>
      <td className="venue-cell">{item.venue}</td>
      <td className={`number-cell price-cell ${direction}`}>{item.price.toFixed(2)}</td>
      <td className={`number-cell ${direction}`}>{signed(change)}</td>
      <td className={`number-cell ${direction}`}>{signed(changePct)}%</td>
      <td className="number-cell depth-cell">{item.bid.toFixed(2)}</td>
      <td className="number-cell depth-cell">{item.ask.toFixed(2)}</td>
      <td className="number-cell spread-cell">{(item.ask - item.bid).toFixed(2)}</td>
      <td className="number-cell volume-cell">{item.volume.toLocaleString("en-US")}</td>
      <td className="range-cell"><span>{item.low.toFixed(2)}</span><i></i><span>{item.high.toFixed(2)}</span></td>
      <td className={`number-cell velocity-cell ${item.velocity >= 0 ? "positive" : "negative"}`}>{signed(item.velocity, 3)}</td>
      <td><span className={`signal signal-${item.signal.toLowerCase()}`}>{item.signal}</span></td>
      <td className="remove-cell"><a className="remove" aria-label={`Remove ${item.symbol}`} onClick={() => onRemove(item.id)}>×</a></td>
    </tr>
  );
}

export function MarketGrid() {
  (globalThis as any).__rc?.("App");
  const [rows, setRows] = useState<MarketRowData[]>(() => buildDataPure(500));
  const [selected, setSelected] = useState(0);
  const [streaming, setStreaming] = useState(false);

  useEffect(() => {
    if (!streaming) return;
    const timer = setInterval(() => {
      const tick = ++marketTick;
      setRows((current) => {
        if (current.length === 0 || (current.length > 10000 && tick % 3 !== 0)) return current;
        return current.map((row, index) => ((index + tick) % 31 === 0 ? moveRow(row, tick, 1) : row));
      });
    }, 420);
    return () => clearInterval(timer);
  }, [streaming]);

  const replace = (count: number) => {
    setRows(buildDataPure(count));
    setSelected(0);
  };
  const add = () => setRows([...rows, ...buildDataPure(1000, nextId)]);
  const update = () => {
    const tick = ++marketTick;
    setRows(rows.map((row, index) => (index % 10 === 0 ? moveRow(row, tick, 2.2) : row)));
  };
  const replaceSnapshot = () => {
    const tick = ++marketTick;
    setRows(rows.map((row, index) => (index % 100 === 0 ? moveRow(row, tick, 1.6) : { ...row })));
  };
  const shock = () => {
    const tick = ++marketTick;
    setRows(rows.map((row, index) => (index % 3 === 0 ? moveRow(row, tick, 14) : row)));
  };
  const clear = () => {
    setRows([]);
    setSelected(0);
  };
  const swapRows = () => {
    if (rows.length > 998) {
      const copy = rows.slice();
      const temporary = copy[1];
      copy[1] = copy[998];
      copy[998] = temporary;
      setRows(copy);
    }
  };
  const remove = (id: number) => setRows(rows.filter((row) => row.id !== id));

  const advancers = rows.filter((row) => row.price >= row.open).length;
  const decliners = rows.length - advancers;
  const totalVolume = rows.reduce((sum, row) => sum + row.volume, 0);
  const breadth = rows.length ? ((advancers - decliners) / rows.length) * 100 : 0;

  return (
    <div className="container market-shell">
      <div className="jumbotron market-toolbar">
        <div className="market-title">
          <h1>market-grid</h1>
          <span className={`feed-state ${streaming ? "is-live" : ""}`}>{streaming ? "LIVE TAPE" : "TAPE IDLE"}</span>
        </div>
        <div className="controls">
          <button id="run" onClick={() => replace(1000)}>Load 1K</button>
          <button id="runlots" onClick={() => replace(10000)}>Load 10K</button>
          <button id="runhuge" onClick={() => replace(50000)}>Load 50K</button>
          <button id="add" onClick={add}>Add 1K</button>
          <button id="update" onClick={update}>Pulse 10%</button>
          <button id="snapshot" onClick={replaceSnapshot}>New snapshot</button>
          <button id="shock" onClick={shock}>Market shock</button>
          <button id="clear" onClick={clear}>Clear</button>
          <button id="swaprows" onClick={swapRows}>Cross book</button>
          <button id="togglefeed" className={streaming ? "is-active" : ""} onClick={() => setStreaming(!streaming)}>{streaming ? "Stop feed" : "Start feed"}</button>
        </div>
      </div>
      <div className="market-summary" aria-label="Market breadth summary">
        <span><small>universe</small><b>{rows.length.toLocaleString("en-US")}</b></span>
        <span><small>advancing</small><b className="positive">{advancers.toLocaleString("en-US")}</b></span>
        <span><small>declining</small><b className="negative">{decliners.toLocaleString("en-US")}</b></span>
        <span><small>breadth</small><b className={breadth >= 0 ? "positive" : "negative"}>{signed(breadth, 1)}%</b></span>
        <span><small>tape volume</small><b>{totalVolume.toLocaleString("en-US")}</b></span>
      </div>
      <table className="market-table test-data" aria-label="Simulated live equity quotes">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Symbol</th>
            <th scope="col">Company</th>
            <th scope="col">Venue</th>
            <th scope="col">Last</th>
            <th scope="col">Chg</th>
            <th scope="col">Chg %</th>
            <th scope="col">Bid</th>
            <th scope="col">Ask</th>
            <th scope="col">Sprd</th>
            <th scope="col">Volume</th>
            <th scope="col">Day range</th>
            <th scope="col">Velocity</th>
            <th scope="col">Signal</th>
            <th scope="col"><span className="sr-only">Remove</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => (
            <MarketRow key={item.id} item={item} selected={item.id === selected} onSelect={setSelected} onRemove={remove} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
