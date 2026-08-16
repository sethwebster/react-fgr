import { describe, expect, it, vi } from "vitest";
import { build, measure, mount, tick } from "./harness.js";
import { holdFlush, stats } from "../src/runtime/index.js";

/**
 * React's semantics implemented natively on the graph — no React involved.
 * Every hook and construct here compiles to `native` and runs without a
 * single component re-render.
 */

describe("useReducer", () => {
  it("folds actions through the reducer", () => {
    const { exports, report } = build(`
      function counterReducer(state, action) {
        switch (action.type) {
          case "inc": return { count: state.count + action.by };
          case "reset": return { count: 0 };
          default: return state;
        }
      }
      function Counter() {
        const [state, dispatch] = useReducer(counterReducer, { count: 0 });
        return (
          <div>
            <button id="inc" onClick={() => dispatch({ type: "inc", by: 2 })}>+</button>
            <button id="reset" onClick={() => dispatch({ type: "reset" })}>0</button>
            <p>{state.count}</p>
          </div>
        );
      }
    `);
    expect(report).toEqual([{ name: "Counter", kind: "component", mode: "native" }]);
    const view = mount(exports.Counter);
    view.click("#inc");
    view.click("#inc");
    expect(view.find("p").textContent).toBe("4");
    view.click("#reset");
    expect(view.find("p").textContent).toBe("0");
    view.dispose();
  });

  it("supports lazy initialization", () => {
    const { exports } = build(`
      function Init() {
        const [state] = useReducer((s) => s, 5, (n) => n * 10);
        return <p>{state}</p>;
      }
    `);
    const view = mount(exports.Init);
    expect(view.text).toBe("50");
    view.dispose();
  });

  it("works through the React namespace", () => {
    const { exports, report } = build(`
      function Counter() {
        const [n, dispatch] = React.useReducer((x) => x + 1, 0);
        return <button onClick={() => dispatch()}>{n}</button>;
      }
    `);
    expect(report[0].mode).toBe("native");
    const view = mount(exports.Counter);
    view.click("button");
    expect(view.text).toBe("1");
    view.dispose();
  });
});

describe("context", () => {
  const source = `
    const ThemeContext = createContext("light");
    function Reader() {
      const theme = useContext(ThemeContext);
      return <p id="reader">{theme}</p>;
    }
    function Deep() {
      return <section><Reader /></section>;
    }
    function App() {
      const [theme, setTheme] = useState("dark");
      return (
        <div>
          <button onClick={() => setTheme("solar")}>switch</button>
          <ThemeContext.Provider value={theme}>
            <Deep />
          </ThemeContext.Provider>
          <Reader />
        </div>
      );
    }
  `;

  it("provides through intermediate components and defaults outside", () => {
    const { exports, report } = build(source);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App);
    const readers = [...view.container.querySelectorAll("#reader")];
    expect(readers.map((reader) => reader.textContent)).toEqual(["dark", "light"]);
    view.dispose();
  });

  it("updates consumers fine-grained when the value changes", () => {
    const { exports } = build(source);
    const view = mount(exports.App);
    const inner = view.find("section #reader");
    view.click("button");
    // Same DOM node: the update reached the text binding, nothing re-rendered.
    expect(view.find("section #reader")).toBe(inner);
    expect(inner.textContent).toBe("solar");
    view.dispose();
  });

  it("resolves the nearest provider", () => {
    const { exports } = build(`
      const Ctx = createContext(0);
      function Show() {
        const value = useContext(Ctx);
        return <em>{value}</em>;
      }
      function App() {
        return (
          <Ctx.Provider value={1}>
            <Show />
            <Ctx.Provider value={2}>
              <Show />
            </Ctx.Provider>
          </Ctx.Provider>
        );
      }
    `);
    const view = mount(exports.App);
    expect([...view.container.querySelectorAll("em")].map((el) => el.textContent)).toEqual(["1", "2"]);
    view.dispose();
  });
});

