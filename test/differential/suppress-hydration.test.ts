import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { renderToString } from "../../src/runtime/server.js";
import { hydrate } from "../../src/runtime/hydrate.js";
import * as React from "react";
import { renderToString as reactServer } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";

/**
 * `suppressHydrationWarning` is the developer saying a divergence between
 * server and client is intended — a clock, a locale-formatted number.
 *
 * Without it a mismatch throws, which is deliberate: silently rebuilding turns
 * a divergence into a page that merely renders slowly. With it the server's
 * text is kept and nothing is reported, which is what React does. Note the two
 * differ in *which* value survives: React keeps the server's when suppressed
 * and takes the client's when not, so both halves are asserted.
 */

/** Compiled `hydratable`, as any application with a server side must be. */
function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = result.ir.components.map((c) => c.name);
  const factory = new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`);
  return { ...result, exports: factory({ ...runtime, ...reactCompat, React }) as Record<string, any> };
}

const hydrateOurs = (source: string, server: unknown, client: unknown) => {
  const { exports } = build(source);
  const host = document.createElement("div");
  document.body.appendChild(host);
  host.innerHTML = renderToString(() => (exports.C as any)({ now: server }));
  try {
    const dispose = hydrate(() => (exports.C as any)({ now: client }), host);
    const html = host.innerHTML;
    dispose();
    host.remove();
    return { outcome: "hydrated", html };
  } catch (error) {
    const html = host.innerHTML;
    host.remove();
    return { outcome: "threw", html, message: String(error) };
  }
};

const hydrateReact = async (element: (now: string) => React.ReactElement, server: string, client: string) => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  host.innerHTML = reactServer(element(server));
  const problems: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => problems.push(String(args[0]));
  try {
    await React.act(async () => { hydrateRoot(host, element(client)); });
  } finally {
    console.error = original;
  }
  const html = host.innerHTML;
  host.remove();
  return { html, reported: problems.length > 0 };
};

describe("a subtree marked suppressHydrationWarning", () => {
  const SOURCE = `export function C({ now }) { return <p id="t" suppressHydrationWarning>{now}</p>; }`;
  const element = (now: string) => React.createElement("p", { id: "t", suppressHydrationWarning: true }, now);

  it("hydrates a genuine difference, keeping the server's text as React does", async () => {
    const ours = hydrateOurs(SOURCE, "12:00", "12:05");
    const theirs = await hydrateReact(element, "12:00", "12:05");
    expect(ours.outcome).toBe("hydrated");
    expect(ours.html).toBe(theirs.html);
    expect(theirs.html).toContain("12:00");
    expect(theirs.reported).toBe(false);
  });

  it("does not put the marker in the server's markup", () => {
    const { exports } = build(SOURCE);
    const html = renderToString(() => (exports.C as any)({ now: "12:00" }));
    expect(html).toBe(reactServer(element("12:00")));
    expect(html).not.toContain("suppress");
  });

  it("does not put the marker in the client's DOM either", () => {
    const { exports } = build(SOURCE);
    const host = document.createElement("div");
    document.body.appendChild(host);
    host.innerHTML = renderToString(() => (exports.C as any)({ now: "12:00" }));
    const dispose = hydrate(() => (exports.C as any)({ now: "12:00" }), host);
    expect(host.innerHTML).not.toContain("suppress");
    dispose();
    host.remove();
  });
});

describe("a subtree that is not marked", () => {
  const SOURCE = `export function C({ now }) { return <p id="t">{now}</p>; }`;

  it("still refuses, because an unintended divergence should be loud", () => {
    const ours = hydrateOurs(SOURCE, "12:00", "12:05");
    expect(ours.outcome).toBe("threw");
    expect(ours.message).toContain("hydration mismatch");
  });

  it("leaves the server's markup on screen rather than a blank page", () => {
    // The children come out before claiming begins, so a refusal used to empty
    // the container. Loud is the policy; blank was collateral.
    const ours = hydrateOurs(SOURCE, "12:00", "12:05");
    expect(ours.html).toContain("12:00");
  });
});
