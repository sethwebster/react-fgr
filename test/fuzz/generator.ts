/**
 * Seeded generator of idiomatic React fixtures for the differential fuzzer.
 *
 * Every wild crash so far was a value crossing a seam in a shape nobody wrote
 * a test for. The generator produces those families on purpose — props
 * forwarded whole into hooks, hook parameter styles crossed with return
 * shapes, value methods in render positions, islands between native siblings,
 * children through wrappers, presence toggles, context updates, effect and
 * cleanup ordering, keyed reorders, driven props from a stateful parent — and
 * composes them randomly.
 *
 * The case is split into a *plan* (every feature decision, made once from the
 * seed) and *realize* (plan to source text). The split is what makes
 * shrinking possible: a failing plan is minimized by knocking features out
 * and re-running the oracle, so the repro a human reads is the smallest plan
 * that still fails. Determinism is the contract throughout: a case is a pure
 * function of its seed (`FGR_FUZZ_SEED=<seed>` replays it), and every shrink
 * candidate is re-verified before it replaces the original.
 */

export interface HookPlan {
  style: "whole-props" | "destructured" | "value";
  returns: "object" | "array";
  kind: "string" | "list";
  /** The hook itself calls a second generated hook. */
  nested: boolean;
  /** How App supplies the argument; must agree with `style`. */
  caller: "forward" | "literal" | "prop-field" | "value-literal" | "value-prop";
}

export interface FuzzPlan {
  seed: number;
  island: boolean;
  child: boolean;
  grandchild: boolean;
  childStyle: "direct" | "renamed" | "default";
  wrap: boolean;
  /** Gate the island (or the child) behind a toggled boolean. */
  presence: boolean;
  context: boolean;
  effects: boolean;
  hook: HookPlan | null;
  /** Root holds state and drives App's `start` prop, optionally toggling it. */
  driven: { kind: "string" | "list"; toggle: boolean } | null;
  stateCount: 1 | 2;
  reorder: boolean;
  /**
   * A rest-props wrapper (`Chip`) forwarding a spread onto its element,
   * called with mixed static/spread attributes — compiles native since #41
   * and exercises later-wins merge order against React as oracle.
   */
  spread: boolean;
}

export interface FuzzCase {
  plan: FuzzPlan;
  source: string;
  /** The component the engines mount. */
  root: string;
  islands: string[];
  bridged: string[];
  clicks: string[];
  /** No islands: the server and hydration legs can run. */
  serverSafe: boolean;
  hasEffects: boolean;
}

/** mulberry32: small, seedable, good enough for shape choice. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Ctx {
  pick<T>(options: readonly T[]): T;
  chance(p: number): boolean;
  int(max: number): number;
  nextId(): number;
}

function context(seed: number): Ctx {
  const random = rng(seed);
  let ids = 0;
  return {
    pick: (options) => options[Math.floor(random() * options.length)],
    chance: (p) => random() < p,
    int: (max) => Math.floor(random() * max),
    nextId: () => ids++,
  };
}

export function makePlan(seed: number): FuzzPlan {
  const ctx = context(seed);
  const hook: HookPlan | null = ctx.chance(0.7)
    ? (() => {
        const style = ctx.pick(["whole-props", "destructured", "value"] as const);
        const caller =
          style === "value"
            ? ctx.pick(["value-literal", "value-prop"] as const)
            : ctx.pick(["forward", "literal", "prop-field"] as const);
        return {
          style,
          returns: ctx.pick(["object", "array"] as const),
          kind: ctx.pick(["string", "list"] as const),
          nested: ctx.chance(0.3),
          caller,
        };
      })()
    : null;
  const child = ctx.chance(0.6);
  return {
    seed,
    island: ctx.chance(0.35),
    child,
    grandchild: child && ctx.chance(0.35),
    childStyle: ctx.pick(["direct", "renamed", "default"] as const),
    wrap: ctx.chance(0.4),
    presence: ctx.chance(0.35),
    context: child && ctx.chance(0.35),
    effects: ctx.chance(0.45),
    hook,
    // Driving props from Root exercises the present-value branch of every
    // prop read, and toggling exercises the update machinery — under the
    // bridge arm this is React writing a compiled subtree's props per render.
    driven: ctx.chance(0.6)
      ? { kind: hook?.kind ?? (ctx.chance(0.5) ? "string" : "list"), toggle: ctx.chance(0.7) }
      : null,
    stateCount: ctx.chance(0.5) ? 2 : 1,
    reorder: ctx.chance(0.3),
    // Drawn last so earlier fields keep their per-seed values from before the
    // spread segment existed.
    spread: ctx.chance(0.35),
  };
}

/** A reactive value the fixture owns: its kind decides which operations are legal. */
interface Value {
  kind: "string" | "number" | "boolean" | "list";
  read: string;
  mutate: string | null;
}