describe("useSyncExternalStore", () => {
  it("subscribes and tracks the external value", () => {
    let current = 1;
    const listeners = new Set<() => void>();
    (globalThis as any).store = {
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      read: () => current,
      write(next: number) {
        current = next;
        listeners.forEach((listener) => listener());
      },
    };
    const { exports, report } = build(`
      function Price() {
        const value = useSyncExternalStore(store.subscribe, store.read);
        return <p>{value * 2}</p>;
      }
    `);
    expect(report[0].mode).toBe("native");
    const baselineComputations = stats.liveComputations;
    const view = mount(exports.Price);
    // One render slot and one text sink; subscribing itself needs no zero-source effect.
    expect(stats.liveComputations).toBe(baselineComputations + 2);
    expect(view.text).toBe("2");
    (globalThis as any).store.write(21);
    expect(view.text).toBe("42");
    view.dispose();
    expect(listeners.size).toBe(0);
    expect(stats.liveComputations).toBe(baselineComputations);
  });

  it("does not re-run consumers of unchanged fields from a whole-object snapshot", () => {
    let snapshot = { phase: "idle", muted: false };
    const listeners = new Set<() => void>();
    (globalThis as any).snapshotStore = {
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      read: () => snapshot,
      toggleMuted() {
        snapshot = { ...snapshot, muted: !snapshot.muted };
        listeners.forEach((listener) => listener());
      },
    };

    const producer = build(`
      function useOracle() {
        const state = useSyncExternalStore(snapshotStore.subscribe, snapshotStore.read);
        return { phase: state.phase, muted: state.muted };
      }
    `);
    (globalThis as any).useOracle = producer.exports.useOracle;
    const { exports, report } = build(
      `
      import { useOracle } from "./useOracle";
      function Overlay() {
        const { phase, muted } = useOracle();
        return (
          <div>
            <output id="phase">{phase}</output>
            <button onClick={() => snapshotStore.toggleMuted()}>{muted ? "SOUND OFF" : "SOUND ON"}</button>
          </div>
        );
      }
      `,
      { manifests: { "./useOracle": producer.manifest } },
    );
    expect(producer.report.every((unit) => unit.mode === "native")).toBe(true);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);

    const baselineComputations = stats.liveComputations;
    const view = mount(exports.Overlay);
    expect(view.find("#phase").textContent).toBe("idle");
    expect(view.find("button").textContent).toBe("SOUND ON");

    const { effects } = measure(() => view.click("button"));
    expect(view.find("#phase").textContent).toBe("idle");
    expect(view.find("button").textContent).toBe("SOUND OFF");
    expect(effects).toBe(1);

    view.dispose();
    expect(listeners.size).toBe(0);
    expect(stats.liveComputations).toBe(baselineComputations);
    delete (globalThis as any).useOracle;
    delete (globalThis as any).snapshotStore;
  });
});

