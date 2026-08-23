import { describe, expect, it } from "vitest";
import { build, mount } from "./harness.js";

/**
 * An inline IIFE in a view position (#57). `{(() => { …; if (c) return <a/>;
 * return null; })()}` is a local JSX-returning helper without the name: the
 * callee is a literal written at the call site and invoked on the spot, so the
 * body is entirely visible and lowers through the guard-tree machinery — branch
 * `const`s, early returns, `switch` — instead of refusing as an escape. What
 * these tests hold is external behavior: which branch renders, that flipping a
 * value inside a branch does not rebuild it, that the row form works, and that
 * every genuinely opaque shape keeps refusing under its own code.
 */

describe("an inline IIFE lowers as a guard tree", () => {
  // The field shape that motivated the spec (letterstopushkin's
  // EditLetterForm): two derived `const`s, one guard, `return null` below it.
  const wordCount = `
    function EditLetterForm({ maxWordCount }) {
      const [body, setBody] = useState("one two three");
      return (
        <form>
          <button id="grow" onClick={() => setBody(body + " more")}>+</button>
          <button id="shrink" onClick={() => setBody("one")}>-</button>
          {(() => {
            const count = body.split(" ").length;
            const remaining = maxWordCount - count;
            if (count >= 4) {
              return <div id="warn" className={remaining > 1 ? "ok" : "low"}>{remaining} words remaining</div>;
            }
            return null;
          })()}
        </form>
      );
    }
  `;

  it("compiles native, with no jsx-expression refusal", () => {
    const { report, diagnostics } = build(wordCount);
    expect(report).toEqual([{ name: "EditLetterForm", kind: "component", mode: "native" }]);
    expect(diagnostics.map((d) => d.code)).not.toContain("jsx-expression");
  });

  it("renders the empty branch and swaps to the guarded one as the value crosses", () => {
    const { exports } = build(wordCount);
    const view = mount(exports.EditLetterForm, { maxWordCount: 6 });
    expect(view.container.querySelector("#warn")).toBeNull();
    view.click("#grow");
    expect(view.find("#warn").textContent).toBe("2 words remaining");
    view.click("#shrink");
    expect(view.container.querySelector("#warn")).toBeNull();
    view.dispose();
  });

  it("updates the branch's own reads in place, without rebuilding it", () => {
    const { exports } = build(wordCount);
    const view = mount(exports.EditLetterForm, { maxWordCount: 8 });
    view.click("#grow");
    const node = view.find("#warn");
    expect(node.textContent).toBe("4 words remaining");
    expect(node.className).toBe("ok");
    view.click("#grow");
    // Same branch, so the same DOM node: only the text and the class moved.
    expect(view.find("#warn")).toBe(node);
    expect(node.textContent).toBe("3 words remaining");
    view.dispose();
  });

  it("scopes a branch-local const to the branch it returns from", () => {
    const { report, exports } = build(`
      function App() {
        const [n, setN] = useState(1);
        return (
          <div>
            <button id="up" onClick={() => setN(n + 1)}>+</button>
            {(() => {
              if (n > 2) {
                const label = "over by " + (n - 2);
                return <p id="hi">{label}</p>;
              }
              const label = "under: " + n;
              return <p id="lo">{label}</p>;
            })()}
          </div>
        );
      }
    `);
    expect(report[0].mode).toBe("native");
    const view = mount(exports.App);
    expect(view.find("#lo").textContent).toBe("under: 1");
    view.click("#up");
    expect(view.find("#lo").textContent).toBe("under: 2");
    view.click("#up");
    expect(view.find("#hi").textContent).toBe("over by 1");
    view.dispose();
  });

  it("lowers a `switch` inside the IIFE through match, keeping strict comparison", () => {
    const { report, exports, graph } = build(`
      function App() {
        const [state, setState] = useState("a");
        return (
          <div>
            <button id="b" onClick={() => setState("b")}>b</button>
            <button id="n" onClick={() => setState(1)}>1</button>
            <button id="s" onClick={() => setState("1")}>s</button>
            {(() => {
              switch (state) {
                case "a": return <p id="out">alpha</p>;
                case "b": { const tail = "!"; return <p id="out">beta{tail}</p>; }
                case 1: return <p id="out">number</p>;
                case "1": return <p id="out">string</p>;
                default: return null;
              }
            })()}
          </div>
        );
      }
    `);
    expect(report[0].mode).toBe("native");
    expect(graph).toContain("match");
    const view = mount(exports.App);
    expect(view.find("#out").textContent).toBe("alpha");
    view.click("#b");
    expect(view.find("#out").textContent).toBe("beta!");
    view.click("#n");
    expect(view.find("#out").textContent).toBe("number");
    view.click("#s");
    expect(view.find("#out").textContent).toBe("string");
    view.dispose();
  });

  it("carries row-scoped locals when the IIFE sits inside a `.map()` row", () => {
    const { report, exports } = build(`
      function App() {
        const [items, setItems] = useState([{ id: 1, n: 3 }, { id: 2, n: 9 }]);
        return (
          <ul id="list">
            <button id="bump" onClick={() => setItems(items.map((i) => ({ ...i, n: i.n + 4 })))}>+</button>
            {items.map((item) => (
              <li key={item.id}>
                {(() => {
                  const doubled = item.n * 2;
                  if (doubled > 10) return <b>big:{doubled}</b>;
                  return <i>small:{doubled}</i>;
                })()}
              </li>
            ))}
          </ul>
        );
      }
    `);
    expect(report[0].mode).toBe("native");
    const view = mount(exports.App);
    const shape = () =>
      [...view.find("#list").querySelectorAll("li")].map((li) => `${li.firstElementChild?.tagName}:${li.textContent}`);
    expect(shape()).toEqual(["I:small:6", "B:big:18"]);
    view.click("#bump");
    expect(shape()).toEqual(["B:big:14", "B:big:26"]);
    view.dispose();
  });

  it("takes an expression-bodied IIFE as the view itself", () => {
    const { report, exports } = build(`
      function App() {
        const [n, setN] = useState(1);
        return <div><button id="up" onClick={() => setN(n + 1)}>+</button>{(() => <b id="v">{n}</b>)()}</div>;
      }
    `);
    expect(report[0].mode).toBe("native");
    const view = mount(exports.App);
    const node = view.find("#v");
    view.click("#up");
    expect(view.find("#v")).toBe(node);
    expect(node.textContent).toBe("2");
    view.dispose();
  });

  it("compiles an IIFE returning a non-JSX value as an ordinary dynamic slot", () => {
    const { report, exports, graph } = build(`
      function App() {
        const [n, setN] = useState(1);
        return (
          <div>
            <button id="up" onClick={() => setN(n + 3)}>+</button>
            <span id="out">{(() => {
              const doubled = n * 2;
              if (doubled > 4) return "big";
              return "small";
            })()}</span>
          </div>
        );
      }
    `);
    expect(report[0].mode).toBe("native");
    expect(graph).not.toContain("scope");
    const view = mount(exports.App);
    expect(view.find("#out").textContent).toBe("small");
    view.click("#up");
    expect(view.find("#out").textContent).toBe("big");
    view.dispose();
  });
});

