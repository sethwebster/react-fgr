/**
 * Seeded generator of idiomatic React fixtures for the differential fuzzer.
 *
 * Every wild crash so far was a value crossing a seam in a shape nobody wrote
 * a test for: a whole props object forwarded into a hook, a string method on
 * a hook result inside a block-bodied map callback, a verbatim component
 * calling a compiled hook, children through a bridge, an island between two
 * native siblings. This generator produces those families on purpose and
 * composes them randomly, so the differential harness walks seam shapes
 * nobody anticipated — including us.
 *
 * Determinism is the contract: a case is a pure function of its seed, and a
 * failure reports the seed plus the generated source, which reproduces it
 * exactly (`FGR_FUZZ_SEED=<seed>`).
 */

export interface FuzzCase {
  seed: number;
  source: string;
  /** Units expected to island (bailout by construction). */
  islands: string[];
  /** Components to also run through the bridge arm. */
  bridged: string[];
  /** Button selectors clicked in order; engines compare after each. */
  clicks: string[];
  /** No islands: the server-parity leg can run (legacy renderToString cannot nest components). */
  serverSafe: boolean;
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
  random: () => number;
  pick<T>(options: T[]): T;
  chance(p: number): boolean;
  int(max: number): number;
  nextId(): number;
}

function context(seed: number): Ctx {
  const random = rng(seed);
  let ids = 0;
  return {
    random,
    pick: (options) => options[Math.floor(random() * options.length)],
    chance: (p) => random() < p,
    int: (max) => Math.floor(random() * max),
    nextId: () => ids++,
  };
}

/** A reactive value the fixture owns: its kind decides which operations are legal. */
interface Value {
  kind: "string" | "number" | "boolean" | "list";
  /** Expression reading the current value inside a component body. */
  read: string;
  /** Statement mutating it, for a button handler; null for derived values. */
  mutate: string | null;
}

const STRING_POOL = [`"alpha"`, `"beta-9"`, `"/letters/1"`, `""`, `"café"`];
const LIST_POOL = [`["a", "b", "c"]`, `["/x", "/y"]`, `[]`, `["one"]`];

/** A useState-backed value plus the source lines declaring it. */
function stateValue(ctx: Ctx, lines: string[]): Value {
  const n = ctx.nextId();
  const kind = ctx.pick(["string", "number", "boolean", "list"] as const);
  const name = `v${n}`;
  const setter = `setV${n}`;
  if (kind === "string") {
    const initial = ctx.pick(STRING_POOL);
    // Lazy initializers are a shape of their own.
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
  return {
    kind: "list",
    read: name,
    // Functional updates over arrays are the letters crash's family; both forms.
    mutate: ctx.chance(0.5) ? `${setter}((xs) => [...xs, "n" + xs.length])` : `${setter}(${name}.slice(1))`,
  };
}

/** An expression rendering `value` idiomatically for its kind. */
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
      // Expression and block-bodied map callbacks — the Nav crash family —
      // plus leading declarations in the block form.
      const body = ctx.pick([
        `(${item}) => <li key={${item}}>{${item}}</li>`,
        `(${item}) => { return <li key={${item}}>{${item}.startsWith("/") ? "@" : ""}{${item}}</li>; }`,
        `(${item}) => { const wide = ${item}.length > 1; return <li key={${item}}>{wide ? "+" : "-"}{${item}}</li>; }`,
      ]);
      return ctx.pick([`{${value.read}.join(",")}`, `{${value.read}.length}`, `<ul>{${value.read}.map(${body})}</ul>`]);
    }
  }
}

/** A custom hook exercising one of the seam-critical parameter/return styles. */
function customHook(
  ctx: Ctx,
  lines: string[],
): { call: (propsExpr: string) => string; binding: string; value: Value; style: "whole-props" | "destructured" | "value" } {
  const n = ctx.nextId();
  const hook = `useThing${n}`;
  const style = ctx.pick(["whole-props", "destructured", "value"] as const);
  const returns = ctx.pick(["object", "array"] as const);
  const inner: string[] = [];
  // The state the hook owns; initialized from its input — the letters shape.
  const kind = ctx.pick(["string", "list"] as const);
  const fallback = kind === "string" ? `"seed"` : `["s0", "s1"]`;
  if (style === "whole-props") {
    inner.push(`const [held, setHeld] = useState(options.start ?? ${fallback});`);
  } else if (style === "destructured") {
    inner.push(`const [held, setHeld] = useState(start ?? ${fallback});`);
  } else {
    inner.push(`const [held, setHeld] = useState(start ?? ${fallback});`);
  }
  // Unique appended items: duplicate keys are a user error React only warns
  // about while this runtime throws by policy — not a differential's business.
  const bump = kind === "string" ? `setHeld((s) => s + ".")` : `setHeld((xs) => [...xs, "h" + xs.length])`;
  const params = style === "whole-props" ? "options" : style === "destructured" ? "{ start }" : "start";
  const body = inner.join("\n  ");
  if (returns === "object") {
    lines.push(`function ${hook}(${params}) {\n  ${body}\n  return { held, bump: () => ${bump} };\n}`);
    return {
      call: (propsExpr) => `${hook}(${propsExpr})`,
      binding: `const { held, bump } = `,
      value: { kind, read: "held", mutate: "bump()" },
      style,
    };
  }
  lines.push(`function ${hook}(${params}) {\n  ${body}\n  return [held, () => ${bump}];\n}`);
  return {
    call: (propsExpr) => `${hook}(${propsExpr})`,
    binding: `const [held, bump] = `,
    value: { kind, read: "held", mutate: "bump()" },
    style,
  };
}