describe("useTransition and useDeferredValue", () => {
  it("invokes a Transition Action immediately while staging its state commit", async () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);

    const { exports } = build(`
      function Search() {
        const [slow, setSlow] = useState("idle");
        const [urgent, setUrgent] = useState("idle");
        const [isPending, startTransition] = useTransition();
        const run = () => {
          startTransition(() => {
            record("action");
            setSlow("slow");
          });
          record("after");
          setUrgent("urgent");
        };
        return <button onClick={run}>{urgent}:{slow}:{isPending ? "pending" : "settled"}</button>;
      }
    `);

    const view = mount(exports.Search);
    view.click("button");
    expect(seen).toEqual(["action", "after"]);
    expect(view.text).toBe("urgent:idle:pending");

    await tick();
    expect(view.text).toBe("urgent:slow:settled");
    view.dispose();
  });

  it("keeps a React 19 transition pending until its async Action settles", async () => {
    let release!: () => void;
    (globalThis as any).transitionGate = new Promise<void>((resolve) => (release = resolve));

    const { exports } = build(`
      function Search() {
        const [result, setResult] = useState("idle");
        const [isPending, startTransition] = useTransition();
        const run = () => startTransition(async () => {
          await transitionGate;
          setResult("done");
        });
        return <button onClick={run}>{isPending ? "pending" : result}</button>;
      }
    `);

    const view = mount(exports.Search);
    view.click("button");
    expect(view.text).toBe("pending");
    await tick();
    expect(view.text).toBe("pending");

    release();
    await tick();
    expect(view.text).toBe("done");
    view.dispose();
  });

  it("keeps pending true until every overlapping async Action settles", async () => {
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    (globalThis as any).firstTransitionGate = new Promise<void>((resolve) => (releaseFirst = resolve));
    (globalThis as any).secondTransitionGate = new Promise<void>((resolve) => (releaseSecond = resolve));

    const { exports } = build(`
      function Search() {
        const [isPending, startTransition] = useTransition();
        const run = () => {
          startTransition(async () => { await firstTransitionGate; });
          startTransition(async () => { await secondTransitionGate; });
        };
        return <button onClick={run}>{isPending ? "pending" : "settled"}</button>;
      }
    `);

    const view = mount(exports.Search);
    view.click("button");
    expect(view.text).toBe("pending");

    releaseFirst();
    await tick();
    expect(view.text).toBe("pending");

    releaseSecond();
    await tick();
    expect(view.text).toBe("settled");
    view.dispose();
  });

  it("flags pending and applies the update after the transition", async () => {
    const { exports } = build(`
      function Search() {
        const [query, setQuery] = useState("");
        const [isPending, startTransition] = useTransition();
        const start = () => startTransition(() => setQuery("done"));
        return (
          <div>
            <button onClick={start}>go</button>
            <p id="state">{isPending ? "pending" : query}</p>
          </div>
        );
      }
    `);
    const view = mount(exports.Search);
    view.click("button");
    expect(view.find("#state").textContent).toBe("pending");
    await tick();
    expect(view.find("#state").textContent).toBe("done");
    view.dispose();
  });

  it("defers a value by a beat", async () => {
    const { exports } = build(`
      function Trail() {
        const [n, setN] = useState(0);
        const deferred = useDeferredValue(n);
        return <button onClick={() => setN(n + 1)}>{n}:{deferred}</button>;
      }
    `);
    const view = mount(exports.Trail);
    view.click("button");
    expect(view.text).toBe("1:0");
    await tick();
    expect(view.text).toBe("1:1");
    view.dispose();
  });
});

describe("useId and useImperativeHandle", () => {
  it("issues stable unique ids", () => {
    const { exports } = build(`
      function Field() {
        const id = useId();
        return <div><label for={id}>name</label><input id={id} /></div>;
      }
      function Form() {
        return <form><Field /><Field /></form>;
      }
    `);
    const view = mount(exports.Form);
    const labels = [...view.container.querySelectorAll("label")];
    const inputs = [...view.container.querySelectorAll("input")];
    expect(labels[0].getAttribute("for")).toBe(inputs[0].id);
    expect(labels[1].getAttribute("for")).toBe(inputs[1].id);
    expect(inputs[0].id).not.toBe(inputs[1].id);
    view.dispose();
  });

  it("exposes an imperative api on a passed ref", () => {
    const { exports, report } = build(`
      function Field({ handle }) {
        const [value, setValue] = useState("");
        useImperativeHandle(handle, () => ({ clear: () => setValue(""), fill: () => setValue("full") }));
        return <p>{value}</p>;
      }
      function App({ handle }) {
        return <Field handle={handle} />;
      }
    `);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const handle: { current: any } = { current: null };
    const view = mount(exports.App, { handle: () => handle });
    handle.current.fill();
    expect(view.text).toBe("full");
    handle.current.clear();
    expect(view.text).toBe("");
    view.dispose();
    expect(handle.current).toBeNull();
  });
});

