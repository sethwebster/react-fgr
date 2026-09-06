import { expect, it } from "vitest";
import { build, mount, tick } from "./harness.js";

it("preserves a local helper's avatar on an equivalent keyed item refresh (#101)", () => {
  const result = build(`
    function Avatar({ bot }) {
      return <img src={bot.avatar} alt={bot.name} />;
    }
    function App() {
      const [bots, setBots] = useState([{ slug: "a", name: "Alpha", avatar: "/a.png" }]);
      const contents = (bot, showHandle = true) => {
        const label = bot.name.toUpperCase();
        return <>
          {showHandle ? <span className="handle" /> : null}
          <Avatar bot={bot} />
          <span className="label">{label}</span>
        </>;
      };
      return <div>
        <button id="refresh" onClick={() => setBots(bots.map(bot => ({ ...bot })))}>refresh</button>
        <button id="rename" onClick={() => setBots(bots.map(bot => ({ ...bot, name: "Beta" })))}>rename</button>
        <button id="avatar" onClick={() => setBots(bots.map(bot => ({ ...bot, avatar: "/b.png" })))}>avatar</button>
        {bots.map(bot => <div key={bot.slug} className="row">{contents(bot)}</div>)}
      </div>;
    }
  `);
  expect(result.report.map(unit => unit.mode)).toEqual(["native", "native"]);
  const view = mount(result.exports.App);
  try {
    const row = view.find(".row");
    const avatar = view.find("img");
    view.click("#refresh");
    expect(view.find(".row")).toBe(row);
    expect(view.find("img")).toBe(avatar);
    view.click("#rename");
    expect(view.find(".label").textContent).toBe("BETA");
    expect(view.find("img").getAttribute("alt")).toBe("Beta");
    expect(view.find("img")).toBe(avatar);
    view.click("#avatar");
    expect(view.find("img").getAttribute("src")).toBe("/b.png");
    expect(view.find("img")).toBe(avatar);
  } finally {
    view.dispose();
  }
});

it("keeps helper invocations independent with live defaults, patterns, rest and callbacks", () => {
  const { report, exports } = build(`
    function App() {
      const [item, setItem] = useState({ name: "A" });
      const [fallback, setFallback] = useState("!");
      const [picked, setPicked] = useState("");
      const contents = ({ name }, suffix = fallback, copy = suffix, ...extra) => {
        const label = name + copy + extra.join("");
        return <button className="entry" onClick={() => setPicked(label)}>{label}</button>;
      };
      const invoke = (callback) => <button id="callback" onClick={() => callback(item.name)}>pick</button>;
      return <div>
        <button id="refresh" onClick={() => setItem({ name: "B" })}>refresh</button>
        <button id="fallback" onClick={() => setFallback("?")}>fallback</button>
        <section id="first">{contents(item)}</section>
        <section id="second">{contents(item, "-", undefined, "x")}</section>
        {invoke(setPicked)}
        <output>{picked}</output>
      </div>;
    }
  `);
  expect(report.map(unit => unit.mode)).toEqual(["native"]);
  const view = mount(exports.App);
  try {
    const first = view.find("#first .entry");
    const second = view.find("#second .entry");
    expect(first).not.toBe(second);
    expect([first.textContent, second.textContent]).toEqual(["A!", "A-x"]);
    view.click("#refresh");
    view.click("#fallback");
    expect([first.textContent, second.textContent]).toEqual(["B?", "B-x"]);
    expect(view.find("#first .entry")).toBe(first);
    expect(view.find("#second .entry")).toBe(second);
    view.click("#first .entry");
    expect(view.find("output").textContent).toBe("B?");
    view.click("#callback");
    expect(view.find("output").textContent).toBe("B");
  } finally {
    view.dispose();
  }
});

it("retains a declaration's lexical scope across shadowing and nested helper calls", () => {
  const { report, exports } = build(`
    function App() {
      const [label, setLabel] = useState("outer");
      const badge = (item) => <b>{label}:{item}</b>;
      function contents(item) { return <span>{badge(item)}</span>; }
      return <div>
        <button id="change" onClick={() => setLabel("changed")}>change</button>
        {["row"].map(label => <section key={label}>{contents(label)}</section>)}
      </div>;
    }
  `);
  expect(report.map(unit => unit.mode)).toEqual(["native"]);
  const view = mount(exports.App);
  try {
    const badge = view.find("b");
    expect(badge.textContent).toBe("outer:row");
    view.click("#change");
    expect(view.find("b")).toBe(badge);
    expect(badge.textContent).toBe("changed:row");
  } finally {
    view.dispose();
  }
});


it.each([false, true])("keeps plain arguments when a local helper is passed to another component (island=%s)", async (island) => {
  const { report, exports } = build(`
    function List({ renderItem, stuck }) {
      ${island ? "while (stuck) {}" : ""}
      return <section>{renderItem({ name: "A" })}</section>;
    }
    function App() {
      const [suffix, setSuffix] = useState("!");
      const renderItem = ({ name }) => <b>{name}{suffix}</b>;
      return <div>
        <button id="change" onClick={() => setSuffix("?")}>change</button>
        <List renderItem={renderItem} />
      </div>;
    }
  `);
  expect(report.map(unit => unit.mode)).toEqual([island ? "bailout" : "native", "native"]);
  const view = mount(exports.App);
  try {
    await tick(3);
    const content = view.find("b");
    expect(content.textContent).toBe("A!");
    view.click("#change");
    await tick();
    expect(view.find("b")).toBe(content);
    expect(content.textContent).toBe("A?");
  } finally {
    view.dispose();
  }
});
