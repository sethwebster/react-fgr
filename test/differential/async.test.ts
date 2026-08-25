import { describe, expect, it } from "vitest";
import { differential, type Engine } from "./engines.js";

/** A thenable that is already fulfilled, as `use()` sees a cached promise. */
const fulfilled = (value: unknown) => ({ status: "fulfilled", value, __fgr_status: "fulfilled", __fgr_value: value, then() {} });

const env = () => (globalThis as any).env;

/** Fresh per-run globals: a settled initial request and a gated next request. */
const withGate = () => {
  const gate = deferred<string>();
  return { env: { initial: fulfilled("one"), next: gate.promise, gate } };
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const SUSPENSE = `
  function Data({ request }) {
    const value = use(request);
    useLayoutEffect(() => { record("layout:setup:" + value); return () => record("layout:cleanup:" + value); }, [value]);
    useEffect(() => { record("passive:setup:" + value); return () => record("passive:cleanup:" + value); }, [value]);
    return <p id="data">{value}</p>;
  }
  function Counter() {
    const [count, setCount] = useState(0);
    return <button id="count" onClick={() => setCount(count + 1)}>{count}</button>;
  }
  function App() {
    const [request, setRequest] = useState(env.initial);
    const [isPending, startTransition] = useTransition();
    return (
      <div>
        <button id="urgent" onClick={() => setRequest(env.next)}>urgent</button>
        <button id="transition" onClick={() => startTransition(() => setRequest(env.next))}>transition</button>
        <span id="pending">{isPending ? "pending" : "idle"}</span>
        <Suspense fallback={<p id="wait">loading</p>}>
          <Counter />
          <Data request={request} />
        </Suspense>
      </div>
    );
  }
`;

describe("differential: Suspense after mount", () => {
  it("urgent re-suspension hides content in place, keeps state, and reveals with layout re-setup", async () => {
    const results = await differential(
      SUSPENSE,
      async (engine, trace) => {
        const mount = trace.take();
        await engine.click("#count");
        await engine.click("#count");
        const counter = engine.find("#count");
        await engine.click("#urgent");
        const hidden = {
          trace: trace.take(),
          fallback: engine.query("#wait")?.textContent ?? null,
          counterDisplay: engine.find("#count").style.display,
          dataDisplay: engine.find("#data").style.display,
          count: engine.find("#count").textContent,
        };
        await engine.click("#count");
        const whileHidden = engine.find("#count").textContent;
        await engine.act(() => env().gate.resolve("two"));
        const revealed = {
          trace: trace.take(),
          fallback: engine.query("#wait"),
          sameCounter: engine.find("#count") === counter,
          count: engine.find("#count").textContent,
          data: engine.find("#data").textContent,
          display: engine.find("#count").style.display,
        };
        return { mount, hidden, whileHidden, revealed };
      },
      { globals: withGate },
    );
    expect(results.fgr).toEqual(results.react);
    // A hidden tree's DOM is deferred until reveal in both engines.
    expect(results.react.whileHidden).toBe("2");
    const react = results.react;
    expect(react.hidden).toMatchObject({ fallback: "loading", counterDisplay: "none", dataDisplay: "none", count: "2" });
    expect(react.revealed).toMatchObject({ sameCounter: true, count: "3", data: "two", display: "" });
  });

  it("a Transition re-suspension keeps revealed content and reports pending", async () => {
    const results = await differential(
      SUSPENSE,
      async (engine, trace) => {
        trace.take();
        await engine.click("#transition");
        const during = { data: engine.find("#data").textContent, pending: engine.find("#pending").textContent, fallback: engine.query("#wait"), trace: trace.take() };
        await engine.act(() => env().gate.resolve("two"));
        const after = { data: engine.find("#data").textContent, pending: engine.find("#pending").textContent, trace: trace.take() };
        return { during, after };
      },
      { globals: withGate },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react.during).toMatchObject({ data: "one", pending: "pending", fallback: null });
    expect(results.react.after).toMatchObject({ data: "two", pending: "idle" });
  });

  it("initial suspension shows the fallback and commits nothing of the content", async () => {
    const results = await differential(
      SUSPENSE,
      async (engine, trace) => {
        const initial = { html: engine.html, trace: trace.take() };
        await engine.act(() => env().gate.resolve("one"));
        return { initial, revealed: { text: engine.find("#data").textContent, trace: trace.take() } };
      },
      {
        globals: () => {
          const gate = deferred<string>();
          return { env: { initial: gate.promise, next: null, gate } };
        },
      },
    );
    expect(results.fgr).toEqual(results.react);
  });
});

const ERRORS = `
  function Bomb({ mode }) {
    useLayoutEffect(() => { if (mode === "layout") throw new Error("layout-boom"); }, [mode]);
    useEffect(() => { if (mode === "passive") throw new Error("passive-boom"); }, [mode]);
    return <span id="bomb">{mode === "render" ? env.explode("render-boom") : mode}</span>;
  }
  function App() {
    const [mode, setMode] = useState("ok");
    return (
      <div>
        <button id="render" onClick={() => setMode("render")}>r</button>
        <button id="layout" onClick={() => setMode("layout")}>l</button>
        <button id="passive" onClick={() => setMode("passive")}>p</button>
        <ErrorBoundary fallback={<i id="failed">failed</i>} onError={(error) => record("caught:" + error.message)}>
          <Bomb mode={mode} />
        </ErrorBoundary>
        <span id="sibling">alive</span>
      </div>
    );
  }
`;

describe("differential: error boundaries", () => {
  for (const mode of ["render", "layout", "passive"]) {
    it(`a ${mode} failure reaches the nearest boundary and leaves siblings intact`, async () => {
      const results = await differential(
        ERRORS,
        async (engine, trace) => {
          trace.take();
          await engine.click(`#${mode}`);
          return { trace: trace.take(), failed: engine.query("#failed")?.textContent ?? null, sibling: engine.find("#sibling").textContent };
        },
        { globals: () => ({ env: { explode: (message: string) => { throw new Error(message); } } }) },
      );
      expect(results.fgr).toEqual(results.react);
      expect(results.react).toEqual({ trace: [`caught:${mode}-boom`], failed: "failed", sibling: "alive" });
    });
  }
});

const ACTIONS = `
  function Form() {
    const [isPending, startTransition] = useTransition();
    const [value, setValue] = useState("idle");
    return (
      <div>
        <button id="sync" onClick={() => startTransition(() => { throw new Error("sync-boom"); })}>sync</button>
        <button id="async" onClick={() => startTransition(async () => { await env.gate.promise; throw new Error("async-boom"); })}>async</button>
        <button id="ok" onClick={() => startTransition(async () => { await env.gate.promise; setValue("done"); })}>ok</button>
        <span id="pending">{isPending ? "pending" : "idle"}</span>
        <span id="value">{value}</span>
      </div>
    );
  }
  function App() {
    const [show, setShow] = useState(true);
    return (
      <div>
        <button id="hide" onClick={() => setShow(false)}>hide</button>
        <ErrorBoundary fallback={<i id="failed">failed</i>} onError={(error) => record("caught:" + error.message)}>
          {show ? <Form /> : <b id="gone">gone</b>}
        </ErrorBoundary>
      </div>
    );
  }
`;

describe("differential: async Actions", () => {
  const withActionGate = () => ({ env: { gate: deferred<void>() } });

  it("a synchronous throw inside an Action reaches the caller's error boundary", async () => {
    const results = await differential(
      ACTIONS,
      async (engine, trace) => {
        await engine.click("#sync");
        return { trace: trace.take(), failed: engine.query("#failed")?.textContent ?? null };
      },
      { globals: withActionGate },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ trace: ["caught:sync-boom"], failed: "failed" });
  });

  it("a rejection after await reaches the caller's error boundary and pending settles", async () => {
    const results = await differential(
      ACTIONS,
      async (engine, trace) => {
        await engine.click("#async");
        const during = engine.find("#pending").textContent;
        await engine.act(() => env().gate.resolve());
        return { during, trace: trace.take(), failed: engine.query("#failed")?.textContent ?? null, pending: engine.query("#pending") };
      },
      { globals: withActionGate },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ during: "pending", trace: ["caught:async-boom"], failed: "failed", pending: null });
  });

  it("an Action whose component unmounts before it settles publishes nothing", async () => {
    const results = await differential(
      ACTIONS,
      async (engine, trace) => {
        await engine.click("#ok");
        await engine.click("#hide");
        await engine.act(() => env().gate.resolve());
        return { trace: trace.take(), html: engine.html };
      },
      { globals: withActionGate },
    );
    expect(results.fgr).toEqual(results.react);
  });

  it("an Action that rejects after its component unmounts is dropped, as in React", async () => {
    const results = await differential(
      ACTIONS,
      async (engine, trace) => {
        await engine.click("#async");
        await engine.click("#hide");
        await engine.act(() => env().gate.resolve());
        return { trace: trace.take(), html: engine.html };
      },
      { globals: withActionGate },
    );
    expect(results.fgr).toEqual(results.react);
  });
});