const STRING_POOL = [`"alpha"`, `"beta-9"`, `"/letters/1"`, `""`, `"café"`];
const LIST_POOL = [`["a", "b", "c"]`, `["/x", "/y"]`, `[]`, `["one"]`];
const DRIVEN = {
  string: [`"driven-a"`, `"/driven-b"`],
  list: [`["d0", "d1"]`, `["d2"]`],
} as const;

function stateValue(ctx: Ctx, lines: string[], kind: Value["kind"], reorder: boolean): Value {
  const n = ctx.nextId();
  const name = `v${n}`;
  const setter = `setV${n}`;
  if (kind === "string") {
    const initial = ctx.pick(STRING_POOL);
    const declared = ctx.chance(0.3) ? `() => ${initial}` : initial;
    lines.push(`const [${name}, ${setter}] = useState(${declared});`);
    return { kind, read: name, mutate: ctx.chance(0.5) ? `${setter}(${name} + "!")` : `${setter}((s) => s + "?")` };
  }
  if (kind === "number") {
    lines.push(`const [${name}, ${setter}] = useState(${ctx.int(10)});`);
    return { kind, read: name, mutate: ctx.chance(0.5) ? `${setter}(${name} + 1)` : `${setter}((c) => c + 2)` };
  }
  if (kind === "boolean") {
    lines.push(`const [${name}, ${setter}] = useState(${ctx.chance(0.5)});`);
    return { kind, read: name, mutate: `${setter}((b) => !b)` };
  }
  lines.push(`const [${name}, ${setter}] = useState(${ctx.pick(LIST_POOL)});`);
  const mutations = [
    `${setter}((xs) => [...xs, "n" + xs.length])`,
    `${setter}(${name}.slice(1))`,
    // Keyed reorder — items are unique by construction, so keys are too.
    ...(reorder ? [`${setter}((xs) => [...xs].reverse())`] : []),
  ];
  return { kind, read: name, mutate: ctx.pick(mutations) };
}

function renderOf(ctx: Ctx, value: Value): string {
  switch (value.kind) {
    case "string":
      return ctx.pick([
        `{${value.read}}`,
        `{${value.read}.length}`,
        `{${value.read}.startsWith("/") ? "in" : "out"}`,
        `{${value.read}.toUpperCase()}`,
        `{\`=\${${value.read}}=\`}`,
      ]);
    case "number":
      return ctx.pick([`{${value.read}}`, `{${value.read} * 2}`, `{${value.read} > 3 ? "hi" : "lo"}`, `{${value.read}.toFixed(1)}`]);
    case "boolean":
      return ctx.pick([`{${value.read} ? "on" : "off"}`, `{${value.read} && <em>set</em>}`, `{String(${value.read})}`]);
    case "list": {
      const item = `x${ctx.nextId()}`;
      const body = ctx.pick([
        `(${item}) => <li key={${item}}>{${item}}</li>`,
        `(${item}) => { return <li key={${item}}>{${item}.startsWith("/") ? "@" : ""}{${item}}</li>; }`,
        `(${item}) => { const wide = ${item}.length > 1; return <li key={${item}}>{wide ? "+" : "-"}{${item}}</li>; }`,
      ]);
      return ctx.pick([`{${value.read}.join(",")}`, `{${value.read}.length}`, `<ul>{${value.read}.map(${body})}</ul>`]);
    }
  }
}

