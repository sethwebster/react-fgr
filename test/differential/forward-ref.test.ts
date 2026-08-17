import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * React-vs-FGR differential traces for `forwardRef`. React 19 passes `ref` as
 * an ordinary prop, so the compiler unwraps the wrapper and compiles the inner
 * function natively; these cases assert the unwrapped unit behaves as React's
 * wrapped one does — attach timing, detach on unmount, forwarding through
 * layers, callback refs, imperative handles, and `memo(forwardRef(...))`.
 */

describe("differential: forwardRef", () => {
  it("attaches a box ref to the forwarded host node and clears it on unmount", async () => {
    const results = await differential(
      `
      const Input = forwardRef((props, ref) => <input id="field" ref={ref} readOnly />);
      function App() {
        const box = useRef(null);
        const [show, setShow] = useState(true);
        useLayoutEffect(() => { record("layout:" + (box.current ? box.current.tagName : "null")); }, []);
        return (
          <div>
            <button id="probe" onClick={() => record("probe:" + (box.current ? box.current.id : "null"))}>probe</button>
            <button id="hide" onClick={() => setShow(false)}>hide</button>
            {show ? <Input ref={box} /> : null}
          </div>
        );
      }
      `,
      async (engine, trace) => {
        const mount = trace.take();
        await engine.click("#probe");
        const probe = trace.take();
        const html = engine.html;
        await engine.click("#hide");
        await engine.click("#probe");
        return { mount, probe, html, detached: trace.take(), after: engine.html };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react.mount).toEqual(["layout:INPUT"]);
    expect(results.react.probe).toEqual(["probe:field"]);
    expect(results.react.detached).toEqual(["probe:null"]);
  });

  it("forwards a ref through a destructured props pattern", async () => {
    const results = await differential(
      `
      const Field = forwardRef(({ label, name }, ref) => (
        <label id="label">{label}<input id="field" name={name} ref={ref} /></label>
      ));
      function App() {
        const box = useRef(null);
        return (
          <div>
            <button id="probe" onClick={() => record("probe:" + box.current.name + ":" + box.current.id)}>probe</button>
            <Field ref={box} label="Name" name="who" />
          </div>
        );
      }
      `,
      async (engine, trace) => {
        await engine.click("#probe");
        return { probe: trace.take(), html: engine.html };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react.probe).toEqual(["probe:who:field"]);
  });

  it("runs a callback ref forwarded two levels deep in React's attach order", async () => {
    const results = await differential(
      `
      const Inner = forwardRef((props, ref) => <span id="inner" ref={ref}>{props.text}</span>);
      const Outer = forwardRef((props, ref) => <div id="outer"><Inner ref={ref} text={props.text} /></div>);
      function App() {
        const [show, setShow] = useState(true);
        const attach = useCallback((el) => { record("ref:" + (el ? "attach:" + el.id + ":" + el.isConnected : "detach")); }, []);
        useLayoutEffect(() => { record("layout"); }, []);
        return (
          <div>
            <button id="toggle" onClick={() => setShow(!show)}>toggle</button>
            {show ? <Outer ref={attach} text="deep" /> : null}
          </div>
        );
      }
      `,
      async (engine, trace) => {
        const mount = trace.take();
        const html = engine.html;
        await engine.click("#toggle");
        return { mount, html, removed: trace.take() };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react.mount).toEqual(["ref:attach:inner:true", "layout"]);
    expect(results.react.removed).toEqual(["ref:detach"]);
  });

  it("exposes an imperative handle to the parent's box ref", async () => {
    const results = await differential(
      `
      const Counter = forwardRef((props, ref) => {
        const [n, setN] = useState(0);
        useImperativeHandle(ref, () => ({ bump: () => setN((value) => value + 1), read: () => n }));
        return <output id="out">{n}</output>;
      });
      function App() {
        const api = useRef(null);
        return (
          <div>
            <button id="bump" onClick={() => { api.current.bump(); record("bumped"); }}>bump</button>
            <button id="read" onClick={() => record("read:" + api.current.read())}>read</button>
            <Counter ref={api} />
          </div>
        );
      }
      `,
      async (engine, trace) => {
        await engine.click("#bump");
        const bumped = trace.take();
        await engine.click("#read");
        return { bumped, read: trace.take(), html: engine.html };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react.bumped).toEqual(["bumped"]);
    expect(results.react.read).toEqual(["read:1"]);
  });

  it("gives a callback ref the imperative handle and clears it on unmount", async () => {
    const results = await differential(
      `
      const Counter = forwardRef((props, ref) => {
        const [n, setN] = useState(0);
        useImperativeHandle(ref, () => ({ label: () => "counter:" + props.id }), []);
        return <output id="out" onClick={() => setN(n + 1)}>{n}</output>;
      });
      function App() {
        const [show, setShow] = useState(true);
        const api = useRef(null);
        const attach = useCallback((handle) => { api.current = handle; record("ref:" + (handle ? "attach" : "detach")); }, []);
        return (
          <div>
            <button id="read" onClick={() => record(api.current ? api.current.label() : "read:null")}>read</button>
            <button id="hide" onClick={() => setShow(false)}>hide</button>
            {show ? <Counter ref={attach} id="a" /> : null}
          </div>
        );
      }
      `,
      async (engine, trace) => {
        const mount = trace.take();
        await engine.click("#read");
        const read = trace.take();
        await engine.click("#out");
        const bumped = engine.find("#out").textContent;
        await engine.click("#hide");
        await engine.click("#read");
        return { mount, read, bumped, gone: trace.take() };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react.mount).toEqual(["ref:attach"]);
    expect(results.react.read).toEqual(["counter:a"]);
    expect(results.react.bumped).toBe("1");
    expect(results.react.gone).toEqual(["ref:detach", "read:null"]);
  });

  it("attaches a parent React ref through a bridged compiled forwardRef unit", async () => {
    const results = await differential(
      `
      const Input = forwardRef((props, ref) => <input id="field" ref={ref} name={props.name} />);
      function App() {
        const box = useRef(null);
        return (
          <div>
            <button id="probe" onClick={() => record("probe:" + (box.current ? box.current.name : "null"))}>probe</button>
            <Input ref={box} name="who" />
          </div>
        );
      }
      `,
      async (engine, trace) => {
        await engine.click("#probe");
        return { probe: trace.take(), html: engine.html };
      },
      { bridged: ["Input"] },
    );
    expect(results.fgr).toEqual(results.react);
    // The bridge seam adds its `<fgr-children>` host wrapper; the ref itself resolves identically.
    expect(results.bridge?.probe).toEqual(results.react.probe);
    expect(results.react.probe).toEqual(["probe:who"]);
  });

  it("compiles memo(forwardRef(...)) natively and keeps the ref attached", async () => {
    const results = await differential(
      `
      const Box = memo(forwardRef((props, ref) => <b id="box" ref={ref}>{props.text}</b>));
      function App() {
        const box = useRef(null);
        const [text, setText] = useState("one");
        return (
          <div>
            <button id="swap" onClick={() => setText("two")}>swap</button>
            <button id="probe" onClick={() => record("probe:" + box.current.textContent)}>probe</button>
            <Box ref={box} text={text} />
          </div>
        );
      }
      `,
      async (engine, trace) => {
        await engine.click("#probe");
        const first = trace.take();
        await engine.click("#swap");
        await engine.click("#probe");
        return { first, second: trace.take(), html: engine.html };
      },
    );
    expect(results.fgr).toEqual(results.react);
    expect(results.react.first).toEqual(["probe:one"]);
    expect(results.react.second).toEqual(["probe:two"]);
  });
});
