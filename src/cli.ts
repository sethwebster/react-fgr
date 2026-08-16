import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import {
  analyzeModule,
  compile,
  createSiblingResolver,
  describeGraph,
  moduleManifestOf,
  parseModule,
} from "./compiler/index.js";
import { formatDiagnostic, isFatal } from "./compiler/diagnostics.js";

const USAGE = `rfx — compile React source into fine-grained reactive code

  rfx <file>              compile and print the result
  rfx <file> -o <out>     write the result to a file
  rfx <file> --graph      print the recovered reactive dependency graph
  rfx <file> --report     print only the per-component compilation outcome
  rfx <file> --emit-manifest [--as <specifier>]
                          print the manifest of the hooks this file compiles
                          natively, keyed by <specifier> (default: the file path)

options
  --runtime <specifier>        module the output imports the runtime from
  --react-compat <specifier>   module the React compatibility boundary comes from
  --manifests <file.json>      hook shape declarations for external packages
  --strict                     exit 1 when any component bails out to React

exit status: 1 when the output cannot execute (e.g. an unresolved component)
`;

export function main(argv: string[]): number {
  const args = argv.slice(2);
  if (!args.length || args.includes("-h") || args.includes("--help")) {
    process.stdout.write(USAGE);
    return args.length ? 0 : 1;
  }

  const valued = new Set(["-o", "--runtime", "--react-compat", "--manifests", "--as"]);
  const options: Record<string, string> = {};
  let file: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (valued.has(arg)) options[arg] = args[++i];
    else if (!arg.startsWith("-")) file ??= arg;
  }

  if (!file) {
    process.stderr.write("rfx: no input file\n");
    return 1;
  }

  const source = readFileSync(file, "utf8");
  const manifests = options["--manifests"] ? JSON.parse(readFileSync(options["--manifests"], "utf8")) : undefined;

  // Relative hook and component imports resolve by analyzing the sibling
  // file, exactly as the Vite plugin does — a single-file run sees what a
  // build would see.
  const siblings = createSiblingResolver({
    readFile: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    resolvePath: (importer, specifier) => resolvePath(dirname(importer), specifier),
    analyze: (text, path, resolvers) => {
      const program = parseModule(text, path).program;
      return moduleManifestOf(
        program,
        analyzeModule(program, { manifests, resolveLocalHook: resolvers.hooks, resolveLocalComponent: resolvers.components }),
      );
    },
  });

  const result = compile(source, {
    filename: file,
    runtimeModule: options["--runtime"] ?? "react-fgr/runtime",
    reactCompatModule: options["--react-compat"] ?? "react-fgr/runtime/react",
    manifests,
    resolveLocalHook: siblings.forImporter(resolvePath(file)),
    resolveLocalComponent: siblings.componentsFor(resolvePath(file)),
  });

  for (const diagnostic of result.diagnostics) {
    process.stderr.write(`${formatDiagnostic(diagnostic, file)}\n`);
  }

  if (args.includes("--emit-manifest")) {
    const key = options["--as"] ?? file;
    process.stdout.write(`${JSON.stringify({ [key]: result.manifest }, null, 2)}\n`);
  } else if (args.includes("--report")) {
    for (const unit of result.report) process.stdout.write(`${unit.mode.padEnd(8)} ${unit.kind} ${unit.name}\n`);
  } else if (args.includes("--graph")) {
    process.stdout.write(`${describeGraph(result.ir)}\n`);
  } else {
    const out = options["-o"];
    if (out) writeFileSync(out, result.code);
    else process.stdout.write(`${result.code}\n`);
  }

  // A bailout is a reported outcome, not a failure (the component keeps running
  // on React) unless --strict; a fatal diagnostic means the output cannot run.
  const failed = result.diagnostics.some(args.includes("--strict") ? (d) => d.severity === "error" : isFatal);
  return failed ? 1 : 0;
}

