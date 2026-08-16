import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * Zombie-child fixtures: an update reaches a descendant in the same batch that
 * removes one of its ancestors. Both engines must commit the same DOM and run
 * the same observable Effects; work that never becomes visible is allowed to
 * differ (React may render speculatively; the compiled runtime skips it).
 */

const NESTED = `
  const Theme = createContext("light");
  function Leaf({ id }) {
    const theme = useContext(Theme);
    useLayoutEffect(() => { record("layout:" + id + ":" + theme); return () => record("cleanup:" + id); }, [id, theme]);
    return <i id={id}>{theme}</i>;
  }
  function App() {
    const [outer, setOuter] = useState(true);
    const [inner, setInner] = useState(true);
    const [theme, setTheme] = useState("light");
    return (
      <Theme.Provider value={theme}>
        <div>
          <button id="both" onClick={() => { setTheme("dark"); setInner(false); setOuter(false); }}>both</button>
          <button id="theme" onClick={() => setTheme("dark")}>theme</button>
          {outer ? <section id="outer">{inner ? <Leaf id="deep" /> : <b>inner-off</b>}<Leaf id="shallow" /></section> : <b id="off">outer-off</b>}
          <Leaf id="outside" />
        </div>
      </Theme.Provider>
    );
  }
`;

describe("differential: nested conditionals and context", () => {
  it("a context update racing the removal of two nested branches only reaches survivors", async () => {
    const results = await differential(NESTED, async (engine, trace) => {
      const mount = trace.take();
      await engine.click("#both");
      return { mount, trace: trace.take(), html: engine.html };
    });
    expect(results.fgr).toEqual(results.react);
    expect(results.react.trace).toEqual(["cleanup:deep", "cleanup:shallow", "cleanup:outside", "layout:outside:dark"]);
  });

  it("a plain context update reaches every consumer", async () => {
    const results = await differential(NESTED, async (engine, trace) => {
      trace.take();
      await engine.click("#theme");
      return { trace: trace.take(), html: engine.html };
    });
    expect(results.fgr).toEqual(results.react);
  });
});

const CLEANUP_WRITE = `
  function Child({ onGone }) {
    useLayoutEffect(() => () => onGone("layout"), []);
    useEffect(() => () => onGone("passive"), []);
    return <i>child</i>;
  }
  function App() {
    const [show, setShow] = useState(true);
    const [log, setLog] = useState("");
    return (
      <div>
        <button onClick={() => setShow(false)}>x</button>
        {show ? <Child onGone={(phase) => setLog((current) => current + phase + ";")} /> : null}
        <span id="log">{log}</span>
      </div>
    );
  }
`;

describe("differential: state written from deletion cleanup", () => {
  it("both cleanup phases publish their writes and the DOM converges", async () => {
    const results = await differential(CLEANUP_WRITE, async (engine) => {
      await engine.click("button");
      return engine.find("#log").textContent;
    });
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toBe("layout;passive;");
  });
});

const TRANSITION_VS_DELETE = `
  function Data({ request }) {
    const value = use(request);
    useLayoutEffect(() => { record("layout:" + value); return () => record("cleanup:" + value); }, [value]);
    return <p id="data">{value}</p>;
  }
  function App() {
    const [request, setRequest] = useState(env.initial);
    const [show, setShow] = useState(true);
    const [, startTransition] = useTransition();
    return (
      <div>
        <button id="go" onClick={() => { startTransition(() => setRequest(env.next)); setShow(false); }}>go</button>
        {show ? <Suspense fallback={<p id="wait">loading</p>}><Data request={request} /></Suspense> : <b id="gone">gone</b>}
      </div>
    );
  }
`;

describe("differential: Transition racing an urgent deletion", () => {
  it("the deletion wins; the Transition's later settlement publishes nothing", async () => {
    const results = await differential(
      TRANSITION_VS_DELETE,
      async (engine, trace) => {
        trace.take();
        await engine.click("#go");
        const afterClick = { trace: trace.take(), html: engine.html };
        await engine.act(() => (globalThis as any).env.gate.resolve("two"));
        return { afterClick, afterSettle: { trace: trace.take(), html: engine.html } };
      },
      {
        globals: () => {
          let resolve!: (value: string) => void;
          const promise = new Promise<string>((done) => (resolve = done));
          const initial = { status: "fulfilled", value: "one", __fgr_status: "fulfilled", __fgr_value: "one", then() {} };
          return { env: { initial, next: promise, gate: { resolve } } };
        },
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react.afterClick).toEqual({ trace: ["cleanup:one"], html: '<div><button id="go">go</button><b id="gone">gone</b></div>' });
    expect(results.react.afterSettle.trace).toEqual([]);
  });
});
