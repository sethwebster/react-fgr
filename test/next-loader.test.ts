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
import { beforeAll, describe, expect, it } from "vitest";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const built = existsSync(join(repositoryRoot, "packages/next/dist/index.js"));

const load = () => import(join(repositoryRoot, "packages/next/dist/index.js"));

const input = (filename: string, extra: Record<string, unknown> = {}) =>
  ({ filename, layer: "ssr", isServer: true, bundler: "turbopack", logGraph: false, ...extra }) as const;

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

describe.skipIf(!built)("the minimal ownership-plan tracer (#48/#49)", () => {
  let root: string;
  let hookPath: string;
  let defaultHookPath: string;
  const includePolicy = {
    kind: "regex",
    source: "^(?!.*use-thing\\.ts$).*$",
    flags: "",
  } as const;

  beforeAll(async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    root = await mkdtemp(join(tmpdir(), "fgr-ownership-plan-"));
    hookPath = join(root, "use-thing.ts");
    defaultHookPath = join(root, "use-default-thing.ts");
    await writeFile(
      hookPath,
      `"use client";
       import { useState } from "react";
       export function useThing() {
         const [value] = useState(1);
         return { value };
       }
      `,
    );
    await writeFile(
      defaultHookPath,
      `"use client";
       import { useState } from "react";
       export default function useDefaultThing() {
         const [value] = useState(1);
         return { value };
       }
      `,
    );
  });

  const fallbackImporter = `"use client";
    import { useThing } from "./use-thing";
    import { useForeign } from "foreign-hooks";
    export function Mixed() {
      const { value } = useThing();
      const foreign = useForeign();
      return <p>{value}{foreign}</p>;
    }
  `;

  it("treats an excluded sibling as React in every resolver and records the causes", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      fallbackImporter,
      input(join(root, "excluded-importer.tsx"), { includePolicy }),
    );
    expect(out?.code).toBeNull();
    expect(out?.dependencies).toContain(hookPath);
    expect(out?.plan).toContain('"owner": "react"');
    expect(out?.plan).toContain("explicit-exclude");
  });

  it("keeps an excluded importer on React and refuses its compiled-hook edge", async () => {
    const { transformForNext } = await load();
    const excluded = { kind: "regex", source: "^(?!.*excluded-current\\.tsx$).*$", flags: "" } as const;
    const plain = transformForNext(
      `"use client"; export function Plain() { return <p>react</p>; }`,
      input(join(root, "excluded-current.tsx"), { includePolicy: excluded }),
    );
    expect(plain?.code).toBeNull();
    expect(plain?.plan).toContain("explicit-exclude");

    try {
      transformForNext(
        fallbackImporter,
        input(join(root, "excluded-current.tsx"), { includePolicy: excluded }),
      );
      throw new Error("expected the ownership refusal");
    } catch (error) {
      expect((error as Error).message).toMatch(/stays on React \(explicit-exclude\).*compiled hook/s);
      expect((error as Error & { reactFgrDependencies?: string[] }).reactFgrDependencies).toContain(hookPath);
    }
  });

  it("runs compiled-hook validation before an adapted-bailout return", async () => {
    const { transformForNext } = await load();
    expect(() => transformForNext(
      `"use client";
       import { usePathname } from "next/navigation";
       import { useThing } from "./use-thing";
       export function Mixed() {
         const pathname = usePathname();
         const { value } = useThing();
         return <p>{wrap(<i>{pathname}{value}</i>)}</p>;
       }
      `,
      input(join(root, "adapted-importer.tsx")),
    )).toThrow(/stays on React \(adapted-bailout\).*compiled hook/s);
  });

  it("refuses a namespace call into a compiled sibling hook before React fallback", async () => {
    const { transformForNext } = await load();
    expect(() => transformForNext(
      `"use client";
       import * as Hooks from "./use-thing";
       import { useForeign } from "foreign-hooks";
       export function Mixed() {
         const { value } = Hooks.useThing();
         const foreign = useForeign();
         return <p>{value}{foreign}</p>;
       }
      `,
      input(join(root, "namespace-importer.tsx")),
    )).toThrow(/stays on React \(hook-island\).*compiled hook/s);
  });

  it("does not mistake a shadowed namespace for the imported compiled hook", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      `"use client";
       import * as Hooks from "./use-thing";
       import { useForeign } from "foreign-hooks";
       const invoke = (Hooks) => Hooks.useThing();
       export function Mixed() {
         const foreign = useForeign();
         return <p>{invoke({ useThing: () => 1 })}{foreign}</p>;
       }
      `,
      input(join(root, "shadowed-namespace.tsx")),
    );
    expect(out?.code).toBeNull();
    expect(out?.dependencies).not.toContain(hookPath);
  });

  it("resolves a default hook export for native calls and React-fallback refusal", async () => {
    const { transformForNext } = await load();
    const native = transformForNext(
      `"use client";
       import useRenamed from "./use-default-thing";
       export function Native() {
         const { value } = useRenamed();
         return <p>{value}</p>;
       }
      `,
      input(join(root, "default-native.tsx")),
    );
    expect(native?.code).not.toBeNull();
    expect(native?.warnings.join("\n")).not.toContain("cross-module-hook");
    expect(native?.dependencies).toContain(defaultHookPath);

    expect(() => transformForNext(
      `"use client";
       import useRenamed from "./use-default-thing";
       import { useForeign } from "foreign-hooks";
       export function Mixed() {
         const { value } = useRenamed();
         const foreign = useForeign();
         return <p>{value}{foreign}</p>;
       }
      `,
      input(join(root, "default-fallback.tsx")),
    )).toThrow(/stays on React \(hook-island\).*compiled hook/s);
  });

  it("emits the same canonical plan in importer-first and exporter-first order", async () => {
    const { transformForNext } = await load();
    const orderImporter = `"use client";
      import { useThing } from "./use-thing";
      export function Ordered() {
        const { value } = useThing();
        return <p>{value}</p>;
      }
    `;
    const importerFirst = transformForNext(orderImporter, input(join(root, "order-importer.tsx")));
    transformForNext(await (await import("node:fs/promises")).readFile(hookPath, "utf8"), input(hookPath));
    const exporterFirst = transformForNext(orderImporter, input(join(root, "order-importer.tsx")));
    expect(exporterFirst?.plan).toBe(importerFirst?.plan);
    const webpack = transformForNext(orderImporter, { ...input(join(root, "order-importer.tsx")), bundler: "webpack" });
    expect(webpack?.plan).toBe(importerFirst?.plan);
  });

  it("relinks after a sibling ownership-changing edit", async () => {
    const { readFile, writeFile } = await import("node:fs/promises");
    const { transformForNext } = await load();
    expect(() => transformForNext(fallbackImporter, input(join(root, "edit-importer.tsx")))).toThrow(/compiled hook/);
    const compiled = await readFile(hookPath, "utf8");
    await writeFile(hookPath, compiled.replace('"use client";', ""));
    expect(() => transformForNext(fallbackImporter, input(join(root, "edit-importer.tsx")))).not.toThrow();
    await writeFile(hookPath, compiled);
  });
});