describe("Suspense", () => {
  it("keeps revealed content visible when a deferred value re-suspends it", async () => {
    let resolve!: (value: string) => void;
    (globalThis as any).initialThenable = {
      __fgr_status: "fulfilled",
      __fgr_value: "one",
      then() {},
    };
    (globalThis as any).nextThenable = new Promise<string>((done) => (resolve = done));

    const { exports } = build(`
      function Data({ request }) {
        const value = use(request);
        return <p id="data">{value}</p>;
      }

      function App() {
        const [request, setRequest] = useState(initialThenable);
        const deferredRequest = useDeferredValue(request);
        return (
          <div>
            <button onClick={() => setRequest(nextThenable)}>next</button>
            <Suspense fallback={<p id="wait">loading</p>}>
              <Data request={deferredRequest} />
            </Suspense>
          </div>
        );
      }
    `);

    const view = mount(exports.App);
    view.click("button");
    expect(view.find("#data").textContent).toBe("one");

    await tick();
    expect(view.container.querySelector("#wait")).toBeNull();
    expect(view.find("#data").textContent).toBe("one");

    resolve("two");
    await tick();
    expect(view.find("#data").textContent).toBe("two");
    view.dispose();
  });

  it("keeps revealed content visible when a Transition re-suspends it", async () => {
    let resolve!: (value: string) => void;
    (globalThis as any).initialThenable = {
      __fgr_status: "fulfilled",
      __fgr_value: "one",
      then() {},
    };
    (globalThis as any).nextThenable = new Promise<string>((done) => (resolve = done));

    const { exports } = build(`
      function Data({ request }) {
        const value = use(request);
        return <p id="data">{value}</p>;
      }

      function App() {
        const [request, setRequest] = useState(initialThenable);
        const [isPending, startTransition] = useTransition();
        return (
          <div>
            <button onClick={() => startTransition(() => setRequest(nextThenable))}>
              {isPending ? "pending" : "next"}
            </button>
            <Suspense fallback={<p id="wait">loading</p>}>
              <Data request={request} />
            </Suspense>
          </div>
        );
      }
    `);

    const view = mount(exports.App);
    view.click("button");
    expect(view.find("#data").textContent).toBe("one");
    expect(view.find("button").textContent).toBe("pending");
    await tick();
    expect(view.container.querySelector("#wait")).toBeNull();
    expect(view.find("#data").textContent).toBe("one");
    expect(view.find("button").textContent).toBe("pending");

    resolve("two");
    await tick();
    expect(view.find("#data").textContent).toBe("two");
    expect(view.find("button").textContent).toBe("next");
    view.dispose();
  });

  it("preserves Transition identity while an external renderer holds the flush", async () => {
    let resolve!: (value: string) => void;
    (globalThis as any).initialThenable = {
      __fgr_status: "fulfilled",
      __fgr_value: "one",
      then() {},
    };
    (globalThis as any).nextThenable = new Promise<string>((done) => (resolve = done));

    const { exports } = build(`
      function Data({ request }) {
        const value = use(request);
        return <p id="data">{value}</p>;
      }

      function App() {
        const [request, setRequest] = useState(initialThenable);
        const [isPending, startTransition] = useTransition();
        return (
          <div>
            <button onClick={() => startTransition(() => setRequest(nextThenable))}>
              {isPending ? "pending" : "next"}
            </button>
            <Suspense fallback={<p id="wait">loading</p>}>
              <Data request={request} />
            </Suspense>
          </div>
        );
      }
    `);

    const view = mount(exports.App);
    const releaseFlush = holdFlush();
    view.click("button");
    await tick();
    releaseFlush();

    expect(view.container.querySelector("#wait")).toBeNull();
    expect(view.find("#data").textContent).toBe("one");
    expect(view.find("button").textContent).toBe("pending");

    resolve("two");
    await tick();
    expect(view.find("#data").textContent).toBe("two");
    expect(view.find("button").textContent).toBe("next");
    view.dispose();
  });

  it("lets an urgent update override held Transition work", async () => {
    let resolveTransition!: (value: string) => void;
    let resolveUrgent!: (value: string) => void;
    (globalThis as any).initialThenable = {
      __fgr_status: "fulfilled",
      __fgr_value: "one",
      then() {},
    };
    (globalThis as any).transitionThenable = new Promise<string>((done) => (resolveTransition = done));
    (globalThis as any).urgentThenable = new Promise<string>((done) => (resolveUrgent = done));

    const { exports } = build(`
      function Data({ request }) {
        const value = use(request);
        return <p id="data">{value}</p>;
      }

      function App() {
        const [request, setRequest] = useState(initialThenable);
        const [, startTransition] = useTransition();
        return (
          <div>
            <button id="transition" onClick={() => startTransition(() => setRequest(transitionThenable))}>
              transition
            </button>
            <button id="urgent" onClick={() => setRequest(urgentThenable)}>urgent</button>
            <Suspense fallback={<p id="wait">loading</p>}>
              <Data request={request} />
            </Suspense>
          </div>
        );
      }
    `);

    const view = mount(exports.App);
    const releaseFlush = holdFlush();
    view.click("#transition");
    await tick();
    view.click("#urgent");
    releaseFlush();

    expect(view.container.querySelector("#data")).toBeNull();
    expect(view.find("#wait").textContent).toBe("loading");

    resolveUrgent("urgent");
    resolveTransition("transition");
    await tick();
    expect(view.find("#data").textContent).toBe("urgent");
    view.dispose();
  });

  it("re-suspends and retries when a derived use() reads a new promise after mount", async () => {
    let resolve!: (value: string) => void;
    (globalThis as any).initialThenable = {
      __fgr_status: "fulfilled",
      __fgr_value: "one",
      then() {},
    };
    (globalThis as any).nextThenable = new Promise<string>((done) => (resolve = done));

    const { exports, report } = build(`
      function Data({ request }) {
        const value = use(request);
        return <p id="data">{value}</p>;
      }

      function App() {
        const [request, setRequest] = useState(initialThenable);
        return (
          <Suspense fallback={<p id="wait">loading</p>}>
            <div>
              <button onClick={() => setRequest(nextThenable)}>next</button>
              <Data request={request} />
            </div>
          </Suspense>
        );
      }
    `);

    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App);
    expect(view.find("#data").textContent).toBe("one");

    view.click("button");
    expect(view.container.querySelector("#data")).toBeNull();
    expect(view.find("#wait").textContent).toBe("loading");

    resolve("two");
    await tick();
    expect(view.container.querySelector("#wait")).toBeNull();
    expect(view.find("#data").textContent).toBe("two");
    view.dispose();
  });

  it("cleans up and recreates layout effects when revealed content hides and returns", async () => {
    const seen: string[] = [];
    let resolve!: (value: string) => void;
    (globalThis as any).record = (value: string) => seen.push(value);
    (globalThis as any).initialThenable = {
      __fgr_status: "fulfilled",
      __fgr_value: "one",
      then() {},
    };
    (globalThis as any).nextThenable = new Promise<string>((done) => (resolve = done));

    const { exports } = build(`
      function Data({ request }) {
        const value = use(request);
        useLayoutEffect(() => {
          record("setup:" + value);
          return () => record("cleanup:" + value);
        }, []);
        return <p id="data">{value}</p>;
      }

      function App() {
        const [request, setRequest] = useState(initialThenable);
        return (
          <Suspense fallback={<p id="wait">loading</p>}>
            <button onClick={() => setRequest(nextThenable)}>next</button>
            <Data request={request} />
          </Suspense>
        );
      }
    `);

    const view = mount(exports.App);
    expect(seen).toEqual(["setup:one"]);

    view.click("button");
    expect(view.find("#wait").textContent).toBe("loading");
    expect(seen).toEqual(["setup:one", "cleanup:one"]);

    resolve("two");
    await tick();
    expect(view.find("#data").textContent).toBe("two");
    expect(seen).toEqual(["setup:one", "cleanup:one", "setup:two"]);
    view.dispose();
  });

  it("shows the fallback until use() resolves, then the content", async () => {
    let resolve!: (value: string) => void;
    (globalThis as any).pending = new Promise<string>((r) => (resolve = r));
    const { exports, report } = build(`
      function Data() {
        const value = use(pending);
        return <p id="data">{value}</p>;
      }
      function App() {
        return (
          <Suspense fallback={<p id="wait">loading</p>}>
            <Data />
          </Suspense>
        );
      }
    `);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App);
    expect(view.find("#wait").textContent).toBe("loading");
    expect(view.container.querySelector("#data")).toBeNull();

    resolve("arrived");
    await tick();
    expect(view.container.querySelector("#wait")).toBeNull();
    expect(view.find("#data").textContent).toBe("arrived");
    view.dispose();
  });

  it("suspends on a lazy component", async () => {
    let load!: (mod: any) => void;
    (globalThis as any).loader = () => new Promise((r) => (load = r));
    const { exports } = build(`
      const Widget = lazy(loader);
      function App() {
        return <Suspense fallback={<p>...</p>}><Widget label="here" /></Suspense>;
      }
    `);
    const view = mount(exports.App);
    expect(view.text).toBe("...");

    // The loaded module is itself compiled: it receives accessor props.
    load({ default: (props: any) => {
      const el = document.createElement("b");
      el.textContent = props.label();
      return el;
    }});
    await tick();
    expect(view.find("b").textContent).toBe("here");
    view.dispose();
  });
});

