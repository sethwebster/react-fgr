/**
 * Vite plugin. Compiles `.jsx`/`.tsx` through the reactive pipeline instead of
 * a JSX transform, so React source runs on the signal runtime.
 */

import { compile, describeGraph, type Diagnostic, type ManifestSet } from "./compiler/index.js";

export interface PluginOptions {
  /** Files to compile. Defaults to every `.jsx`/`.tsx` outside `node_modules`. */
  include?: (id: string) => boolean;
  runtimeModule?: string;
  /** Module specifier for the React compatibility boundary, used by bailouts. */
  reactCompatModule?: string;
  /** Print the recovered dependency graph for each file. */
  logGraph?: boolean;
  /** Hook shape declarations for external packages, keyed by specifier. */
  manifests?: ManifestSet;
}

export default function reactFgr(options: PluginOptions = {}) {
  const include = options.include ?? ((id: string) => /\.[jt]sx$/.test(id) && !id.includes("node_modules"));

  return {
    name: "react-fgr",
    enforce: "pre" as const,

    transform(this: { warn(message: string): void }, code: string, id: string) {
      const [filename] = id.split("?");
      if (!include(filename)) return null;

      const result = compile(code, {
        filename,
        runtimeModule: options.runtimeModule ?? "react-fgr/runtime",
        reactCompatModule: options.reactCompatModule ?? "react-fgr/runtime/react",
        manifests: options.manifests,
      });

      for (const diagnostic of result.diagnostics) this.warn(format(diagnostic, filename));

      if (options.logGraph) console.log(`\n${filename}\n${describeGraph(result.ir)}\n`);

      return { code: result.code, map: null };
    },
  };
}

function format(diagnostic: Diagnostic, filename: string): string {
  const where = diagnostic.line ? `${filename}:${diagnostic.line}:${diagnostic.column ?? 0}` : filename;
  const unit = diagnostic.component ? ` in ${diagnostic.component}` : "";
  return `[${diagnostic.code}] ${where}${unit} — ${diagnostic.message}`;
}