describe("claims accounting stays correct across the IIFE body", () => {
  it("claims a unit-level JSX const read from inside the IIFE, once", () => {
    const { report, diagnostics, exports } = build(`
      function App() {
        const [flag, setFlag] = useState(false);
        const badge = <b id="badge">new</b>;
        return (
          <div>
            <button id="show" onClick={() => setFlag(true)}>s</button>
            {(() => {
              if (flag) return <p id="wrap">{badge}</p>;
              return null;
            })()}
          </div>
        );
      }
    `);
    expect(report[0].mode).toBe("native");
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const view = mount(exports.App);
    expect(view.container.querySelector("#badge")).toBeNull();
    view.click("#show");
    expect(view.find("#wrap").textContent).toBe("new");
    view.dispose();
  });

  it("claims a JSX-returning helper called from inside the IIFE", () => {
    const { report, diagnostics, exports } = build(`
      function App({ flag }) {
        const renderTag = (label) => <em id="tag">{label}</em>;
        return <div>{(() => {
          if (flag) return <p>{renderTag("on")}</p>;
          return null;
        })()}</div>;
      }
    `);
    expect(report[0].mode).toBe("native");
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const view = mount(exports.App, { flag: true });
    expect(view.find("#tag").textContent).toBe("on");
    view.dispose();
  });

  it("refuses once — not twice — when JSX declared inside the IIFE escapes", () => {
    const { report, diagnostics } = build(`
      function App({ flag }) {
        return <div>{(() => {
          const el = <b>x</b>;
          if (flag) return <p>{wrap(el)}</p>;
          return null;
        })()}</div>;
      }
      function wrap(x) { return x; }
    `);
    expect(report[0].mode).toBe("bailout");
    const refusals = diagnostics.filter((d) => d.severity === "error");
    expect(refusals).toHaveLength(1);
    expect(refusals[0].code).toBe("jsx-expression");
  });
});

