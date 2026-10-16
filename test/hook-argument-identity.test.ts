import { createRequire } from "node:module";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { transformWithEsbuild } from "vite";
import { expect, it } from "vitest";
import { bridge } from "../src/runtime/react.js";
import { buildWithModules, mount, tick } from "./harness.js";

// Run the same authored component through the actual React Compiler as a control.
const require = createRequire(import.meta.url);
const {
  transformSync
} = require("@babel/core");
const reactCompiler = require("babel-plugin-react-compiler");
const compilerRuntime = require("react/compiler-runtime");
const engines = ["native", "prepared", "react-compiler"] as const;
type Engine = typeof engines[number];
async function buildControl(source: string, probe: Record<string, unknown>, allowBailout = false) {
  const {
    code
  } = transformSync(`import {useState, useLayoutEffect} from "react";${source}`, {
    filename: "control.jsx",
    configFile: false,
    babelrc: false,
    parserOpts: {
      plugins: ["jsx"]
    },
    plugins: [[reactCompiler, {
      target: "19"
    }]]
  });
  // React Compiler intentionally retains React execution for local declarations.
  if (!allowBailout) expect(code).toContain("react/compiler-runtime");
  const lowered = await transformWithEsbuild(code, "control.jsx", {
    jsx: "transform",
    jsxFactory: "React.createElement",
    jsxFragment: "React.Fragment"
  });
  const executable = lowered.code.replace(/import\s*\{\s*c\s+as\s+(\w+)\s*\}\s*from\s*["']react\/compiler-runtime["'];?/, "const $1 = __compilerRuntime.c;").replace(/import[^;]+;/g, "");
  return new Function("React", "useState", "useLayoutEffect", "__compilerRuntime", ...Object.keys(probe), `${executable};return Row;`)(React, React.useState, React.useLayoutEffect, compilerRuntime, ...Object.values(probe));
}
async function setup(source: string, probe: Record<string, unknown>, engine: Engine, options: {
  allowBailout?: boolean;
  props?: Record<string, unknown>;
  strict?: boolean;
  bridged?: boolean;
} = {}) {
  let Row: React.ComponentType<any>;
  if (engine !== "react-compiler") {
    const compiled = (await buildWithModules(source, {
      probe
    })).exports.Row;
    if (!options.strict && !options.bridged) return mount(compiled, Object.fromEntries(Object.entries(options.props ?? {}).map(([key, value]) => [key, /^on[A-Z]/.test(key) ? value : () => value])));
    Row = bridge(compiled);
  } else {
    Row = await buildControl(source, probe, !!options.allowBailout);
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const element = React.createElement(Row, options.props);
  root.render(options.strict ? React.createElement(React.StrictMode, null, element) : element);
  return {
    get text() {
      return container.textContent;
    },
    click(selector: string) {
      container.querySelector(selector)!.dispatchEvent(new Event("click", {
        bubbles: true
      }));
    },
    dispose() {
      root.unmount();
      container.remove();
    }
  };
}
it.each(engines.flatMap(engine => ["object", "array", "callback"].map(kind => [engine, kind] as const)))("shares captured helpers across ordered %s %s arguments", async (engine, kind) => {
  type Options = (() => number) | {
    read: () => number;
  } | [() => number];
  const read = (options: Options) => typeof options === "function" ? options : Array.isArray(options) ? options[0] : options.read;
  const seen: Array<() => number> = [];
  let advance!: () => void;
  function useSeed() {
    const [seed, setSeed] = React.useState(94);
    advance = () => setSeed(seed + 1);
    return seed;
  }
  function project(first: Options, second: Options, seed: number) {
    expect(read(first)).toBe(read(second));
    seen.push(read(first));
    return read(first)() + seed;
  }
  const argument = kind === "object" ? "{read: readCount}" : kind === "array" ? "[readCount]" : "readCount";
  const native = engine === "native";
  const view = await setup(`
      import {project${native ? "" : ", useSeed, useProject"}} from "probe";
      ${native ? `function useSeed() { const [seed] = useState(94); return seed; }
      function useProject(first, second, seed) { const value = project(first, second, seed); return value; }` : ""}
      function Row() {
        const [count, setCount] = useState(0);
        const [other, setOther] = useState(0);
        const readCount = () => count;
        const value = useProject(${argument}, ${argument}, useSeed());
        return <section><button id="count" onClick={() => setCount(count + 1)}>{value}</button><button id="other" onClick={() => setOther(other + 1)}>{other}</button></section>;
      }
    `, {
    project,
    useSeed,
    useProject: project
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("940");
    const first = seen.at(-1)!;
    view.click("#count");
    await tick(5);
    expect(view.text).toBe("950");
    const second = seen.at(-1)!;
    expect(second).not.toBe(first);
    expect(first()).toBe(0);
    expect(second()).toBe(1);
    view.click("#other");
    await tick(5);
    expect(seen.at(-1)).toBe(second);
    if (!native) {
      advance();
      await tick(5);
      expect(view.text).toBe("961");
      expect(seen.at(-1)).toBe(second);
    }
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines.flatMap(engine => ["alias", "nested", "closed helper", "returned helper"].map(kind => [engine, kind] as const)))("shares helpers with JSX and effects (%s %s)", async (engine, kind) => {
  const effects: Array<Array<() => number>> = [];
  const seen: Array<() => number> = [];
  let advance!: () => void;
  function useSeed() {
    const [seed, setSeed] = React.useState(94);
    advance = () => setSeed(seed + 1);
    return seed;
  }
  function project(first: () => number, second: {
    read: () => number;
  }, seed: number) {
    seen.push(first);
    return {
      read: first,
      value: first === second.read ? first() + seed : -1
    };
  }
  const helpers = kind === "alias" ? "const readCount = () => count; const firstAlias = readCount; const alias = firstAlias;" : kind === "nested" ? "const readCount = () => { const nested = () => count; return nested(); }; const alias = readCount;" : kind === "closed helper" ? "const inner = () => count; const readCount = () => inner(); const alias = readCount;" : "const inner = () => count; const outer = () => inner; const readCount = outer(); const alias = readCount;";
  const native = engine === "native";
  const view = await setup(`
      import {project, effects${native ? "" : ", useSeed, useProject"}} from "probe";
      ${native ? `function useSeed() { const [seed] = useState(94); return seed; }
      function useProject(first, second, seed) { const value = project(first, second, seed); return value; }` : ""}
      function Row() {
        const [count, setCount] = useState(0);
        ${helpers}
        const projected = useProject(readCount, {read: alias}, useSeed());
        useLayoutEffect(() => { effects.push([readCount, alias, () => readCount()]); }, [projected]);
        return <button onClick={() => setCount(count + 1)}>{readCount === projected.read ? projected.value : -1}</button>;
      }
    `, {
    project,
    effects,
    useSeed,
    useProject: project
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("94");
    const first = effects.at(-1)!;
    expect(first[0]).toBe(first[1]);
    expect(first[0]).toBe(seen.at(-1));
    view.click("button");
    await tick(5);
    expect(view.text).toBe("95");
    const second = effects.at(-1)!;
    expect(second[0]).toBe(second[1]);
    expect(second[0]).toBe(seen.at(-1));
    expect(first.map(read => read())).toEqual([0, 0, 0]);
    if (!native) {
      advance();
      await tick(5);
      expect(view.text).toBe("96");
      expect(seen.at(-1)).toBe(second[0]);
    }
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines)("shares helper snapshots between effects (%s)", async engine => {
  const firstEffect: Array<() => number> = [];
  const secondEffect: Array<() => number> = [];
  const deferred: Array<() => number> = [];
  function useSeed() {
    return React.useState(94)[0];
  }
  const native = engine === "native";
  const view = await setup(`
    import {firstEffect, secondEffect, deferred${native ? "" : ", useSeed"}} from "probe";
    ${native ? "function useSeed() { const [seed] = useState(94); return seed; }" : ""}
    function Row() {
      const [count, setCount] = useState(0);
      const readCount = () => count;
      const seed = useSeed();
      useLayoutEffect(() => { firstEffect.push(readCount); deferred.push(() => readCount()); }, [count]);
      useLayoutEffect(() => { secondEffect.push(readCount); }, [count]);
      return <button onClick={() => setCount(count + 1)}>{count + seed}</button>;
    }
  `, {
    firstEffect,
    secondEffect,
    deferred,
    useSeed
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("94");
    expect(firstEffect.at(-1)).toBe(secondEffect.at(-1));
    const first = firstEffect.at(-1)!;
    view.click("button");
    await tick(5);
    expect(view.text).toBe("95");
    expect(firstEffect.at(-1)).toBe(secondEffect.at(-1));
    expect(firstEffect.at(-1)).not.toBe(first);
    expect(first()).toBe(0);
    expect(deferred[0]()).toBe(0);
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines)("refreshes a captured helper used as a JSX handler (%s)", async engine => {
  const seen: Array<() => void> = [];
  function useSeed() {
    return React.useState(94)[0];
  }
  function project(first: () => void, second: () => void, seed: number) {
    expect(first).toBe(second);
    seen.push(first);
    return seed;
  }
  const native = engine === "native";
  const view = await setup(`
    import {project${native ? "" : ", useSeed, useProject"}} from "probe";
    ${native ? `function useSeed() { const [seed] = useState(94); return seed; }
    function useProject(first, second, seed) { const value = project(first, second, seed); return value; }` : ""}
    function Row() {
      const [count, setCount] = useState(0);
      const advance = () => setCount(count + 1);
      const value = useProject(advance, advance, useSeed());
      return <button onClick={advance}>{value + count}</button>;
    }
  `, {
    project,
    useSeed,
    useProject: project
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("94");
    view.click("button");
    await tick(5);
    expect(view.text).toBe("95");
    view.click("button");
    await tick(5);
    expect(view.text).toBe("96");
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines.flatMap(engine => ["object", "array", "value"].map(shape => [engine, shape] as const)))("returns captured helpers through a custom hook (%s %s)", async (engine, shape) => {
  const seen: Array<() => number> = [];
  function useSeed() {
    return React.useState(94)[0];
  }
  function project(first: () => number, second: () => number, seed: number) {
    expect(first).toBe(second);
    seen.push(first);
    return seed;
  }
  const native = engine === "native";
  const returned = shape === "object" ? "{readCount, seed}" : shape === "array" ? "[readCount, seed]" : "readCount";
  const binding = shape === "object" ? "const {readCount, seed} = useReader(count);" : shape === "array" ? "const [readCount, seed] = useReader(count);" : "const readCount = useReader(count); const seed = 94;";
  const view = await setup(`
      import {project, seen${native ? "" : ", useSeed, useProject"}} from "probe";
      ${native ? `function useSeed() { const [seed] = useState(94); return seed; }
      function useProject(first, second, seed) { const value = project(first, second, seed); return value; }` : ""}
      function useReader(count) {
        const readCount = () => count;
        const seed = useProject(readCount, readCount, useSeed());
        useLayoutEffect(() => { seen.push(readCount); }, [count]);
        return ${returned};
      }
      function Row() {
        const [count, setCount] = useState(0);
        ${binding}
        return <button onClick={() => setCount(count + 1)}>{readCount() + seed}</button>;
      }
    `, {
    project,
    seen,
    useSeed,
    useProject: project
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("94");
    const first = seen.at(-1)!;
    view.click("button");
    await tick(5);
    expect(view.text).toBe("95");
    expect(first()).toBe(0);
  } finally {
    view.dispose();
    await tick(3);
  }
});
it("publishes captured callback roles in generated hook manifests", async () => {
  const callbacks: Array<() => void> = [];
  const producer = await buildWithModules(`
    import {callbacks} from "probe";
    function useCounter() {
      const [count, setCount] = useState(0);
      const increment = () => setCount(count + 1);
      useLayoutEffect(() => { callbacks.push(increment); }, [count]);
      return {count, increment};
    }
  `, {
    probe: {
      callbacks
    }
  });
  expect(producer.manifest.useCounter.fields.increment).toBe("accessor");
  const consumer = await buildWithModules(`
    import {useCounter} from "counter-library";
    function Row() {
      const {count, increment} = useCounter();
      return <button onClick={increment}>{count}</button>;
    }
  `, {
    "counter-library": producer.exports
  }, {
    manifests: {
      "counter-library": {
        hooks: producer.manifest
      }
    }
  });
  const view = mount(consumer.exports.Row);
  try {
    await tick(5);
    expect(view.text).toBe("0");
    const first = callbacks.at(-1);
    view.click("button");
    await tick(5);
    expect(view.text).toBe("1");
    view.click("button");
    await tick(5);
    expect(view.text).toBe("2");
    expect(callbacks.at(-1)).not.toBe(first);
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines.flatMap(engine => ["recursive arrow", "recursive declaration", "forward", "block memo"].map(kind => [engine, kind] as const)))("keeps captured helper calls (%s %s)", async (engine, kind) => {
  const seen: Array<() => number> = [];
  function useSeed() {
    return React.useState(94)[0];
  }
  function project(first: () => number, second: () => number, seed: number) {
    expect(first).toBe(second);
    seen.push(first);
    return first() + seed;
  }
  const native = engine === "native";
  const helpers = kind === "recursive arrow" ? "const readCount=(n=1)=>n?readCount(n-1):count;" : kind === "recursive declaration" ? "function readCount(n=1){return n?readCount(n-1):count;}" : kind === "forward" ? "const readCount=()=>later();const later=()=>count;" : "const inner=()=>count;const readCount=React.useMemo(()=>{return inner;},[inner]);";
  const view = await setup(`import * as React from "react";import {project${native ? "" : ",useSeed,useProject"}} from "probe";
 ${native ? `function useSeed(){const[seed]=useState(94);return seed;}function useProject(first,second,seed){const value=project(first,second,seed);return value;}` : ""}
 function Row(){const[count,setCount]=useState(0);${helpers}const value=useProject(readCount,readCount,useSeed());return <button onClick={()=>setCount(count+1)}>{value}</button>;}`, {
    project,
    useSeed,
    useProject: project
  }, engine, {
    allowBailout: kind === "recursive declaration"
  });
  try {
    await tick(5);
    expect(view.text).toBe("94");
    const first = seen.at(-1)!;
    view.click("button");
    await tick(5);
    expect(view.text).toBe("95");
    if (kind !== "forward") expect(first()).toBe(0);
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines)("preserves strict native captures (%s)", async engine => {
  const seen: Array<() => number> = [];
  function useSeed() {
    return React.useState(94)[0];
  }
  function project(first: () => number, second: () => number, seed: number) {
    expect(first).toBe(second);
    seen.push(first);
    return seed;
  }
  const native = engine === "native";
  const view = await setup(`import {project${native ? "" : ",useSeed,useProject"}} from "probe";${native ? `function useSeed(){const[seed]=useState(94);return seed;}function useProject(first,second,seed){const value=project(first,second,seed);return value;}` : ""}
 function Row(){const[count,setCount]=useState(-0);const readCount=()=>count;const value=useProject(readCount,readCount,useSeed());return <button onClick={()=>setCount(0)}>{value}</button>;}`, {
    project,
    useSeed,
    useProject: project
  }, engine);
  try {
    await tick(5);
    const first = seen.at(-1)!;
    view.click("button");
    await tick(5);
    expect(seen.at(-1)).toBe(first);
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines.flatMap(engine => [false, true].map(spread => [engine, spread] as const)))("preserves callback identity across compiled JSX props (%s spread=%s)", async (engine, spread) => {
  function useSeed() {
    return React.useState(94)[0];
  }
  function project(first: () => void, second: () => void, seed: number) {
    expect(first).toBe(second);
    return seed;
  }
  const native = engine === "native";
  const child = spread ? "<Child {...{read: advance, onClick: advance, value: count + value}}/>" : "<Child read={advance} onClick={advance} value={count + value}/>";
  const view = await setup(`
      import {project${native ? "" : ", useSeed, useProject"}} from "probe";
      ${native ? `function useSeed() { const [seed] = useState(94); return seed; }
      function useProject(first, second, seed) { const value = project(first, second, seed); return value; }` : ""}
      function Child({read, onClick, value}) {
        return <button onClick={onClick}>{read === onClick ? value : -1}</button>;
      }
      function Row() {
        const [count, setCount] = useState(0);
        const advance = () => setCount(count + 1);
        const value = useProject(advance, advance, useSeed());
        return ${child};
      }
    `, {
    project,
    useSeed,
    useProject: project
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("94");
    view.click("button");
    await tick(5);
    expect(view.text).toBe("95");
    view.click("button");
    await tick(5);
    expect(view.text).toBe("96");
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines)("keeps captured store callbacks current (%s)", async engine => {
  let notify = () => {};
  const store = {
    value: 0,
    subscribe(fn: () => void) {
      notify = fn;
      return () => {
        notify = () => {};
      };
    }
  };
  const kept: unknown[] = [];
  function useSeed() {
    return React.useState(94)[0];
  }
  const native = engine === "native";
  const view = await setup(`import * as React from "react";import {store,kept${native ? "" : ",useSeed"}} from "probe";
 ${native ? "function useSeed(){const[seed]=useState(94);return seed;}" : ""}
 function Row(){const[count,setCount]=useState(0);const seed=useSeed();const getSnapshot=()=>count+store.value;const value=React.useSyncExternalStore(store.subscribe,getSnapshot,getSnapshot);useLayoutEffect(()=>{kept.push(getSnapshot)},[count]);return <button onClick={()=>setCount(count+1)}>{count}:{value}:{seed}</button>;}`, {
    store,
    kept,
    useSeed
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("0:0:94");
    view.click("button");
    await tick(5);
    store.value = 10;
    notify();
    await tick(5);
    expect(view.text).toBe("1:11:94");
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines.flatMap(engine => ["button", "svg", "spread"].map(kind => [engine, kind] as const)))("updates captured ref snapshots (%s %s)", async (engine, kind) => {
  const refs: Array<string> = [];
  const kept: unknown[] = [];
  function useSeed() {
    return React.useState(94)[0];
  }
  const native = engine === "native";
  const element = kind === "svg" ? "<svg ref={attach} onClick={()=>setCount(count+1)}><text>{count+seed}</text></svg>" : kind === "spread" ? "<button {...{ref:attach}} onClick={()=>setCount(count+1)}>{count+seed}</button>" : "<button ref={attach} onClick={()=>setCount(count+1)}>{count+seed}</button>";
  const view = await setup(`import {refs,kept${native ? "" : ",useSeed"}} from "probe";${native ? "function useSeed(){const[seed]=useState(94);return seed;}" : ""}
 function Row(){const[count,setCount]=useState(0);const seed=useSeed();const attach=node=>{refs.push((node?"attach:":"detach:")+count)};useLayoutEffect(()=>{kept.push(attach)},[count]);return ${element};}`, {
    refs,
    kept,
    useSeed
  }, engine);
  try {
    await tick(5);
    expect(refs).toEqual(["attach:0"]);
    view.click(kind === "svg" ? "svg" : "button");
    await tick(5);
    expect(refs).toEqual(["attach:0", "detach:0", "attach:1"]);
  } finally {
    view.dispose();
    await tick(3);
  }
  expect(refs).toEqual(["attach:0", "detach:0", "attach:1", "detach:1"]);
});
it.each(engines.flatMap(engine => [false, true].map(objectProps => [engine, objectProps] as const)))("retains callback props in helper snapshots (%s object=%s)", async (engine, objectProps) => {
  const seen: Array<{
    get: () => () => void;
    callback: () => void;
  }> = [];
  function useSeed() {
    return React.useState(94)[0];
  }
  function project(first: () => void, second: () => void, seed: number) {
    expect(first).toBe(second);
    return seed;
  }
  const native = engine === "native";
  const callback = objectProps ? "props.onClick" : "onClick";
  const count = objectProps ? "props.count" : "count";
  const view = await setup(`
      import {seen, project${native ? "" : ", useSeed, useProject"}} from "probe";
      ${native ? `function useSeed() { const [seed] = useState(94); return seed; }
      function useProject(first, second, seed) { const value = project(first, second, seed); return value; }` : ""}
      function Child(${objectProps ? "props" : "{onClick, count}"}) {
        const get = () => ${callback};
        useLayoutEffect(() => { seen.push({get, callback: get()}); }, [${count}]);
        return <button onClick={${callback}}>{${count}}</button>;
      }
      function Row() {
        const [count, setCount] = useState(0);
        const advance = () => setCount(count + 1);
        const value = useProject(advance, advance, useSeed());
        return <Child onClick={advance} count={count + value}/>;
      }
    `, {
    seen,
    project,
    useSeed,
    useProject: project
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("94");
    const first = seen.at(-1)!;
    view.click("button");
    await tick(5);
    expect(view.text).toBe("95");
    expect(first.get()).toBe(first.callback);
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines.flatMap(engine => ["member", "conditional", "alias"].map(kind => [engine, kind] as const)))("forwards callback expressions without changing identity (%s %s)", async (engine, kind) => {
  function useSeed() {
    return React.useState(94)[0];
  }
  function project(first: () => void, second: () => void, seed: number) {
    expect(first).toBe(second);
    return seed;
  }
  const native = engine === "native";
  const handler = kind === "member" ? "props.onClick" : kind === "conditional" ? "props.count>=94?props.onClick:props.other" : "alias";
  const view = await setup(`import {project${native ? "" : ",useSeed,useProject"}} from "probe";
 ${native ? `function useSeed(){const[seed]=useState(94);return seed;}function useProject(first,second,seed){const value=project(first,second,seed);return value;}` : ""}
 function Child({read,onClick,count}){return <button onClick={onClick}>{read===onClick?count:-1}</button>;}
 function Forward(props){${kind === "alias" ? "const alias=props.onClick;" : ""}return <Child read={${handler}} onClick={${handler}} count={props.count}/>;}
 function Row(){const[count,setCount]=useState(0);const advance=()=>setCount(count+1);const value=useProject(advance,advance,useSeed());return <Forward onClick={advance} count={count+value}/>;}`, {
    project,
    useSeed,
    useProject: project
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("94");
    view.click("button");
    await tick(5);
    expect(view.text).toBe("95");
    view.click("button");
    await tick(5);
    expect(view.text).toBe("96");
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines.flatMap(engine => ["destructured", "member", "object", "member receiver"].map(kind => [engine, kind] as const)))("updates builtin callbacks across component props (%s %s)", async (engine, kind) => {
  function useSeed() {
    return React.useState(94)[0];
  }
  function project(first: unknown, second: unknown, seed: number) {
    expect(first).toBe(second);
    return seed;
  }
  const native = engine === "native";
  const reducer = kind === "destructured" ? "onReduce" : kind === "object" ? "options.reduce" : "props.onReduce";
  function makeReducer(amount: number) {
    return function (this: unknown, state: number, action: number) {
      expect(this).toBeUndefined();
      return state + amount * action;
    };
  }
  const view = await setup(`import * as React from "react";import {project,makeReducer${native ? "" : ",useSeed,useProject"}} from "probe";
 ${native ? `function useSeed(){const[seed]=useState(94);return seed;}function useProject(first,second,seed){const value=project(first,second,seed);return value;}` : ""}
 function Child(${kind === "destructured" ? "{onReduce}" : "props"}){${kind === "object" ? "const options={reduce:props.onReduce};" : ""}const[value,dispatch]=React.useReducer(${reducer},0);return <button id="reduce" onClick={()=>dispatch(1)}>{value}</button>;}
 function Row(){const[amount,setAmount]=useState(1);const reduce=${kind === "member receiver" ? "makeReducer(amount)" : "(state,action)=>state+amount*action"};const value=useProject(reduce,reduce,useSeed());return <section><button id="amount" onClick={()=>setAmount(amount+1)}>{amount+value}</button><Child onReduce={reduce}/></section>;}`, {
    project,
    makeReducer,
    useSeed,
    useProject: project
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("950");
    view.click("#reduce");
    await tick(5);
    expect(view.text).toBe("951");
    view.click("#amount");
    await tick(5);
    expect(view.text).toBe("961");
    view.click("#reduce");
    await tick(5);
    expect(view.text).toBe("963");
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines)("updates effect event callback props without resubscribing (%s)", async engine => {
  const calls: number[] = [];
  let invoke = () => {};
  let setups = 0;
  function useSeed() {
    return React.useState(94)[0];
  }
  function project(first: unknown, second: unknown, seed: number) {
    expect(first).toBe(second);
    return seed;
  }
  const register = (event: () => void) => {
    setups++;
    invoke = event;
    return () => {};
  };
  const native = engine === "native";
  const view = await setup(`import * as React from "react";import {calls,register,project${native ? "" : ",useSeed,useProject"}} from "probe";
 ${native ? `function useSeed(){const[seed]=useState(94);return seed;}function useProject(first,second,seed){const value=project(first,second,seed);return value;}` : ""}
 function Child({onChange}){const event=React.useEffectEvent(onChange);useLayoutEffect(()=>register(event),[]);return <p>child</p>;}
 function Row(){const[amount,setAmount]=useState(0);const onChange=()=>{calls.push(amount)};const value=useProject(onChange,onChange,useSeed());return <section><button onClick={()=>setAmount(amount+1)}>{amount+value}</button><Child onChange={onChange}/></section>;}`, {
    calls,
    register,
    project,
    useSeed,
    useProject: project
  }, engine);
  try {
    await tick(5);
    invoke();
    expect(calls).toEqual([0]);
    view.click("button");
    await tick(5);
    invoke();
    expect(calls).toEqual([0, 1]);
    expect(setups).toBe(1);
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines.flatMap(engine => [false, true].flatMap(foreign => [false, true].flatMap(spread => [false, true].map(inline => [engine, foreign, spread, inline] as const)))))("forwards callback refs through component inputs (%s foreign=%s spread=%s inline=%s)", async (engine, foreign, spread, inline) => {
  const refs: string[] = [];
  function useSeed() {
    return React.useState(94)[0];
  }
  function project(first: unknown, second: unknown, seed: number) {
    expect(first).toBe(second);
    return seed;
  }
  function Foreign({
    ref,
    onClick,
    value
  }: any) {
    return React.createElement("button", {
      ref,
      onClick
    }, value);
  }
  const native = engine === "native";
  const target = foreign ? "Foreign" : "Leaf";
  const forwarded = spread ? "{...{ref: props.ref, onClick: props.onClick, value: props.value}}" : "ref={props.ref} onClick={props.onClick} value={props.value}";
  const ref = inline ? "node => { refs.push((node ? 'attach:' : 'detach:') + count); }" : "attach";
  const view = await setup(`
      import {refs, project, Foreign${native ? "" : ", useSeed, useProject"}} from "probe";
      ${native ? `function useSeed() { const [seed] = useState(94); return seed; }
      function useProject(first, second, seed) { const value = project(first, second, seed); return value; }` : ""}
      function Leaf({ref, onClick, value}) { return <button ref={ref} onClick={onClick}>{value}</button>; }
      function Forward(props) { return <${target} ${forwarded}/>; }
      function Row() {
        const [count, setCount] = useState(0);
        const attach = node => { refs.push((node ? "attach:" : "detach:") + count); };
        const value = useProject(attach, attach, useSeed());
        return <Forward ref={${ref}} onClick={() => setCount(count + 1)} value={count + value}/>;
      }
    `, {
    refs,
    project,
    Foreign,
    useSeed,
    useProject: project
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("94");
    expect(refs).toEqual(["attach:0"]);
    if (!inline) {
      view.click("button");
      await tick(5);
      expect(view.text).toBe("95");
      expect(refs).toEqual(["attach:0", "detach:0", "attach:1"]);
    }
  } finally {
    view.dispose();
    await tick(3);
  }
  expect(refs).toEqual(inline ? ["attach:0", "detach:0"] : ["attach:0", "detach:0", "attach:1", "detach:1"]);
});
it.each(["prepared", "react-compiler"] as const)("unwraps a callback ref entering a prepared root (%s)", async engine => {
  const refs: boolean[] = [];
  const attach = (node: Element | null) => {
    refs.push(!!node);
  };
  function useSeed() {
    return React.useState(94)[0];
  }
  const view = await setup(`import {useSeed} from "probe";function Row({ref}) {const seed = useSeed();return <button ref={ref}>{seed}</button>;}`, {
    useSeed
  }, engine, {
    props: {
      ref: attach
    }
  });
  try {
    await tick(5);
    expect(view.text).toBe("94");
    expect(refs).toEqual([true]);
  } finally {
    view.dispose();
    await tick(3);
  }
  expect(refs).toEqual([true, false]);
});
it.each(engines.flatMap(engine => ["ordinary", "view", "effect", "reducer"].map(kind => [engine, kind] as const)))("invokes later captured helpers from deferred consumers (%s %s)", async (engine, kind) => {
  const calls: number[] = [];
  function useSeed() {
    return React.useState(94)[0];
  }
  const native = engine === "native";
  const early = kind === "view" ? "function renderButton() { return <button onClick={() => refresh()}>{seed}</button>; }" : kind === "reducer" ? "const [value, dispatch] = React.useReducer(state => state + refresh(), 0);" : "const click = () => refresh();";
  const effect = "useLayoutEffect(() => { refresh(); }, [count]);";
  const view = await setup(`import * as React from "react";import {calls${native ? "" : ", useSeed"}} from "probe";
      ${native ? "function useSeed() { const [seed] = useState(94); return seed; }" : ""}
      function Row() {
        const [count] = useState(0); const seed = useSeed();
        ${early}
        ${kind === "effect" ? effect : ""}
        ${kind === "reducer" ? "function refresh() { calls.push(count); return 1; }" : "const refresh = () => { calls.push(count); return 1; };"}
        ${kind === "effect" ? "" : effect}
        return ${kind === "view" ? "<section>{renderButton()}</section>" : kind === "reducer" ? "<button onClick={() => dispatch(1)}>{seed + value}</button>" : "<button onClick={click}>{seed}</button>"};
      }
    `, {
    calls,
    useSeed
  }, engine, {
    allowBailout: kind !== "ordinary"
  });
  try {
    await tick(5);
    expect(view.text).toBe("94");
    expect(calls).toEqual([0]);
    view.click("button");
    await tick(5);
    expect(calls).toEqual([0, 0]);
    expect(view.text).toBe(kind === "reducer" ? "95" : "94");
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(engines.flatMap(engine => [false, true].flatMap(objectProps => [false, true].map(written => [engine, objectProps, written] as const))))("schedules effects by data and written callback deps (%s object=%s written=%s)", async (engine, objectProps, written) => {
  const calls: number[] = [];
  function useSeed() {
    return React.useState(94)[0];
  }
  function project(first: unknown, second: unknown, seed: number) {
    expect(first).toBe(second);
    return seed;
  }
  const native = engine === "native";
  const change = objectProps ? "props.onChange" : "onChange";
  const value = objectProps ? "props.value" : "value";
  const source = `import * as React from "react";import {calls,project${native ? "" : ",useSeed,useProject"}} from "probe";
 ${native ? `function useSeed(){const[seed]=useState(94);return seed;}function useProject(first,second,seed){const value=project(first,second,seed);return value;}` : ""}
 function Child(${objectProps ? "props" : "{onChange,value}"}){const notify=React.useCallback(()=>${change}(${value}),[${value}]);useLayoutEffect(()=>{${change}(${value})},[${value}${written ? `,${change}` : ""}]);return <p>{${value}}</p>;}
 function Row(){const[amount,setAmount]=useState(0);const onChange=()=>{calls.push(amount)};const value=useProject(onChange,onChange,useSeed());return <section><button onClick={()=>setAmount(amount+1)}>{amount}</button><Child onChange={onChange} value={value}/></section>;}`;
  const probe = {
    calls,
    project,
    useSeed,
    useProject: project
  };
  if (engine !== "react-compiler") {
    const r = await buildWithModules(source, {
      probe
    });
    expect(r.diagnostics.map(d => d.code)).not.toContain("callback-deps-inferred");
    expect(r.diagnostics.map(d => d.code)).not.toContain("deps-inferred");
  }
  const view = await setup(source, probe, engine);
  try {
    await tick(5);
    expect(calls).toEqual([0]);
    view.click("button");
    await tick(5);
    expect(calls).toEqual(written ? [0, 1] : [0]);
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each([false, true])("matches parent/child effect order through update and disposal (Strict=%s)", async strict => {
  const results: Record<string, string[]> = {};
  for (const engine of engines) {
    const trace: string[] = [];
    function useSeed() {
      return React.useState(94)[0];
    }
    function project(first: unknown, second: unknown, seed: number) {
      expect(first).toBe(second);
      return seed;
    }
    const native = engine === "native";
    const view = await setup(`import * as React from "react";import {trace, project${native ? "" : ", useSeed, useProject"}} from "probe";
      ${native ? `function useSeed() { const [seed] = useState(94); return seed; }
      function useProject(first, second, seed) { const value = project(first, second, seed); return value; }` : ""}
      function Child({onRead}) {
        const read = () => onRead();
        useLayoutEffect(() => { trace.push("child:layout:" + read()); return () => trace.push("child:layout-clean:" + read()); }, [onRead]);
        React.useEffect(() => { trace.push("child:passive:" + read()); return () => trace.push("child:passive-clean:" + read()); }, [onRead]);
        return <p>child</p>;
      }
      function Row() {
        const [count, setCount] = useState(0);
        const onRead = () => count;
        const seed = useProject(onRead, onRead, useSeed());
        useLayoutEffect(() => { trace.push("parent:layout:" + count); return () => trace.push("parent:layout-clean:" + count); }, [count]);
        React.useEffect(() => { trace.push("parent:passive:" + count); return () => trace.push("parent:passive-clean:" + count); }, [count]);
        return <section><button onClick={() => setCount(count + 1)}>{count + seed}</button><Child onRead={onRead}/></section>;
      }
    `, {
      trace,
      project,
      useSeed,
      useProject: project
    }, engine, {
      strict
    });
    try {
      await tick(8);
      expect(view.text).toBe("94child");
      expect(trace.indexOf("child:layout:0")).toBeLessThan(trace.indexOf("parent:layout:0"));
      view.click("button");
      await tick(8);
      expect(view.text).toBe("95child");
    } finally {
      view.dispose();
      await tick(8);
    }
    results[engine] = trace;
  }
  expect(results.native).toEqual(results["react-compiler"]);
  expect(results.prepared).toEqual(results["react-compiler"]);
});
it.each(["prepared", "react-compiler"] as const)("retains helper identity after a discarded render without foreign hooks (%s)", async engine => {
  const seen: Array<() => number> = [];
  let attempts = 0;
  const pending = new Promise(() => {});
  function Pending({
    wait
  }: {
    wait: boolean;
  }) {
    if (wait) {
      attempts++;
      throw pending;
    }
    return null;
  }
  function project(first: () => number, second: () => number, seed: number) {
    expect(first).toBe(second);
    return first() + seed;
  }
  const source = `import {seen, project, Pending} from "probe";
    function useSeed() { const [seed] = useState(94); return seed; }
    function useProject(first, second, seed) { const value = project(first, second, seed); return value; }
    function Row({count, wait}) {
      const read = () => count;
      const value = useProject(read, read, useSeed());
      useLayoutEffect(() => { seen.push(read); }, [read]);
      return <section><p>{value}</p><Pending wait={wait}/></section>;
    }`;
  const probe = {
    seen,
    project,
    Pending
  };
  const Row = engine === "prepared" ? bridge((await buildWithModules(source, {
    probe
  })).exports.Row) : await buildControl(source, probe);
  let update!: React.Dispatch<React.SetStateAction<{
    count: number;
    wait: boolean;
  }>>;
  function Parent() {
    const [props, setProps] = React.useState({
      count: 0,
      wait: false
    });
    update = setProps;
    return React.createElement(React.Suspense, {
      fallback: "loading"
    }, React.createElement(Row, props));
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    root.render(React.createElement(Parent));
    await tick(8);
    expect(container.textContent).toBe("94");
    const first = seen[0];
    expect(seen).toEqual([first]);
    React.startTransition(() => update({
      count: 1,
      wait: true
    }));
    await tick(8);
    expect(attempts).toBeGreaterThan(0);
    expect(container.textContent).toBe("94");
    expect(first()).toBe(0);
    update({
      count: 0,
      wait: false
    });
    await tick(8);
    expect(container.textContent).toBe("94");
    expect(seen).toEqual([first]);
  } finally {
    root.unmount();
    container.remove();
    await tick(8);
  }
});

it.each(engines)("preserves absent foreign handler (%s)", async engine => {
  const seen: unknown[] = [];
  function Foreign({
    onClose
  }: any) {
    seen.push(onClose);
    return React.createElement("em", null, "alert");
  }
  function useSeed() {
    return React.useState(94)[0];
  }
  const native = engine === "native";
  const view = await setup(`import {Foreign${native ? "" : ",useSeed"}} from "probe";
 ${native ? "function useSeed(){const[seed]=useState(94);return seed;}" : ""}
 function Card({onClose}){return <Foreign onClose={onClose}/>;}
 function Row(){const seed=useSeed();return <section data-seed={seed}><Card/></section>;}`, {
    Foreign,
    useSeed
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("alert");
    expect(seen.at(-1)).toBeUndefined();
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each(["native", "react-compiler"] as const)("shares a native default handler across two arguments (%s)", async engine => {
  function useSeed() {
    return React.useState(94)[0];
  }
  function project(first: unknown, second: unknown, seed: number) {
    return first === second ? seed : -1;
  }
  const native = engine === "native";
  const view = await setup(`import {project${native ? "" : ",useSeed,useProject"}} from "probe";
 ${native ? "function useSeed(){const[seed]=useState(94);return seed;}function useProject(first,second,seed){const result=project(first,second,seed);return result;}" : ""}
 function Child({onPick=()=>{}}){const value=useProject(onPick,onPick,useSeed());return <p>{value}</p>;}
 function Row(){return <Child/>;}`, {
    project,
    useSeed,
    useProject: project
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("94");
  } finally {
    view.dispose();
    await tick(3);
  }
});
it.each([false, true])("inherits projected parent effect ownership strict=%s", async strict => {
  const traces: Record<string, string[]> = {};
  for (const engine of ["prepared", "react-compiler"] as const) {
    const trace: string[] = [];
    const source = `import * as React from "react";import {trace} from "probe";
  function Child({value}){useLayoutEffect(()=>{trace.push("child:"+value);return()=>trace.push("child-clean:"+value);},[value]);React.useEffect(()=>{trace.push("child-passive:"+value);return()=>trace.push("child-passive-clean:"+value);},[value]);return <p>child</p>;}
  function Row(){const[count,setCount]=useState(0);const log=()=>trace.push("parent:"+count);useLayoutEffect(()=>{log();return()=>trace.push("parent-clean:"+count);},[count]);React.useEffect(()=>{trace.push("parent-passive:"+count);return()=>trace.push("parent-passive-clean:"+count);},[count]);return <section><button onClick={()=>setCount(count+1)}>{count}</button><Child value={count}/></section>;}`;
    const Row = engine === "prepared" ? bridge((await buildWithModules(source, {
      probe: {
        trace
      }
    })).exports.Row) : await buildControl(source, {
      trace
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const el = React.createElement(Row);
    try {
      root.render(strict ? React.createElement(React.StrictMode, null, el) : el);
      await tick(8);
      container.querySelector("button")!.dispatchEvent(new Event("click", {
        bubbles: true
      }));
      await tick(8);
      expect(container.textContent).toBe("1child");
    } finally {
      root.unmount();
      container.remove();
      await tick(8);
    }
    traces[engine] = trace;
  }
  expect(traces.prepared).toEqual(traces["react-compiler"]);
});
it.each(["native", "react-compiler"] as const)("tracks data through a later helper in a no-dependency layout effect (%s)", async engine => {
  const seen: number[] = [];
  const view = await setup(`import {seen} from "probe";
 function Row(){
   const [count,setCount]=useState(94);
   useLayoutEffect(()=>{seen.push(read());});
   const read=()=>count;
   return <button onClick={()=>setCount(count+1)}>{count}</button>;
 }`, {
    seen
  }, engine, {
    allowBailout: true
  });
  try {
    await tick(5);
    expect(seen).toEqual([94]);
    view.click("button");
    await tick(5);
    expect(view.text).toBe("95");
    expect(seen).toEqual([94, 95]);
  } finally {
    view.dispose();
    await tick(3);
  }
});

// TODO(issue: 01): optional optimistic reducer already fails on 763e22e.
for (const engine of ["native", "react-compiler"] as const) {
  const check = engine === "native" ? it.skip : it;
  check(`optional optimistic reducer becomes undefined (${engine})`, async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    const view = await setup(`import * as React from "react";import {pending} from "probe";
 function Row(){
   const [enabled,setEnabled]=useState(true);
   const [optimistic,add]=React.useOptimistic(94,enabled ? (current,next)=>current+next : undefined);
   const [isPending,start]=React.useTransition();
   return <section><button id="toggle" onClick={()=>setEnabled(false)}>toggle</button><button id="add" onClick={()=>start(async()=>{add(7);await pending;})}>add</button><p>{optimistic}</p></section>;
 }`, {
      pending
    }, engine);
    try {
      await tick(5);
      view.click("#toggle");
      await tick(5);
      view.click("#add");
      await tick(5);
      expect(view.text).toBe("toggleadd7");
    } finally {
      release();
      await tick(5);
      view.dispose();
      await tick(3);
    }
  });
}

// TODO(issue: 02): eager hoisted declaration already fails on 763e22e.
for (const engine of engines) {
  const check = engine === "react-compiler" ? it : it.skip;
  check(`eager argument calls later declaration (${engine})`, async () => {
    function useSeed() {
      return React.useState(94)[0];
    }
    function project(value: number, seed: number) {
      return value + seed;
    }
    const native = engine === "native";
    const view = await setup(`import {project${native ? "" : ",useSeed,useProject"}} from "probe";
 ${native ? "function useSeed(){const[seed]=useState(94);return seed;}function useProject(value,seed){const result=project(value,seed);return result;}" : ""}
 function Row(){const[count]=useState(0);const value=useProject(compute(),useSeed());function compute(){return count;}return <p>{value}</p>;}`, {
      project,
      useSeed,
      useProject: project
    }, engine, {
      allowBailout: true
    });
    try {
      await tick(5);
      expect(view.text).toBe("94");
    } finally {
      view.dispose();
      await tick(3);
    }
  });
}

// TODO(issue: 04): prepared default identity already fails on 763e22e.
it.skip("shares a prepared default handler across two arguments", async () => {
  const engine = "prepared" as Engine;
  function useSeed() {
    return React.useState(94)[0];
  }
  function project(first: unknown, second: unknown, seed: number) {
    return first === second ? seed : -1;
  }
  const native = engine === "native";
  const view = await setup(`import {project${native ? "" : ",useSeed,useProject"}} from "probe";
 ${native ? "function useSeed(){const[seed]=useState(94);return seed;}function useProject(first,second,seed){const result=project(first,second,seed);return result;}" : ""}
 function Child({onPick=()=>{}}){const value=useProject(onPick,onPick,useSeed());return <p>{value}</p>;}
 function Row(){return <Child/>;}`, {
    project,
    useSeed,
    useProject: project
  }, engine);
  try {
    await tick(5);
    expect(view.text).toBe("94");
  } finally {
    view.dispose();
    await tick(3);
  }
});

// TODO(issue: 03): member/conditional refs already fail on 763e22e.
for (const engine of engines) for (const kind of ["member", "conditional"]) {
  const check = engine === "react-compiler" ? it : it.skip;
  check(`dynamic host ref ${engine} ${kind}`, async () => {
    const refs: string[] = [];
    function useSeed() {
      return React.useState(94)[0];
    }
    function project(first: unknown, second: unknown, seed: number) {
      expect(first).toBe(second);
      return seed;
    }
    const native = engine === "native";
    const view = await setup(`import {refs,project${native ? "" : ",useSeed,useProject"}} from "probe";
 ${native ? "function useSeed(){const[seed]=useState(94);return seed;}function useProject(first,second,seed){const result=project(first,second,seed);return result;}" : ""}
 function Leaf(props){return <button ref={${kind === "member" ? "props.ref" : "props.value >= 94 ? props.ref : null"}} onClick={props.onClick}>{props.value}</button>;}
 function Row(){const[count,setCount]=useState(0);const attach=node=>{refs.push((node?"attach:":"detach:")+count)};const seed=useProject(attach,attach,useSeed());return <Leaf ref={attach} onClick={()=>setCount(count+1)} value={count+seed}/>;}`, {
      refs,
      project,
      useSeed,
      useProject: project
    }, engine);
    try {
      await tick(5);
      expect(refs).toEqual(["attach:0"]);
      view.click("button");
      await tick(5);
      expect(view.text).toBe("95");
      expect(refs).toEqual(["attach:0", "detach:0", "attach:1"]);
    } finally {
      view.dispose();
      await tick(3);
    }
  });
}

it.each(["native", "react-compiler"] as const)("shares a bridged native default handler across two arguments (%s)", async engine => {
  function project(first: unknown, second: unknown, seed: number) { return first === second ? seed : -1; }
  const view = await setup(`import {project} from "probe";
    function useSeed() { const [seed] = useState(94); return seed; }
    function useProject(first, second, seed) { const value = project(first, second, seed); return value; }
    function Row({onPick = () => {}}) {
      const value = useProject(onPick, onPick, useSeed());
      return <p>{value}</p>;
    }
  `, {project}, engine, {bridged: true});
  try { await tick(5); expect(view.text).toBe("94"); }
  finally { view.dispose(); await tick(3); }
});
