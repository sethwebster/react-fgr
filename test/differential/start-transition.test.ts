import { describe, expect, it } from "vitest";
import { differential } from "./engines.js";
import { compileModule } from "../harness.js";

/**
 * React's free `startTransition` marks an update as a Transition by setting a
 * flag its own scheduler reads. A compiled write never reaches that scheduler,
 * so importing React's compiled cleanly and did nothing: the call succeeded,
 * the update was urgent, and no diagnostic said so.
 *
 * The runtime exports its own now — `useTransition`'s second element without
 * the pending flag, which is the only difference between the two in React too.
 */
describe("startTransition", () => {
  it("defers the update and settles on the same value React does", async () => {
    const { react, fgr } = await differential(
      `
      function App() {
        const [n, setN] = useState(0);
        const [urgent, setUrgent] = useState(0);
        useEffect(() => { record("n:" + n); }, [n]);
        const go = () => {
          setUrgent(urgent + 1);
          startTransition(() => setN(n + 1));
        };
        return <button id="b" onClick={go}>{urgent}/{n}</button>;
      }
      `,
      async (engine, trace) => {
        const mount = trace.take();
        await engine.click("#b");
        const first = trace.take();
        await engine.click("#b");
        return { mount, first, second: trace.take(), text: engine.text };
      },
    );
    expect(fgr).toEqual(react);
    expect(react.text).toBe("2/2");
  });

  it("routes a throw inside the transition to the error boundary", async () => {
    const { react, fgr } = await differential(
      `
      function Inner() {
        const [n, setN] = useState(0);
        return <button id="b" onClick={() => startTransition(() => { setN(n + 1); throw new Error("boom"); })}>{n}</button>;
      }
      function App() {
        return <ErrorBoundary fallback={<p id="fb">failed</p>} onError={(e) => record("caught:" + e.message)}><Inner /></ErrorBoundary>;
      }
      `,
      async (engine, trace) => {
        trace.take();
        await engine.click("#b");
        return { trace: trace.take(), fallback: engine.query("#fb")?.textContent ?? null };
      },
    );
    expect(fgr).toEqual(react);
  });

  it("resolves to the runtime, so React is not imported for it", () => {
    const { code } = compileModule(`
      import { startTransition, useState } from "react";
      export function C() {
        const [n, setN] = useState(0);
        return <button onClick={() => startTransition(() => setN(n + 1))}>{n}</button>;
      }
    `);
    // The whole point: no surviving React import, and the call bound to ours.
    expect(code).not.toMatch(/from "react"/);
    expect(code).toMatch(/startTransition/);
    expect(code).toMatch(/from "react-fgr\/runtime"/);
  });
});