const OVERLAP = `
  function Form() {
    const [isPending, startTransition] = useTransition();
    const [value, setValue] = useState("idle");
    return (
      <div>
        <button id="both" onClick={() => {
          startTransition(async () => { await env.a.promise; setValue("a"); });
          startTransition(async () => { await env.b.promise; throw new Error("b-boom"); });
        }}>both</button>
        <button id="nested" onClick={() => startTransition(async () => {
          await env.a.promise;
          startTransition(() => setValue("nested"));
        })}>nested</button>
        <span id="pending">{isPending ? "pending" : "idle"}</span>
        <span id="value">{value}</span>
      </div>
    );
  }
  function App() {
    return (
      <ErrorBoundary fallback={<i id="failed">failed</i>} onError={(error) => record("caught:" + error.message)}>
        <Form />
      </ErrorBoundary>
    );
  }
`;

describe("differential: overlapping and nested Actions", () => {
  const gates = () => ({ env: { a: deferred<void>(), b: deferred<void>() } });

  it("keeps pending until every overlapping Action settles; a rejecting sibling reaches the boundary", async () => {
    const results = await differential(
      OVERLAP,
      async (engine, trace) => {
        await engine.click("#both");
        const start = engine.find("#pending").textContent;
        await engine.act(() => env().a.resolve());
        const afterA = { pending: engine.find("#pending").textContent, value: engine.find("#value").textContent };
        await engine.act(() => env().b.resolve());
        return { start, afterA, trace: trace.take(), failed: engine.query("#failed")?.textContent ?? null };
      },
      { globals: gates },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ start: "pending", afterA: { pending: "pending", value: "a" }, trace: ["caught:b-boom"], failed: "failed" });
  });

  it("a nested startTransition after await publishes as a Transition and pending covers it", async () => {
    const results = await differential(
      OVERLAP,
      async (engine, trace) => {
        await engine.click("#nested");
        const start = engine.find("#pending").textContent;
        await engine.act(() => env().a.resolve());
        return { start, value: engine.find("#value").textContent, pending: engine.find("#pending").textContent, trace: trace.take() };
      },
      { globals: gates },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ start: "pending", value: "nested", pending: "idle", trace: [] });
  });
});

