import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * Event snapshot frames (RFX-COR-002). React freezes state for a render, and
 * every handler and local function closes over that frozen view; the compiled
 * runtime reproduces it with one event frame per handler. Fixtures are
 * render-count-agnostic: they observe DOM text and explicit `record` calls only.
 */

const DOUBLE_INCREMENT = `
  function App() {
    const [n, setN] = useState(0);
    function increment() { setN(n + 1); }
    const bump = useCallback(() => { setN(n + 1); }, [n]);
    return (
      <div>
        <button id="twice" onClick={() => { increment(); increment(); }}>twice</button>
        <button id="mixed" onClick={() => { increment(); bump(); setN(n + 1); }}>mixed</button>
        <button id="functional" onClick={() => { setN((v) => v + 1); setN((v) => v + 1); }}>functional</button>
        <button id="local-functional" onClick={() => { increment(); setN((v) => v + 1); }}>local-functional</button>
        <p id="n">{n}</p>
      </div>
    );
  }
`;

const DEFERRED = `
  function App() {
    const [n, setN] = useState(0);
    const [log, setLog] = useState("");
    function inc() { setN(n + 1); }
    function note(tag) { record(tag + ":" + n); }
    return (
      <div>
        <button id="timeout" onClick={() => { setN(n + 1); setTimeout(inc, 0); }}>timeout</button>
        <button id="timeout-arrow" onClick={() => { setN(n + 1); setTimeout(() => { note("arrow"); inc(); }, 0); }}>timeout-arrow</button>
        <button id="then" onClick={() => { setN(n + 1); Promise.resolve().then(() => { note("then"); inc(); }); }}>then</button>
        <button id="then-local" onClick={() => { setN(n + 1); Promise.resolve().then(inc); }}>then-local</button>
        <button id="frames" onClick={() => { setLog(log + "a"); setTimeout(() => setLog(log + "b"), 0); }}>frames</button>
        <p id="n">{n}</p>
        <p id="log">{log}</p>
      </div>
    );
  }
`;

const ASYNC = `
  function App() {
    const [n, setN] = useState(0);
    function inc() { setN(n + 1); }
    async function handle() {
      setN(n + 1);
      inc();
      record("before:" + n);
      await Promise.resolve();
      record("after:" + n);
      setN((v) => v + 1);
    }
    return (
      <div>
        <button id="go" onClick={handle}>go</button>
        <p id="n">{n}</p>
      </div>
    );
  }
`;

describe("differential: event snapshot frames", () => {
  it("local functions called twice in one event share the render snapshot", async () => {
    const results = await differential(
      DOUBLE_INCREMENT,
      async (engine) => {
        const read = () => engine.find("#n").textContent;
        await engine.click("#twice");
        const twice = read();
        await engine.click("#mixed");
        const mixed = read();
        await engine.click("#functional");
        const functional = read();
        await engine.click("#local-functional");
        const localFunctional = read();
        return { twice, mixed, functional, localFunctional };
      },
      { compat: { App: ["useCallback-identity"] } },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ twice: "1", mixed: "2", functional: "4", localFunctional: "6" });
  });

  it("callbacks deferred from an event see that event's snapshot", async () => {
    const results = await differential(DEFERRED, async (engine, trace) => {
      const read = () => engine.find("#n").textContent;
      await engine.click("#timeout");
      const timeout = read();
      await engine.click("#timeout-arrow");
      const timeoutArrow = read();
      await engine.click("#then");
      const then = read();
      await engine.click("#then-local");
      const thenLocal = read();
      await engine.click("#frames");
      const frames = engine.find("#log").textContent;
      return { timeout, timeoutArrow, then, thenLocal, frames, trace: trace.take() };
    });
    expect(results.fgr).toEqual(results.react);
    // Each deferred `inc` closes over the value from the click that scheduled it,
    // so it re-applies the same increment rather than adding a second one.
    expect(results.react).toEqual({
      timeout: "1",
      timeoutArrow: "2",
      then: "3",
      thenLocal: "4",
      frames: "b",
      trace: ["arrow:1", "then:2"],
    });
  });

  it("an async handler batches its synchronous prefix and keeps its entry snapshot after await", async () => {
    const results = await differential(ASYNC, async (engine, trace) => {
      await engine.click("#go");
      return { n: engine.find("#n").textContent, trace: trace.take() };
    });
    expect(results.fgr).toEqual(results.react);
    expect(results.react).toEqual({ n: "2", trace: ["before:0", "after:0"] });
  });
});