describe.skipIf(!built)("a component imported from a React-fallback sibling (#59)", () => {
  let root: string;

  beforeAll(async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    root = await mkdtemp(join(tmpdir(), "fgr-fallback-sibling-"));
    await writeFile(
      join(root, "reasoning.tsx"),
      `"use client";
       import { useForeign } from "foreign-hooks";
       export function Reasoning() {
         const value = useForeign();
         return <p>{value}</p>;
       }
      `,
    );
    await writeFile(
      join(root, "reasoning-on-demand.tsx"),
      `"use client";
       import { useForeign } from "foreign-hooks";
       export function Reasoning() {
         const value = useForeign();
         return <p>{value}</p>;
       }
      `,
    );
  });

  it("islands the ordinary export instead of importing a raw export the fallback never emits", async () => {
    const { transformForNext } = await load();
    const sibling = transformForNext(
      await (await import("node:fs/promises")).readFile(join(root, "reasoning.tsx"), "utf8"),
      input(join(root, "reasoning.tsx")),
    );
    expect(sibling?.code).toBeNull();
    expect(sibling?.warnings.join("\n")).toContain("hook-island");

    const importer = transformForNext(
      `"use client";
       import { Reasoning } from "./reasoning";
       export function MessageReasoning() { return <Reasoning />; }
      `,
      input(join(root, "message-reasoning.tsx")),
    );

    expect(importer?.code).not.toContain("__fgr$raw$Reasoning");
    expect(importer?.code).toMatch(/island\(/);
  });

  it("makes the same decision when the importer is transformed first", async () => {
    const { transformForNext } = await load();
    const importer = transformForNext(
      `"use client";
       import { Reasoning } from "./reasoning-on-demand";
       export function MessageReasoning() { return <Reasoning />; }
      `,
      input(join(root, "message-reasoning-on-demand.tsx")),
    );

    expect(importer?.code).not.toContain("__fgr$raw$Reasoning");
    expect(importer?.code).toMatch(/island\(/);
  });
});

describe.skipIf(!built)("tsconfig paths aliases", () => {
  let root: string;

  beforeAll(async () => {
    const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    root = await mkdtemp(join(tmpdir(), "fgr-alias-"));
    await mkdir(join(root, "src/components"), { recursive: true });
    await mkdir(join(root, "src/lib"), { recursive: true });
    await mkdir(join(root, "node_modules/ui-kit"), { recursive: true });
    // JSONC on purpose: comments and a trailing comma, and an extends chain —
    // the parser must read tsconfig the way tsc does.
    await writeFile(
      join(root, "tsconfig.base.json"),
      `{ "compilerOptions": { "baseUrl": "." } }`,
    );
    await writeFile(
      join(root, "tsconfig.json"),
      `{
        // application aliases
        "extends": "./tsconfig.base",
        "compilerOptions": {
          "paths": {
            "@/*": ["./src/*"],
            "ui/*": ["./node_modules/ui-kit/*"],
          },
        },
      }`,
    );
    await writeFile(
      join(root, "src/components/spot.tsx"),
      `"use client";
      import { useState } from "react";
      export function useSpot() {
        const [n, setN] = useState(0);
        return { n, setN };
      }
      export function Spot() {
        const { n } = useSpot();
        return <b>{n}</b>;
      }
      `,
    );
    await writeFile(
      join(root, "src/components/plain.tsx"),
      `export function Plain() { return <i>plain</i>; }\n`,
    );
    await writeFile(join(root, "node_modules/ui-kit/button.tsx"), `export function Button() { return <button/>; }\n`);
  });

  it("compiles an aliased sibling hook and component natively", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      `"use client";
      import { useSpot, Spot } from "@/components/spot";
      export function Caller() {
        const { n } = useSpot();
        return <p>{n}<Spot /></p>;
      }
      `,
      input(join(root, "src/components/caller.tsx")),
    );
    expect(out?.code).not.toBeNull();
    // The hook is the win: it compiles in the compiled convention instead of
    // becoming a hook island that drags the whole module back to React.
    expect(out?.warnings.join("\n")).not.toContain("hook-island");
    expect(out?.code).toContain("useSpot(");
    // The component call compiles direct (issue #36): the sibling's seam
    // exports its raw compiled unit under a mangled name, and a compiled
    // importer binds that instead of islanding the bridge. What the alias buys
    // is recognition: no foreign-package warning, and the sibling plus the
    // tsconfig chain become bundler dependencies.
    expect(out?.code).toContain('import { __fgr$raw$Spot as _$raw_Spot } from "@/components/spot"');
    expect(out?.code).toContain("_$raw_Spot({");
    expect(out?.code).not.toContain("island(Spot");
    expect(out?.warnings.join("\n")).not.toContain("foreign-component");
    expect(out?.dependencies).toContain(join(root, "src/components/spot.tsx"));
    expect(out?.dependencies).toContain(join(root, "tsconfig.json"));
    expect(out?.dependencies).toContain(join(root, "tsconfig.base.json"));
  });

  it("islands an aliased module without the client directive", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      `"use client";
      import { Plain } from "@/components/plain";
      export function Wrap() { return <div><Plain /></div>; }
      `,
      input(join(root, "src/components/wrap.tsx")),
    );
    expect(out?.code).toContain("island(Plain");
  });

  it("refuses an alias that lands in node_modules — a remapped package is not application code", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      `"use client";
      import { Button } from "ui/button";
      export function Bar() { return <div><Button /></div>; }
      `,
      input(join(root, "src/components/bar.tsx")),
    );
    expect(out?.warnings.join("\n")).toContain("foreign-component");
    expect(out?.code).toContain("island(Button");
  });

  it("leaves a genuine bare package foreign", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      `"use client";
      import { Widget } from "some-widget-kit";
      export function Baz() { return <div><Widget /></div>; }
      `,
      input(join(root, "src/components/baz.tsx")),
    );
    expect(out?.warnings.join("\n")).toContain("foreign-component");
    expect(out?.code).toContain("island(Widget");
  });

  it("refuses a React-fallback module consuming a compiled hook through an alias", async () => {
    const { transformForNext } = await load();
    // useSyncExternalStoreish foreign hook forces the hook-island fallback;
    // the aliased compiled hook is then the forbidden seam, named by path.
    expect(() =>
      transformForNext(
        `"use client";
        import { useSpot } from "@/components/spot";
        import { useWhatever } from "not-a-real-package";
        export function Mixed() {
          const { n } = useSpot();
          const w = useWhatever();
          return <p>{n}{w}</p>;
        }
        `,
        input(join(root, "src/components/mixed.tsx")),
      ),
    ).toThrow(/compiled hook/);
  });
});

