import { describe, expect, it } from "vitest";
import { claimContainer } from "../src/runtime/dom.js";

/**
 * This file must not import `src/runtime/hydrate.js`, directly or through
 * anything else: registering the hydration hooks is a module side effect, and
 * the case under test is precisely a build where that module was never loaded.
 * Vitest isolates module registries per file, so importing it elsewhere is fine.
 *
 * The behaviour matters because the alternative is worse than an error. Server
 * markup is already on the page; building over it would produce a page that
 * looks right, silently rebuilt rather than adopted, with the missing import
 * never noticed.
 */
describe("adopting server markup without the hydration module", () => {
  it("names the missing import instead of rebuilding over the markup", () => {
    const container = document.createElement("div");
    container.innerHTML = "<p>server</p>";
    expect(() => claimContainer(container)).toThrow(/react-fgr\/runtime\/hydrate/);
  });
});