/** Realizes a plan into a runnable case. Cosmetic choices draw from the plan's seed. */
export function realize(plan: FuzzPlan): FuzzCase {
  const ctx = context(plan.seed ^ 0x9e3779b9);
  const lines: string[] = [];
  const clicks: string[] = [];
  const islands: string[] = [];
  const button = (handler: string): string => {
    const id = `b${clicks.length}`;
    clicks.push(`#${id}`);
    return `<button id="${id}" onClick={() => ${handler}}>m</button>`;
  };

  if (plan.context) {
    lines.push(`const Theme = createContext("default-theme");`);
  }

  if (plan.island) {
    // Spread/rest compiles now (#41); the `if` branch is what keeps Badge on
    // React, so the island family stays covered.
    islands.push("Badge");
    lines.push(`function Badge({ label }) {\n  if (label) { void 0; }\n  return <em data-badge>{label}</em>;\n}`);
  }

  if (plan.spread) {
    lines.push(`function Chip({ label, ...rest }) {\n  return <span data-chip {...rest}>{label}</span>;\n}`);
  }

  if (plan.grandchild) {
    lines.push(`function Leaf({ note }) {\n  return <small data-leaf>{note.length > 2 ? note : "tiny"}</small>;\n}`);
  }

  if (plan.child) {
    const params =
      plan.childStyle === "direct"
        ? "{ text, count }"
        : plan.childStyle === "renamed"
          ? "{ text: label, count: total }"
          : '{ text = "none", count = 0 }';
    const a = plan.childStyle === "renamed" ? "label" : "text";
    const b = plan.childStyle === "renamed" ? "total" : "count";
    const childLines: string[] = [];
    if (plan.context) childLines.push(`const theme = useContext(Theme);`);
    if (plan.effects) {
      childLines.push(`useEffect(() => { record("child:up"); return () => record("child:down"); }, []);`);
    }
    const themed = plan.context ? `<i data-theme>{theme}</i>` : "";
    const leaf = plan.grandchild ? `<Leaf note={${a}} />` : "";
    lines.push(
      `function Child(${params}) {\n  ${childLines.join("\n  ")}\n  return <span data-child>{${a}.startsWith("a") ? "A" : "z"}:{${b} + 1}${themed}${leaf}</span>;\n}`,
    );
  }

  if (plan.wrap) {
    lines.push(`function Wrap({ children }) {\n  return <div data-wrap>{children}</div>;\n}`);
  }

  // The custom hook, with an optional inner hook it calls itself.
  let hookRender = "";
  let hookStatement = "";
  let hookReadsProps = false;
  if (plan.hook) {
    const h = plan.hook;
    const fallback = h.kind === "string" ? `"seed"` : `["s0", "s1"]`;
    const bump = h.kind === "string" ? `setHeld((s) => s + ".")` : `setHeld((xs) => [...xs, "h" + xs.length])`;
    if (h.nested) {
      lines.push(
        `function useMarker(flag) {\n  const [mark, setMark] = useState(flag ? "F" : "f");\n  return { mark, flip: () => setMark((m) => m + "|") };\n}`,
      );
    }
    const params = h.style === "whole-props" ? "options" : h.style === "destructured" ? "{ start }" : "start";
    const init = h.style === "whole-props" ? `options.start ?? ${fallback}` : `start ?? ${fallback}`;
    const nestedLine = h.nested ? `\n  const { mark, flip } = useMarker(held.length > 1);` : "";
    const nestedFields = h.nested ? (h.returns === "object" ? ", mark, flip" : "") : "";
    if (h.returns === "object") {
      lines.push(
        `function useThing(${params}) {\n  const [held, setHeld] = useState(${init});${nestedLine}\n  return { held, bump: () => ${bump}${nestedFields} };\n}`,
      );
    } else {
      // Array returns stay two-slot; a nested hook's fields ride along only
      // in the object form, which is the idiomatic shape for wider returns.
      lines.push(
        `function useThing(${params}) {\n  const [held, setHeld] = useState(${init});${nestedLine}\n  return [held, () => ${bump}];\n}`,
      );
    }
    const pool = h.kind === "string" ? STRING_POOL : LIST_POOL;
    let argument: string;
    switch (h.caller) {
      case "forward":
        argument = "props";
        hookReadsProps = true;
        break;
      case "literal":
        argument = `{ start: ${ctx.pick(pool)} }`;
        break;
      case "prop-field":
        argument = `{ start: props.start }`;
        hookReadsProps = true;
        break;
      case "value-literal":
        argument = ctx.pick(pool);
        break;
      case "value-prop":
        argument = "props.start";
        hookReadsProps = true;
        break;
    }
    const binding =
      plan.hook.returns === "object"
        ? plan.hook.nested
          ? `const { held, bump, mark, flip } = `
          : `const { held, bump } = `
        : `const [held, bump] = `;
    hookStatement = `${binding}useThing(${argument});`;
    const held: Value = { kind: h.kind, read: "held", mutate: "bump()" };
    hookRender = renderOf(ctx, held) + button("bump()");
    if (h.nested && h.returns === "object") hookRender += `<u data-mark>{mark}</u>` + button("flip()");
  }

  // App-local state. Presence and context each need a driver value.
  const appLines: string[] = [];
  const values: Value[] = [];
  for (let i = 0; i < plan.stateCount; i++) {
    values.push(stateValue(ctx, appLines, ctx.pick(["string", "number", "boolean", "list"] as const), plan.reorder));
  }
  let presenceRead = "";
  if (plan.presence) {
    const gate = stateValue(ctx, appLines, "boolean", false);
    values.push(gate);
    presenceRead = gate.read;
  }

  let body = "";
  for (const value of values) {
    body += renderOf(ctx, value);
    if (value.mutate) body += button(value.mutate);
  }

  if (plan.effects) {
    const dep = values[0].read;
    appLines.push(`useEffect(() => { record("app:up:" + String(${dep})); return () => record("app:down"); }, [${dep}]);`);
  }

  if (plan.child) {
    const text = plan.driven?.kind === "string" ? "props.start" : (values.find((v) => v.kind === "string")?.read ?? `"abc"`);
    const count = values.find((v) => v.kind === "number")?.read ?? "5";
    const element = `<Child text={${text} ?? "af"} count={${count}} />`;
    // Presence gates the island when there is one, else the child.
    body += plan.presence && !plan.island ? `{${presenceRead} ? ${element} : null}` : element;
    if (text === "props.start") hookReadsProps = true;
  }
  if (plan.island) {
    const label = values.find((v) => v.kind === "string")?.read ?? `"isl"`;
    const element = `<Badge label={${label}} />`;
    body += plan.presence ? `{${presenceRead} ? ${element} : null}` : element;
    body += `<i data-after>after</i>`;
  }
  if (plan.wrap) {
    const inner = renderOf(ctx, values[0]);
    body += `<Wrap><b data-kid>${inner}</b></Wrap>`;
  }
  if (plan.spread) {
    const label = values.find((v) => v.kind === "string")?.read ?? `"chp"`;
    const extra = values.find((v) => v.kind === "number" || v.kind === "string")?.read ?? `"x"`;
    const gate = values.find((v) => v.kind === "boolean")?.read ?? null;
    // Three merge shapes: rest-only forwarding, later-static-wins over a
    // spread, and a key that appears/disappears through a conditional spread.
    const shape = ctx.int(gate ? 3 : 2);
    const element =
      shape === 0
        ? `<Chip label={${label}} data-x={String(${extra})} title="fixed" />`
        : shape === 1
          ? `<Chip {...{ label: "spread-loses", "data-x": String(${extra}) }} label={${label}} />`
          : `<Chip label={${label}} {...(${gate} ? { "data-x": String(${extra}) } : {})} />`;
    body += element;
  }

  const provided = plan.context
    ? (() => {
        const themeSource = values.find((v) => v.kind === "string")?.read ?? `"static-theme"`;
        return { open: `<Theme.Provider value={${themeSource}}>`, close: `</Theme.Provider>` };
      })()
    : { open: "", close: "" };

  const appParams = hookReadsProps || plan.driven ? "props" : "{ start }";
  lines.push(
    `function App(${appParams}) {\n  ${appLines.join("\n  ")}\n  ${hookStatement}\n  return (\n    <section data-app>\n      ${provided.open}${hookRender}${body}${provided.close}\n    </section>\n  );\n}`,
  );

  // Root drives App's props from its own state — plain React in the bridge
  // arm, compiled in the native arm, so the same fixture exercises both prop
  // machineries. Without a driven plan, Root still exists so every arm mounts
  // the same component name, but passes nothing.
  let root = "App";
  if (plan.driven) {
    const [first, second] = DRIVEN[plan.driven.kind];
    const toggle = plan.driven.toggle
      ? `<button id="p0" onClick={() => setStart(start === ${first} ? ${second} : ${first})}>drive</button>`
      : "";
    if (plan.driven.toggle) clicks.push("#p0");
    lines.push(
      `function Root() {\n  const [start, setStart] = useState(${first});\n  return <div data-root>${toggle}<App start={start} /></div>;\n}`,
    );
    root = "Root";
  }

  // Walk every button once in a shuffled order, then revisit a couple —
  // repeated mutation is where state drift shows.
  const order = [...clicks];
  for (let i = order.length - 1; i > 0; i--) {
    const j = ctx.int(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  const extra = clicks.length ? [clicks[ctx.int(clicks.length)], clicks[ctx.int(clicks.length)]] : [];

  return {
    plan,
    source: lines.join("\n\n"),
    root,
    islands,
    bridged: context(plan.seed ^ 0x51ed2701).chance(0.4) ? ["App"] : [],
    clicks: [...order, ...extra],
    serverSafe: islands.length === 0,
    hasEffects: plan.effects,
  };
}

export function generate(seed: number): FuzzCase {
  return realize(makePlan(seed));
}

/**
 * Plans one knockout simpler than `plan`, in a fixed order. The shrinker
 * re-verifies every candidate against the oracle, so these only have to be
 * *plausible* simplifications, not behavior-preserving ones.
 */
export function shrinkCandidates(plan: FuzzPlan): FuzzPlan[] {
  const candidates: FuzzPlan[] = [];
  const knock = (edit: Partial<FuzzPlan>) => candidates.push({ ...plan, ...edit });
  if (plan.island) knock({ island: false });
  if (plan.grandchild) knock({ grandchild: false });
  if (plan.context) knock({ context: false });
  if (plan.effects) knock({ effects: false });
  if (plan.wrap) knock({ wrap: false });
  if (plan.presence) knock({ presence: false });
  if (plan.child) knock({ child: false, grandchild: false, context: false });
  if (plan.hook?.nested) knock({ hook: { ...plan.hook, nested: false } });
  if (plan.hook) knock({ hook: null });
  if (plan.driven?.toggle) knock({ driven: { ...plan.driven, toggle: false } });
  if (plan.driven) knock({ driven: null });
  if (plan.reorder) knock({ reorder: false });
  if (plan.stateCount === 2) knock({ stateCount: 1 });
  if (plan.spread) knock({ spread: false });
  return candidates;
}
