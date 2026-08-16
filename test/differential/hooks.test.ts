import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

const env = () => (globalThis as any).env;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const LAZY_STATE = `
  function init() { record("init"); return 42; }
  function App() {
    const [named, setNamed] = useState(init);
    const [expression] = useState(function () { record("expression"); return named + 1; });
    const [greet] = useState(env.makeGreeter);
    const [plain] = useState(env.plain);
    return (
      <div>
        <button id="inc" onClick={() => setNamed(named + 1)}>inc</button>
        <span id="named">{named}</span>
        <span id="expression">{expression}</span>
        <span id="greet">{typeof greet}</span>
        <span id="plain">{plain}</span>
      </div>
    );
  }
`;

describe("differential: lazy useState initializers", () => {
  it("calls every function-valued initializer once and stores plain values as is", async () => {
    const results = await differential(
      LAZY_STATE,
      async (engine, trace) => {
        const mount = { trace: trace.take(), text: engine.text };
        await engine.click("#inc");
        await engine.click("#inc");
        return { mount, after: { trace: trace.take(), named: engine.find("#named").textContent } };
      },
      {
        globals: () => ({
          env: {
            makeGreeter: () => {
              (globalThis as any).record("make");
              return (name: string) => `hi ${name}`;
            },
            plain: "value",
          },
        }),
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({
      mount: { trace: ["init", "expression", "make"], text: "inc4243functionvalue" },
      after: { trace: [], named: "44" },
    });
  });
});

const EFFECT_EVENT = `
  function App() {
    const [count, setCount] = useState(0);
    const [label, setLabel] = useState("n");
    const onTick = useEffectEvent((source) => record(source + ":" + label + "=" + count));
    useEffect(() => {
      record("subscribe");
      const stop = env.every(() => onTick("tick"));
      return () => { record("unsubscribe"); stop(); };
    }, []);
    return (
      <div>
        <button id="inc" onClick={() => setCount(count + 1)}>{count}</button>
        <button id="label" onClick={() => setLabel("m")}>label</button>
      </div>
    );
  }
`;

describe("differential: useEffectEvent", () => {
  it("reads the latest state from a mount-only Effect without re-subscribing", async () => {
    const results = await differential(
      EFFECT_EVENT,
      async (engine, trace) => {
        const mount = trace.take();
        await engine.act(() => env().fire());
        await engine.click("#inc");
        await engine.click("#inc");
        await engine.act(() => env().fire());
        await engine.click("#label");
        await engine.act(() => env().fire());
        const during = trace.take();
        await engine.unmount();
        return { mount, during, unmounted: trace.take() };
      },
      {
        globals: () => {
          const listeners = new Set<() => void>();
          return {
            env: {
              every: (fn: () => void) => {
                listeners.add(fn);
                return () => listeners.delete(fn);
              },
              fire: () => listeners.forEach((fn) => fn()),
            },
          };
        },
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({
      mount: ["subscribe"],
      during: ["tick:n=0", "tick:n=2", "tick:m=2"],
      unmounted: ["unsubscribe"],
    });
  });
});

const OPTIMISTIC = `
  function App() {
    const [messages, setMessages] = useState(["a"]);
    const [optimistic, addOptimistic] = useOptimistic(messages, (current, text) => [...current, text + "?"]);
    const [isPending, startTransition] = useTransition();
    const view = optimistic.join(",");
    useEffect(() => { record("view:" + view + "|" + (isPending ? "pending" : "idle")); }, [view, isPending]);
    const send = (text) => startTransition(async () => {
      addOptimistic(text);
      try {
        const saved = await env.gate.promise;
        setMessages((current) => [...current, saved]);
      } catch (error) {
        record("failed:" + error.message);
      }
    });
    return (
      <div>
        <button id="send" onClick={() => send("b")}>send</button>
        <span id="view">{view}</span>
        <span id="pending">{isPending ? "pending" : "idle"}</span>
      </div>
    );
  }
`;

describe("differential: useOptimistic", () => {
  const withGate = () => ({ env: { gate: deferred<string>() } });

  it("shows the optimistic value while the Action is pending and settles on the committed state", async () => {
    const results = await differential(
      OPTIMISTIC,
      async (engine, trace) => {
        const mount = trace.take();
        await engine.click("#send");
        const during = { view: engine.find("#view").textContent, pending: engine.find("#pending").textContent };
        await engine.act(() => env().gate.resolve("b"));
        return { mount, during, after: { view: engine.find("#view").textContent, pending: engine.find("#pending").textContent }, trace: trace.take() };
      },
      { globals: withGate },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toMatchObject({
      mount: ["view:a|idle"],
      during: { view: "a,b?", pending: "pending" },
      after: { view: "a,b", pending: "idle" },
    });
    expect(results.react.trace.at(-1)).toBe("view:a,b|idle");
  });

  it("reverts the optimistic value when the Action fails without committing", async () => {
    const results = await differential(
      OPTIMISTIC,
      async (engine, trace) => {
        trace.take();
        await engine.click("#send");
        const during = engine.find("#view").textContent;
        await engine.act(() => env().gate.reject(new Error("offline")));
        return { during, after: { view: engine.find("#view").textContent, pending: engine.find("#pending").textContent }, trace: trace.take() };
      },
      { globals: withGate },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({
      during: "a,b?",
      after: { view: "a", pending: "idle" },
      trace: ["view:a,b?|pending", "failed:offline", "view:a|idle"],
    });
  });
});

const ACTION_STATE = `
  function Form() {
    const [total, dispatch, isPending] = useActionState(async (previous, amount) => {
      record("action:" + previous + "+" + amount);
      if (amount === "boom") throw new Error("boom");
      await env.gate(amount).promise;
      return previous + amount;
    }, 0);
    const [, startTransition] = useTransition();
    useEffect(() => { record("state:" + total + "|" + (isPending ? "pending" : "idle")); }, [total, isPending]);
    return (
      <div>
        <button id="one" onClick={() => startTransition(() => dispatch(1))}>1</button>
        <button id="two" onClick={() => startTransition(() => dispatch(2))}>2</button>
        <button id="boom" onClick={() => startTransition(() => dispatch("boom"))}>boom</button>
        <span id="total">{total}</span>
        <span id="pending">{isPending ? "pending" : "idle"}</span>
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

describe("differential: useActionState", () => {
  const withGates = () => {
    const gates = new Map<unknown, ReturnType<typeof deferred<void>>>();
    return {
      env: {
        gate: (key: unknown) => {
          let gate = gates.get(key);
          if (!gate) gates.set(key, (gate = deferred<void>()));
          return gate;
        },
      },
    };
  };

  it("runs dispatches serially, reports pending, and publishes the final state", async () => {
    const results = await differential(
      ACTION_STATE,
      async (engine, trace) => {
        const mount = trace.take();
        await engine.click("#one");
        await engine.click("#two");
        const queued = { trace: trace.take(), total: engine.find("#total").textContent, pending: engine.find("#pending").textContent };
        await engine.act(() => env().gate(1).resolve());
        const afterOne = { trace: trace.take(), total: engine.find("#total").textContent, pending: engine.find("#pending").textContent };
        await engine.act(() => env().gate(2).resolve());
        const afterTwo = { trace: trace.take(), total: engine.find("#total").textContent, pending: engine.find("#pending").textContent };
        return { mount, queued, afterOne, afterTwo };
      },
      { globals: withGates },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({
      mount: ["state:0|idle"],
      queued: { trace: ["action:0+1", "state:0|pending"], total: "0", pending: "pending" },
      afterOne: { trace: ["action:1+2"], total: "0", pending: "pending" },
      afterTwo: { trace: ["state:3|idle"], total: "3", pending: "idle" },
    });
  });

  it("a dispatch after the previous one settled publishes on its own", async () => {
    const results = await differential(
      ACTION_STATE,
      async (engine, trace) => {
        trace.take();
        await engine.click("#one");
        await engine.act(() => env().gate(1).resolve());
        const first = { trace: trace.take(), total: engine.find("#total").textContent };
        await engine.click("#two");
        await engine.act(() => env().gate(2).resolve());
        return { first, second: { trace: trace.take(), total: engine.find("#total").textContent } };
      },
      { globals: withGates },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({
      first: { trace: ["action:0+1", "state:0|pending", "state:1|idle"], total: "1" },
      second: { trace: ["action:1+2", "state:1|pending", "state:3|idle"], total: "3" },
    });
  });

  it("a throwing action reaches the component's error boundary", async () => {
    const results = await differential(
      ACTION_STATE,
      async (engine, trace) => {
        trace.take();
        await engine.click("#boom");
        return { trace: trace.take(), failed: engine.query("#failed")?.textContent ?? null };
      },
      { globals: withGates },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ trace: ["action:0+boom", "state:0|pending", "caught:boom"], failed: "failed" });
  });
});

const NAMESPACED = `
  function App() {
    const [count, setCount] = React.useState(0);
    const doubled = React.useMemo(() => count * 2, [count]);
    React.useEffect(() => { record("effect:" + count); }, [count]);
    return <button id="inc" onClick={() => setCount(count + 1)}>{count}/{doubled}</button>;
  }
`;

describe("differential: React namespace hooks", () => {
  it("resolves React.useState / React.useEffect / React.useMemo through the namespace binding", async () => {
    const results = await differential(NAMESPACED, async (engine, trace) => {
      const mount = { trace: trace.take(), text: engine.text };
      await engine.click("#inc");
      return { mount, after: { trace: trace.take(), text: engine.text } };
    });
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({
      mount: { trace: ["effect:0"], text: "0/0" },
      after: { trace: ["effect:1"], text: "1/2" },
    });
  });
});
