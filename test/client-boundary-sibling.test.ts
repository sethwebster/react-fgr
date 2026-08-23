import { describe, expect, it } from "vitest";
import { dirname, resolve as resolvePath } from "node:path";
import { compile, parseModule, analyzeModule, moduleManifestOf, isClientBoundary, createSiblingResolver, rawExportNameOf } from "../src/compiler/index.js";

/**
 * Issue #36: a `"use client"` module's manifest reports every export as
 * `bailout` because its public value is the bridge — which made a compiled
 * importer island a sibling that compiled native on both sides, silently.
 * Two guarantees here: the seam now also exports the raw compiled unit under
 * a mangled name and a compiled importer binds it directly (part 2), and
 * islanding that happens *because of* the seam is reported (part 1).
 */

const BOUNDARY = `"use client";
  export default function ReadMore({ onClick, children }) {
    return <button data-testid="read-more" onClick={onClick}>{children}</button>;
  }
  export function Plain() { return <p>plain</p>; }
`;

const IMPORTER = `"use client";
  import { useState } from "react";
  import ReadMore from "./read-more";
  export default function Expandable() {
    const [open, setOpen] = useState(false);
    return <ReadMore onClick={() => setOpen(!open)}>{open ? "less" : "more"}</ReadMore>;
  }
`;

describe("a client boundary republishes its raw compiled exports", () => {
  it("exports each compiled unit under its mangled raw name, beside the bridge", () => {
    const { code, componentModes, componentBoundary } = compile(BOUNDARY, { clientBoundary: true });

    // The public seam is unchanged: bridges under the original names, and a
    // manifest that tells React importers these are React components.
    expect(componentModes).toEqual({ default: "bailout", Plain: "bailout" });
    expect(code).toMatch(/export \{ _\$bridge_ReadMore as default \}/);

    // The truth behind the seam rides beside it, for compiled importers.
    expect(componentBoundary).toEqual({ default: "native", Plain: "native" });
    expect(code).toMatch(/export \{ ReadMore as __fgr\$raw\$default, Plain as __fgr\$raw\$Plain \}/);
  });

  it("emits neither raw exports nor boundary entries outside an RSC build", () => {
    const { code, componentBoundary } = compile(BOUNDARY);
    expect(componentBoundary).toEqual({});
    expect(code).not.toContain("__fgr$raw$");
  });

  it("carries only units that actually compiled", () => {
    const { componentBoundary, componentModes } = compile(
      `"use client";
       export class Legacy extends React.Component { render() { return <p>x</p>; } }
       export function Modern() { return <p>y</p>; }
      `,
      { clientBoundary: true },
    );
    expect(componentModes).toEqual({ Legacy: "bailout", Modern: "bailout" });
    expect(componentBoundary).toEqual({ Modern: "native" });
  });
});

describe("a compiled importer of a client-boundary sibling", () => {
  it("binds the raw compiled export instead of islanding the bridge", () => {
    const { code, diagnostics } = compile(IMPORTER, {
      clientBoundary: true,
      resolveLocalComponent: () => "bailout",
      resolveLocalBoundary: () => "native",
    });

    expect(code).toMatch(/import \{ __fgr\$raw\$default as _\$raw_default \} from "\.\/read-more"/);
    expect(code).toMatch(/_\$raw_default\(\{/);
    expect(code).not.toMatch(/\bisland\(/);

    const note = diagnostics.find((diagnostic) => diagnostic.code === "client-boundary-direct");
    expect(note?.severity).toBe("info");
    expect(note?.message).toContain("./read-more");
  });

  it("islands with a warning when the raw export cannot be bound", () => {
    // A member-expression tag has no identifier binding to rewrite: the call
    // still islands, and part 1 makes the seam-induced island visible.
    const { code, diagnostics } = compile(
      `"use client";
       import Widgets from "./widgets";
       export function Panel() { return <Widgets.Item label="x" />; }
      `,
      {
        clientBoundary: true,
        resolveLocalComponent: (name) => (name === "default" ? "bailout" : null),
        resolveLocalBoundary: (name) => (name === "default" ? "native" : null),
      },
    );

    expect(code).toMatch(/island\(/);
    const warning = diagnostics.find((diagnostic) => diagnostic.code === "client-boundary-island");
    expect(warning?.severity).toBe("warning");
    expect(warning?.message).toContain("./widgets");
  });

  it("still islands a sibling that truly stayed on React, silently", () => {
    const { code, diagnostics } = compile(IMPORTER, {
      clientBoundary: true,
      resolveLocalComponent: () => "bailout",
      resolveLocalBoundary: () => null,
    });
    expect(code).toMatch(/island\(/);
    // The importer's own seam still publishes its raw export; what must be
    // absent is a raw *import* from the React sibling.
    expect(code).not.toMatch(/import \{ __fgr\$raw\$/);
    expect(diagnostics.filter((diagnostic) => diagnostic.code.startsWith("client-boundary"))).toEqual([]);
  });
});

describe("the sibling resolver carries the boundary map", () => {
  it("answers boundaryFor from an on-demand analysis of the sibling", () => {
    const files: Record<string, string> = { "/app/read-more.tsx": BOUNDARY };
    const siblings = createSiblingResolver({
      readFile: (path) => files[path] ?? null,
      resolvePath: (importer, specifier) => resolvePath(dirname(importer), specifier),
      analyze: (source, path, resolvers) => {
        const program = parseModule(source, path).program;
        return moduleManifestOf(
          program,
          analyzeModule(program, {
            resolveLocalHook: resolvers.hooks,
            resolveLocalComponent: resolvers.components,
            resolveLocalBoundary: resolvers.boundary,
          }),
          isClientBoundary(program),
        );
      },
    });

    expect(siblings.componentsFor("/app/expandable.tsx")("default", "./read-more")).toBe("bailout");
    expect(siblings.boundaryFor("/app/expandable.tsx")("default", "./read-more")).toBe("native");
    expect(siblings.boundaryFor("/app/expandable.tsx")("missing", "./read-more")).toBe(null);
  });

  it("mangles deterministically, so exporter and importer agree", () => {
    expect(rawExportNameOf("default")).toBe("__fgr$raw$default");
    expect(rawExportNameOf("ReadMore")).toBe("__fgr$raw$ReadMore");
  });
});