describe.skipIf(!built)("the next/link adapter", () => {
  it("compiles Link natively and rewrites the import to the adapter", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      `"use client";
      import Link from "next/link";
      export function Nav() {
        return <nav><Link href="/about" prefetch={false}>About</Link></nav>;
      }
      `,
      input("/tmp/nav-link.tsx"),
    );
    expect(out?.code).not.toBeNull();
    expect(out?.warnings.join("\n")).not.toContain("foreign-component");
    expect(out?.code).not.toContain("island(Link");
    expect(out?.code).toContain("@react-fgr/next/link");
    expect(out?.code).not.toMatch(/from\s*["']next\/link["']/);
  });

  it("keeps the real next/link when a named export is imported alongside", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      `"use client";
      import Link, { useLinkStatus } from "next/link";
      export function Status() {
        const status = useLinkStatus();
        return <p><Link href="/x">x</Link>{String(status)}</p>;
      }
      `,
      input("/tmp/nav-status.tsx"),
    );
    // No adapter for useLinkStatus: the module keeps the real package, and
    // Link islands as any foreign component would.
    expect(out?.code === null || !out.code.includes("@react-fgr/next/link")).toBe(true);
  });
});

describe.skipIf(!built)("the next/image adapter", () => {
  it("compiles Image natively, rewrites the import, and provides the config context", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      `"use client";
      import Image from "next/image";
      export function Logo() {
        return <Image src="/logo.png" width={32} height={32} alt="logo" />;
      }
      `,
      input("/tmp/logo-image.tsx"),
    );
    expect(out?.code).not.toBeNull();
    expect(out?.warnings.join("\n")).not.toContain("foreign-component");
    expect(out?.code).not.toContain("island(Image");
    expect(out?.code).toContain("@react-fgr/next/image");
    expect(out?.code).toContain("_$fgrProvideImage(");
    expect(out?.code).not.toMatch(/from\s*["']next\/image["']/);
  });

  it("uses the vendored config context on the webpack server", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      `"use client";
      import Image from "next/image";
      export function Logo() { return <Image src="/l.png" width={8} height={8} alt="l" />; }
      `,
      { filename: "/tmp/logo-vendored.tsx", layer: "ssr", isServer: true, bundler: "webpack", logGraph: false },
    );
    expect(out?.code).toContain("vendored/contexts/image-config-context");
  });

  it("keeps the real next/image when a named export is imported alongside", async () => {
    const { transformForNext } = await load();
    const out = transformForNext(
      `"use client";
      import Image, { getImageProps } from "next/image";
      export function Fancy() {
        const { props } = getImageProps({ src: "/x.png", width: 1, height: 1, alt: "" });
        return <Image src="/x.png" width={1} height={1} alt="" data-extra={props.src} />;
      }
      `,
      input("/tmp/fancy-image.tsx"),
    );
    expect(out?.code === null || !out.code.includes("@react-fgr/next/image")).toBe(true);
  });
});