const THROWING_CLEANUPS = `
  function Bomb() {
    const mode = env.mode;
    useLayoutEffect(() => () => { if (mode === "layout-cleanup") throw new Error("layout-cleanup-boom"); }, [mode]);
    useEffect(() => () => { if (mode === "passive-cleanup") throw new Error("passive-cleanup-boom"); }, [mode]);
    const ref = useCallback((el) => { if (el && mode === "ref") throw new Error("ref-boom"); }, [mode]);
    return <span id="bomb" ref={ref}>{mode}</span>;
  }
  function App() {
    const [on, setOn] = useState(true);
    return (
      <div>
        <button id="off" onClick={() => setOn(false)}>off</button>
        <ErrorBoundary fallback={<i id="failed">failed</i>} onError={(error) => record("caught:" + error.message)}>
          {on ? <Bomb /> : <b id="gone">gone</b>}
        </ErrorBoundary>
        <span id="sibling">alive</span>
      </div>
    );
  }
`;

describe("differential: throwing cleanups and refs", () => {
  for (const mode of ["layout-cleanup", "passive-cleanup"]) {
    it(`a ${mode} failure during deletion reaches the boundary`, async () => {
      const results = await differential(
        THROWING_CLEANUPS,
        async (engine, trace) => {
          trace.take();
          await engine.click("#off");
          return { trace: trace.take(), failed: engine.query("#failed")?.textContent ?? null, sibling: engine.find("#sibling").textContent };
        },
        { globals: () => ({ env: { mode } }), compat: { Bomb: ["useCallback-identity"] } },
      );
      expect(results.fgr).toEqual(results.react);
      expect(results.react).toEqual({ trace: [`caught:${mode}-boom`], failed: "failed", sibling: "alive" });
    });
  }

  it("a ref callback that throws at mount reaches the boundary", async () => {
    const results = await differential(
      THROWING_CLEANUPS,
      async (engine, trace) => ({ trace: trace.take(), failed: engine.query("#failed")?.textContent ?? null, sibling: engine.find("#sibling").textContent }),
      { globals: () => ({ env: { mode: "ref" } }), compat: { Bomb: ["useCallback-identity"] } },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ trace: ["caught:ref-boom"], failed: "failed", sibling: "alive" });
  });
});

const ENTANGLED = `
  function App() {
    const [value, setValue] = useState("idle");
    const [isPending, startTransition] = useTransition();
    return (
      <div>
        <button id="go" onClick={() => startTransition(async () => { setValue("sync"); await env.gate.promise; setValue("done"); })}>go</button>
        <span id="value">{value}</span>
        <span id="pending">{isPending ? "pending" : "idle"}</span>
      </div>
    );
  }
`;

describe("differential: async Action entanglement", () => {
  it("a write before await is held until the Action settles", async () => {
    const results = await differential(
      ENTANGLED,
      async (engine) => {
        await engine.click("#go");
        const during = { value: engine.find("#value").textContent, pending: engine.find("#pending").textContent };
        await engine.act(() => env().gate.resolve());
        return { during, after: { value: engine.find("#value").textContent, pending: engine.find("#pending").textContent } };
      },
      { globals: () => ({ env: { gate: deferred<void>() } }) },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ during: { value: "idle", pending: "pending" }, after: { value: "done", pending: "idle" } });
  });
});
