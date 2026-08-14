// Operation definitions shared by the correctness gate and the timed suite.
// `pre` steps are untimed preconditions; `click` is the timed action; `ready`
// is an in-page predicate (receives the `prev` capture) polled per frame.

const ROWS = "document.querySelectorAll('tbody tr').length";
const ID_AT = (i) => `document.querySelectorAll('tbody tr')[${i}]?.firstElementChild?.textContent`;
const LABEL_AT = (i) => `document.querySelectorAll('tbody tr')[${i}]?.querySelector('td.col-md-4 a')?.textContent`;

export const OPS = [
  {
    name: "create-1k",
    pre: [],
    click: "#run",
    capture: `null`,
    ready: `${ROWS} === 1000`,
  },
  {
    name: "replace-1k",
    pre: [{ click: "#run", until: `${ROWS} === 1000` }],
    click: "#run",
    capture: `${ID_AT(0)}`,
    ready: `${ROWS} === 1000 && ${ID_AT(0)} !== prev`,
  },
  {
    name: "partial-update",
    pre: [{ click: "#run", until: `${ROWS} === 1000` }],
    click: "#update",
    capture: `${LABEL_AT(0)}`,
    ready: `${LABEL_AT(0)} !== prev`,
  },
  {
    name: "select-row",
    pre: [{ click: "#run", until: `${ROWS} === 1000` }],
    click: "tbody tr:nth-child(2) td.col-md-4 a",
    capture: `null`,
    ready: `document.querySelector('tr.danger') !== null`,
  },
  {
    name: "swap-rows",
    pre: [{ click: "#run", until: `${ROWS} === 1000` }],
    click: "#swaprows",
    capture: `${ID_AT(998)}`,
    ready: `${ID_AT(1)} === prev`,
  },
  {
    name: "remove-row",
    pre: [{ click: "#run", until: `${ROWS} === 1000` }],
    click: "tbody tr:nth-child(2) a.remove",
    capture: `null`,
    ready: `${ROWS} === 999`,
  },
  {
    name: "append-1k",
    pre: [{ click: "#run", until: `${ROWS} === 1000` }],
    click: "#add",
    capture: `null`,
    ready: `${ROWS} === 2000`,
  },
  {
    name: "clear-1k",
    pre: [{ click: "#run", until: `${ROWS} === 1000` }],
    click: "#clear",
    capture: `null`,
    ready: `${ROWS} === 0`,
  },
  // 10k adversarial controls: fgr's per-row write overhead scales with row
  // count (see the mechanism table), so these are the ops most likely to show
  // fgr losing. Omitting them would flatter fgr — jsfb runs both at 10k.
  {
    name: "partial-update-10k",
    pre: [{ click: "#runlots", until: `${ROWS} === 10000` }],
    click: "#update",
    capture: `${LABEL_AT(0)}`,
    ready: `${LABEL_AT(0)} !== prev`,
  },
  {
    name: "select-row-10k",
    pre: [{ click: "#runlots", until: `${ROWS} === 10000` }],
    click: "tbody tr:nth-child(2) td.col-md-4 a",
    capture: `null`,
    ready: `document.querySelector('tr.danger') !== null`,
  },
];

/** Runs an op's preconditions on a fresh page. */
export async function runPre(page, op) {
  for (const step of op.pre) {
    await page.click(step.click);
    await page.waitForFunction(step.until, { polling: 100, timeout: 60000 });
  }
}

/**
 * Captures the prev value, clicks, waits for the ready predicate.
 * 100ms polling, not per-frame: measured duration comes from the trace, so
 * detection latency is free — in-page evaluation inside the window is not.
 */
export async function runAction(page, op) {
  const prev = await page.evaluate(`(${op.capture})`);
  await page.click(op.click);
  await page.waitForFunction(new Function("prev", `return ${op.ready}`), { polling: 100, timeout: 60000 }, prev);
}

/** The gate's scripted session: one continuous, deterministic user flow. */
export const GATE_SEQUENCE = [
  { name: "create", click: "#run", until: `${ROWS} === 1000` },
  { name: "update", click: "#update", capture: `${LABEL_AT(0)}`, until: `${LABEL_AT(0)} !== prev` },
  { name: "select", click: "tbody tr:nth-child(2) td.col-md-4 a", until: `document.querySelector('tr.danger') !== null` },
  { name: "swap", click: "#swaprows", capture: `${ID_AT(998)}`, until: `${ID_AT(1)} === prev` },
  { name: "remove", click: "tbody tr:nth-child(2) a.remove", until: `${ROWS} === 999` },
  { name: "append", click: "#add", until: `${ROWS} === 1999` },
  { name: "clear", click: "#clear", until: `${ROWS} === 0` },
  { name: "recreate", click: "#run", until: `${ROWS} === 1000` },
  // replace-on-full is a timed op, so its transition must be equivalence-gated too
  { name: "replace", click: "#run", capture: `${ID_AT(0)}`, until: `${ROWS} === 1000 && ${ID_AT(0)} !== prev` },
  { name: "select-after-replace", click: "tbody tr:nth-child(3) td.col-md-4 a", until: `document.querySelector('tr.danger') !== null` },
];
