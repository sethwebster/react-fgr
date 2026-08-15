import { readFileSync, writeFileSync } from "node:fs";
import { compile, describeGraph, type Diagnostic } from "./compiler/index.js";

const USAGE = `rfx — compile React source into fine-grained reactive code

  rfx <file>              compile and print the result
  rfx <file> -o <out>     write the result to a file
  rfx <file> --graph      print the recovered reactive dependency graph
  rfx <file> --report     print only the per-component compilation outcome

options
  --runtime <specifier>        module the output imports the runtime from
  --react-compat <specifier>   module the React compatibility boundary comes from
  --manifests <file.json>      hook shape declarations for external packages
`;

export function main(argv: string[]): number {
  const args = argv.slice(2);
  if (!args.length || args.includes("-h") || args.includes("--help")) {
    process.stdout.write(USAGE);
    return args.length ? 0 : 1;
  }

  const valued = new Set(["-o", "--runtime", "--react-compat", "--manifests"]);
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
  const result = compile(source, {
    filename: file,
    runtimeModule: options["--runtime"] ?? "react-fgr/runtime",
    reactCompatModule: options["--react-compat"] ?? "react-fgr/runtime/react",
    manifests: options["--manifests"] ? JSON.parse(readFileSync(options["--manifests"], "utf8")) : undefined,
  });

  for (const diagnostic of result.diagnostics) {
    process.stderr.write(`${format(diagnostic, file)}\n`);
  }

  if (args.includes("--report")) {
    for (const unit of result.report) process.stdout.write(`${unit.mode.padEnd(8)} ${unit.kind} ${unit.name}\n`);
  } else if (args.includes("--graph")) {
    process.stdout.write(`${describeGraph(result.ir)}\n`);
  } else {
    const out = options["-o"];
    if (out) writeFileSync(out, result.code);
    else process.stdout.write(`${result.code}\n`);
  }

  // A bailout is a reported outcome, not a failure: the component still compiles,
  // it just keeps running on React.
  return 0;
}

function format(diagnostic: Diagnostic, filename: string): string {
  const where = diagnostic.line ? `${filename}:${diagnostic.line}:${diagnostic.column ?? 0}` : filename;
  const unit = diagnostic.component ? ` (${diagnostic.component})` : "";
  return `${diagnostic.severity}: [${diagnostic.code}] ${where}${unit}\n  ${diagnostic.message}`;
}
