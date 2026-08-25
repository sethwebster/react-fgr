import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";

/**
 * The React bridge seam: a React parent hosting compiled subtrees. Each case
 * runs the fixture as pure React, as pure compiled, and as React with the named
 * components replaced by `bridge(compiled)`, and compares the bridge run with
 * the pure React run — with and without Strict Mode.
 */

const SEAM = `
  function Child({ id }) {
    useInsertionEffect(() => { record("insertion:setup:" + id); return () => record("insertion:cleanup:" + id); }, [id]);
    useLayoutEffect(() => { record("layout:setup:" + id); return () => record("layout:cleanup:" + id); }, [id]);
    useEffect(() => { record("passive:setup:" + id); return () => record("passive:cleanup:" + id); }, [id]);
    const ref = useCallback((el) => { record("ref:" + (el ? "attach:" : "detach:") + id + (el ? ":" + el.isConnected : "")); }, [id]);
    return <span id={id} ref={ref}>{id}</span>;
  }
  function App() {
    const [show, setShow] = useState(true);
    const [tick, setTick] = useState(0);
    useLayoutEffect(() => { record("layout:setup:app:" + tick); return () => record("layout:cleanup:app:" + tick); }, [tick]);
    useEffect(() => { record("passive:setup:app:" + tick); return () => record("passive:cleanup:app:" + tick); }, [tick]);
    return (
      <div>
        <button id="toggle" onClick={() => setShow(!show)}>toggle</button>
        <button id="tick" onClick={() => setTick(tick + 1)}>tick</button>
        {show ? <><Child id="a" /><Child id="b" /></> : null}
      </div>
    );
  }
`;

const scenario = async (engine: any, trace: { take(): string[] }) => {
  const mount = trace.take();
  await engine.click("#tick");
  const update = trace.take();
  await engine.click("#toggle");
  const deletion = trace.take();
  const html = engine.html;
  await engine.click("#toggle");
  const remount = trace.take();
  return { mount, update, deletion, html, remount };
};

const isApp = (event: string) => event.includes(":app:");

describe("differential: React bridge seam", () => {
  /**
   * Seam contract (measured, not aspirational): compiled subtrees mount from a
   * microtask after the React commit that created their hosts, so on mount the
   * React parent's layout and passive Effects precede the children's. Sibling
   * compiled subtrees then commit together, phase-wise, in React's order.
   * Update, deletion, remount, and root unmount match React exactly.
   */
  it("matches React except that the parent's mount Effects precede the compiled children's", async () => {
    const results = await differential(SEAM, scenario, {
      bridged: ["Child"],
      compat: { Child: ["useCallback-identity"] },
    });
    const { react, bridge } = results;
    expect(bridge!.mount).toEqual([...react.mount.filter(isApp), ...react.mount.filter((e) => !isApp(e))]);
    expect(bridge!.update).toEqual(react.update);
    expect(bridge!.deletion).toEqual(react.deletion);
    expect(bridge!.remount).toEqual(react.remount);
    expect(bridge!.html).toEqual(react.html);
  });

  /**
   * Strict Mode replays the React parent's Effects (setup → cleanup → setup);
   * compiled subtrees are not React components and are mounted once, so their
   * Effects are not double-invoked. Everything after mount matches the
   * non-strict run.
   */
  it("under Strict Mode the parent replays and compiled subtrees mount once", async () => {
    const strict = await differential(SEAM, scenario, {
      bridged: ["Child"],
      strict: true,
      compat: { Child: ["useCallback-identity"] },
    });
    const plain = await differential(SEAM, scenario, {
      bridged: ["Child"],
      compat: { Child: ["useCallback-identity"] },
    });
    expect(strict.bridge!.mount).toEqual([
      ...strict.react.mount.filter(isApp),
      ...plain.bridge!.mount.filter((e) => !isApp(e)),
    ]);
    expect(strict.bridge!.update).toEqual(strict.react.update);
    expect(strict.bridge!.deletion).toEqual(strict.react.deletion);
    expect(strict.bridge!.remount).toEqual(plain.bridge!.remount);
    expect(strict.bridge!.html).toEqual(strict.react.html);
  });

  it("root unmount tears the seam down in React's order", async () => {
    const results = await differential(
      SEAM,
      async (engine, trace) => {
        trace.take();
        await engine.unmount();
        return trace.take();
      },
      { bridged: ["Child"], compat: { Child: ["useCallback-identity"] } },
    );
    expect(results.bridge).toEqual(results.react);
  });
});