describe("opaque shapes keep refusing, by name", () => {
  const refusal = (source: string) => {
    const { report, diagnostics } = build(source);
    expect(report[0].mode).toBe("bailout");
    const found = diagnostics.find((d) => d.severity === "error");
    expect(found).toBeDefined();
    return found!;
  };

  it("refuses an IIFE called with arguments and names the rewrite", () => {
    const found = refusal(`
      function App({ n }) {
        return <div>{((x) => <b>{x}</b>)(n)}</div>;
      }
    `);
    expect(found.code).toBe("jsx-expression");
    expect(found.message).toMatch(/no call frame/);
    expect(found.message).toMatch(/component that takes them as props/);
  });

  it("refuses an async IIFE", () => {
    const found = refusal(`
      function App({ n }) {
        return <div>{(async () => <b>{n}</b>)()}</div>;
      }
    `);
    expect(found.code).toBe("jsx-expression");
    expect(found.message).toMatch(/promise/);
  });

  it("refuses a generator IIFE", () => {
    const found = refusal(`
      function App({ n }) {
        return <div>{(function* () { return <b>{n}</b>; })()}</div>;
      }
    `);
    expect(found.code).toBe("jsx-expression");
    expect(found.message).toMatch(/generator/);
  });

  it("refuses an IIFE reading `this`", () => {
    const found = refusal(`
      function App() {
        return <div>{(function () { return <b>{this.x}</b>; })()}</div>;
      }
    `);
    expect(found.code).toBe("jsx-expression");
    expect(found.message).toMatch(/`this` or `arguments`/);
  });

  it("refuses an IIFE reading `arguments`", () => {
    const found = refusal(`
      function App() {
        return <div>{(function () { return <b>{arguments.length}</b>; })()}</div>;
      }
    `);
    expect(found.code).toBe("jsx-expression");
    expect(found.message).toMatch(/`this` or `arguments`/);
  });

  it("refuses a hook called inside the IIFE as a conditional hook", () => {
    const found = refusal(`
      function App() {
        return <div>{(() => {
          const v = useMemo(() => 1, []);
          return <b>{v}</b>;
        })()}</div>;
      }
    `);
    expect(found.code).toBe("conditional-hook");
    expect(found.message).toMatch(/rules of hooks/);
  });

  // The claim is a syntactic shape — a literal callee invoked at the call site
  // — not an inlining pass. A callee that arrives through any other expression
  // keeps the original refusal.
  it("keeps refusing a callee that is not a literal at the call site", () => {
    for (const call of ["(0, () => <b>x</b>)()", "(() => <b>x</b>).call(null)"]) {
      const found = refusal(`function App() { return <div>{${call}}</div>; }`);
      expect(found.code).toBe("jsx-expression");
      expect(found.message).toMatch(/flows into a position the module cannot see/);
    }
  });

  it("refuses an `if` inside the IIFE that falls through", () => {
    const found = refusal(`
      function App({ flag }) {
        return <div>{(() => {
          if (flag) { const x = 1; }
          return <b>y</b>;
        })()}</div>;
      }
    `);
    expect(found.code).toBe("control-flow");
    expect(found.message).toMatch(/must return from the branch it takes/);
  });

  it("refuses a side-effecting statement inside a branch", () => {
    const found = refusal(`
      function App({ flag, log }) {
        return <div>{(() => {
          if (flag) { log("shown"); return <b>y</b>; }
          return null;
        })()}</div>;
      }
    `);
    expect(found.code).toBe("control-flow");
    expect(found.message).toMatch(/side-effecting statement/);
  });

  it("refuses an IIFE that falls off the end without returning", () => {
    const found = refusal(`
      function App({ flag }) {
        return <div>{(() => {
          if (flag) return <b>y</b>;
        })()}</div>;
      }
    `);
    expect(found.code).toBe("control-flow");
    expect(found.message).toMatch(/must end in a `return`/);
  });

  it("refuses a loop inside the IIFE", () => {
    const found = refusal(`
      function App({ items }) {
        return <div>{(() => {
          while (items.length) { items.pop(); }
          return <b>done</b>;
        })()}</div>;
      }
    `);
    expect(found.code).toBe("control-flow");
    expect(found.message).toMatch(/WhileStatement/);
  });
});