describe("ErrorBoundary", () => {
  it("catches a setup-time throw and shows the fallback", () => {
    (globalThis as any).boom = () => {
      throw new Error("broken render");
    };
    const onError = vi.fn();
    const { exports, report } = build(`
      function Broken() {
        const value = boom();
        return <p>{value}</p>;
      }
      function App({ onError }) {
        return (
          <ErrorBoundary fallback={<p id="fb">something failed</p>} onError={onError}>
            <Broken />
          </ErrorBoundary>
        );
      }
    `);
    expect(report.every((unit) => unit.mode === "native")).toBe(true);
    const view = mount(exports.App, { onError });
    expect(view.find("#fb").textContent).toBe("something failed");
    expect(onError).toHaveBeenCalledOnce();
    view.dispose();
  });

  it("catches an error thrown later by an effect in the subtree", () => {
    const { exports } = build(`
      function Fuse({ armed }) {
        useEffect(() => {
          if (armed) throw new Error("late failure");
        });
        return <p id="alive">ok</p>;
      }
      function App() {
        const [armed, setArmed] = useState(false);
        return (
          <div>
            <button onClick={() => setArmed(true)}>arm</button>
            <ErrorBoundary fallback={<p id="fb">contained</p>}>
              <Fuse armed={armed} />
            </ErrorBoundary>
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    expect(view.find("#alive").textContent).toBe("ok");
    view.click("button");
    expect(view.container.querySelector("#alive")).toBeNull();
    expect(view.find("#fb").textContent).toBe("contained");
    view.dispose();
  });
});

describe("Portal", () => {
  it("renders children into a foreign parent and cleans up", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    (globalThis as any).portalTarget = target;
    const { exports } = build(`
      function App() {
        const [n, setN] = useState(0);
        return (
          <div>
            <button onClick={() => setN(n + 1)}>+</button>
            <Portal target={portalTarget}><b id="out">{n}</b></Portal>
          </div>
        );
      }
    `);
    const view = mount(exports.App);
    // The content is in the portal target, not in the component's own tree.
    expect(view.container.querySelector("#out")).toBeNull();
    expect(target.querySelector("#out")!.textContent).toBe("0");

    view.click("button");
    expect(target.querySelector("#out")!.textContent).toBe("1");

    view.dispose();
    expect(target.querySelector("#out")).toBeNull();
    target.remove();
  });
});

describe("memo", () => {
  it("unwraps to the component itself", () => {
    const { exports, report } = build(`
      const Label = memo(({ text }) => <span>{text}</span>);
      function App() {
        const [text, setText] = useState("a");
        return <div><button onClick={() => setText("b")}>x</button><Label text={text} /></div>;
      }
    `);
    expect(report.map((unit) => `${unit.name}:${unit.mode}`)).toEqual(["Label:native", "App:native"]);
    const view = mount(exports.App);
    expect(view.find("span").textContent).toBe("a");
    view.click("button");
    expect(view.find("span").textContent).toBe("b");
    view.dispose();
  });
});

describe("handler batching", () => {
  it("effects observe only the final state of a handler, as in React", () => {
    const seen: string[] = [];
    (globalThis as any).record = (value: string) => seen.push(value);
    const { exports } = build(`
      function Pair() {
        const [a, setA] = useState(0);
        const [b, setB] = useState(0);
        useEffect(() => { record(a + "," + b); });
        const both = () => { setA(1); setB(1); };
        return <button onClick={both}>go</button>;
      }
    `);
    const view = mount(exports.Pair);
    view.click("button");
    // No intermediate "1,0": the handler is one atomic update.
    expect(seen).toEqual(["0,0", "1,1"]);
    view.dispose();
  });
});

describe("soundness", () => {
  it("errors on a component reference it cannot resolve", () => {
    const { diagnostics, report } = build(`
      function App() {
        return <SomethingUndeclared />;
      }
    `);
    expect(report[0].mode).toBe("bailout");
    expect(diagnostics.map((d) => d.code)).toContain("unknown-component");
  });

  it("islands a component imported from an uncompiled package", () => {
    const { code, diagnostics, report } = build(`
      import { FancyButton } from "some-react-library";
      function App() {
        const [n, setN] = useState(0);
        return <FancyButton count={n} onPress={() => setN(n + 1)} />;
      }
    `);
    expect(report[0].mode).toBe("compat");
    expect(diagnostics.map((d) => d.code)).toContain("foreign-component");
    expect(code).toContain("island(FancyButton");
  });

  it("trusts relative imports as compiled by the same pipeline", () => {
    const { diagnostics, code } = build(`
      import { Card } from "./card";
      function App() {
        return <Card title="hi" />;
      }
    `);
    expect(diagnostics.filter((d) => d.severity !== "info")).toEqual([]);
    expect(code).toContain("Card({");
  });

  it("runs a local class component as an island", () => {
    const { diagnostics, report } = build(`
      class Legacy extends React.Component {
        render() {
          return <p>old</p>;
        }
      }
      function App() {
        return <div><Legacy /></div>;
      }
    `);
    expect(report).toEqual([{ name: "App", kind: "component", mode: "native" }]);
    expect(diagnostics.map((d) => d.code)).toContain("class-island");
  });

  it("rejects JSX in arbitrary expression positions instead of emitting it raw", () => {
    const { diagnostics, code } = build(`
      function App() {
        const el = <div>loose</div>;
        return <div>{el}</div>;
      }
    `);
    expect(diagnostics.map((d) => d.code)).toContain("jsx-expression");
    expect(code).not.toContain("<div>loose</div>");
  });

  it("warns when a ref is read in the view", () => {
    const { diagnostics, report } = build(`
      function App() {
        const box = useRef(0);
        const [n, setN] = useState(0);
        return <button onClick={() => { box.current++; setN(n + 1); }}>{n}:{box.current}</button>;
      }
    `);
    expect(diagnostics.map((d) => d.code)).toContain("ref-in-view");
    expect(report[0].mode).toBe("compat");
  });
});