/** One generated case. */
export function generate(seed: number): FuzzCase {
  const ctx = context(seed);
  const lines: string[] = [];
  const clicks: string[] = [];
  const islands: string[] = [];

  // Optional island unit: the rest-spread bails it out by construction, and a
  // native parent renders it as a React island between native siblings — the
  // round-five family.
  const withIsland = ctx.chance(0.35);
  if (withIsland) {
    islands.push("Badge");
    lines.push(`function Badge({ label, ...rest }) {\n  return <em data-badge {...rest}>{label}</em>;\n}`);
  }

  // Optional child component taking props in one of the hand-off styles.
  const withChild = ctx.chance(0.6);
  if (withChild) {
    const style = ctx.pick(["direct", "renamed", "default"] as const);
    const params = style === "direct" ? "{ text, count }" : style === "renamed" ? "{ text: label, count: total }" : '{ text = "none", count = 0 }';
    const a = style === "renamed" ? "label" : "text";
    const b = style === "renamed" ? "total" : "count";
    lines.push(
      `function Child(${params}) {\n  return <span data-child>{${a}.startsWith("a") ? "A" : "z"}:{${b} + 1}</span>;\n}`,
    );
  }

  // Optional wrapper taking children — the footer family (exercised hardest
  // by the bridge arm, where children cross the React-to-compiled seam).
  const withWrap = ctx.chance(0.4);
  if (withWrap) {
    lines.push(`function Wrap({ children }) {\n  return <div data-wrap>{children}</div>;\n}`);
  }

  // The custom hook, called by App with the chosen argument shape. A shape
  // that reads `props` forces App to take the whole props object — the
  // letters family end to end.
  const withHook = ctx.chance(0.7);
  const hookParts: string[] = [];
  let hookRender = "";
  let hookReadsProps = false;
  if (withHook) {
    const hook = customHook(ctx, lines);
    // The argument shape must agree with the hook's parameter style: an
    // object-taking hook gets the whole props object, an object literal, or a
    // field projection; a value-taking hook gets a bare value or a single
    // (undefined at the root) prop field. A literal must match the hook's
    // kind; prop reads are `undefined` at the root and take the fallback.
    const pool = hook.value.kind === "string" ? STRING_POOL : LIST_POOL;
    let propsExpr: string;
    if (hook.style === "value") {
      propsExpr = ctx.chance(0.5) ? ctx.pick(pool) : "props.start";
      hookReadsProps = propsExpr === "props.start";
    } else {
      const caller = ctx.pick(["whole-props", "literal", "prop-field"] as const);
      hookReadsProps = caller !== "literal";
      propsExpr = caller === "whole-props" ? "props" : caller === "literal" ? `{ start: ${ctx.pick(pool)} }` : `{ start: props.start }`;
    }
    hookParts.push(`${hook.binding}${hook.call(propsExpr)};`);
    hookRender = renderOf(ctx, hook.value);
    const id = `b${clicks.length}`;
    clicks.push(`#${id}`);
    hookRender += `<button id="${id}" onClick={() => ${hook.value.mutate}}>go</button>`;
  }

  // App-local state: one or two values, each with a mutating button.
  const stateCount = 1 + ctx.int(2);
  const appLines: string[] = [];
  const values: Value[] = [];
  for (let i = 0; i < stateCount; i++) values.push(stateValue(ctx, appLines));
  let body = "";
  for (const value of values) {
    body += renderOf(ctx, value);
    if (value.mutate) {
      const id = `b${clicks.length}`;
      clicks.push(`#${id}`);
      body += `<button id="${id}" onClick={() => ${value.mutate}}>m</button>`;
    }
  }

  if (withChild) {
    const text = values.find((v) => v.kind === "string")?.read ?? `"abc"`;
    const count = values.find((v) => v.kind === "number")?.read ?? "5";
    body += `<Child text={${text}} count={${count}} />`;
  }
  if (withIsland) {
    const label = values.find((v) => v.kind === "string")?.read ?? `"isl"`;
    // Island between native siblings: something native must follow it.
    body += `<Badge label={${label}} /><i data-after>after</i>`;
  }
  if (withWrap) {
    const inner = values[0] ? renderOf(ctx, values[0]) : `"w"`;
    body += `<Wrap><b data-kid>${inner}</b></Wrap>`;
  }

  // A hook shape that reads `props` requires App to take the whole object;
  // otherwise both parameter styles are valid fixtures.
  const appParams = hookReadsProps || ctx.chance(0.5) ? "props" : "{ start }";
  // `props`/`start` may go unused; both are valid fixture shapes.
  lines.push(
    `function App(${appParams}) {\n  ${appLines.join("\n  ")}\n  ${hookParts.join("\n  ")}\n  return (\n    <section data-app>\n      ${hookRender}${body}\n    </section>\n  );\n}`,
  );

  // Clicks: walk every button once in a shuffled order, then hit a random
  // couple again — state after repeated mutation is where drift shows.
  const order = [...clicks];
  for (let i = order.length - 1; i > 0; i--) {
    const j = ctx.int(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  const extra = clicks.length ? [clicks[ctx.int(clicks.length)], clicks[ctx.int(clicks.length)]] : [];

  return {
    seed,
    source: lines.join("\n\n"),
    islands,
    bridged: ctx.chance(0.4) ? ["App"] : [],
    clicks: [...order, ...extra],
    serverSafe: islands.length === 0,
  };
}
