// @vitest-environment node
/**
 * The `@react-fgr/next` loader's decisions, at the unit level.
 *
 * The first real app compiled through the loader crashed on
 * `pathname.startsWith is not a function`: its Nav unit bailed out to React
 * (a then-unsupported block-bodied `.map` callback) while the module-level
 * `next/navigation` rewrite still pointed React-mode code at the
 * accessor-convention adapter. Convention must follow unit truth — these tests
 * pin the routing rules.
 */
import { existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const built = existsSync(join(repositoryRoot, "packages/next/dist/index.js"));

const load = () => import(join(repositoryRoot, "packages/next/dist/index.js"));

const input = (filename: string) =>
  ({ filename, layer: "ssr", isServer: true, bundler: "turbopack", logGraph: false }) as const;

describe.skipIf(!built)("the Next loader's convention routing", () => {
  it("adapts a native module: import rewritten, context preamble injected", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      `"use client";
      import { usePathname } from "next/navigation";
      export function Where() {
        const pathname = usePathname();
        return <p>{pathname}</p>;
      }
      `,
      input("/tmp/where.tsx"),
    );
    expect(out?.code).toContain("@react-fgr/next/navigation");
    expect(out?.code).toContain("_$fgrProvideNav(");
    expect(out?.code).not.toMatch(/from\s*["']next\/navigation["']/);
  });

  it("leaves the whole module on React when an adapted module holds a bailout unit", async () => {
    const { transformForNext } = await load();
    // `Gallery` bails (JSX in an arbitrary expression) and runs on React —
    // React-mode code must call React's own next/navigation, so the module
    // gets no rewrite at all. This is the exact crash shape from the first
    // real app: pathname.startsWith on an accessor.
    const out = transformForNext(
      `"use client";
      import { usePathname } from "next/navigation";
      export function Where() {
        const pathname = usePathname();
        return <p>{pathname}</p>;
      }
      export function Gallery({ items }) {
        return <div>{wrap(<i>x</i>)}</div>;
      }
      `,
      input("/tmp/mixed.tsx"),
    );
    expect(out?.code).toBeNull();
    expect(out?.warnings.join("\n")).toContain("stays on React");
  });

  it("keeps adapting a module whose only React-mode code is a class, which cannot call hooks", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      `"use client";
      import { Component } from "react";
      import { usePathname } from "next/navigation";
      export function Where() {
        const pathname = usePathname();
        return <p>{pathname}</p>;
      }
      export class Legacy extends Component {
        render() { return <p>old</p>; }
      }
      `,
      input("/tmp/classy.tsx"),
    );
    expect(out?.code).toContain("@react-fgr/next/navigation");
  });

  it("compiles the real-world nav shape natively, unwrapping the pathname everywhere", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      `"use client";
      import { usePathname } from "next/navigation";
      const links = [{ name: "Home", href: "/" }, { name: "Letters", href: "/letters/1" }];
      export function Nav() {
        const pathname = usePathname();
        const here = pathname === "/letters/1";
        return (
          <nav data-here={here}>
            {links.map((link) => {
              const isActive = pathname === link.href || (link.href !== "/" && pathname.startsWith(link.href));
              return <a key={link.href} className={isActive ? "on" : ""}>{link.name}</a>;
            })}
          </nav>
        );
      }
      `,
      input("/tmp/nav.tsx"),
    );
    expect(out?.code).not.toBeNull();
    expect(out?.warnings.filter((w: string) => w.startsWith("error"))).toEqual([]);
    // Every read of the hook value is an unwrapped call — the emitted code
    // never lets the raw accessor reach a string position.
    expect(out?.code).toContain("pathname().startsWith(");
    expect(out?.code).not.toMatch(/[^(]pathname\.startsWith/);
  });
});
