import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve as resolvePath } from "node:path";
import {
  compile,
  describeGraph,
  COMPILED_ABI,
  type ManifestSet,
  type PackageManifest,
  type RawSourceMap,
  type SiblingResolver,
} from "./compiler/index.js";
import { formatDiagnostic, isFatal } from "./compiler/diagnostics.js";
import { compileDependencies, describeDependency, packageManifestOf, siblingResolver } from "./compile-deps.js";

const USAGE = `rfx — compile React source into fine-grained reactive code

  rfx <file>              compile and print the result
  rfx <file> -o <out>     write the result to a file
  rfx <file> --graph      print the recovered reactive dependency graph
  rfx <file> --report     print only the per-component compilation outcome
  rfx <file> --emit-manifest [--as <specifier>]
                          print the manifest of this file's exports, keyed by
                          <specifier> (default: the file path)
  rfx build <dir> --out <dir> [--as <package>] [--entry <file>]
                          compile a whole source tree and write it plus the
                          package manifest consumers resolve against; publish it
                          under the "react-fgr" export condition
  rfx compile-deps <pkg…> [--out <dir>] [--root <dir>]
                          compile installed dependencies as they ship, into
                          node_modules/.fgr, and report which exports stayed on
                          React and why

options
  --runtime <specifier>        module the output imports the runtime from
  --react-compat <specifier>   module the React compatibility boundary comes from
  --manifests <file.json>      manifests for external packages
  --strict                     exit 1 when any component bails out to React
  --hydratable                 number slot anchors so server output can be hydrated
  --client-boundary            treat a leading "use client" as a React seam and
                               publish this module's components as bridges
  --source-maps                emit a source map beside each output file, so a
                               stack frame names the line it was written on
                               (inlined when the code goes to stdout)

exit status: 1 when the output cannot execute (e.g. an unresolved component)
`;

const SOURCE = /\.[jt]sx?$/;

export function main(argv: string[]): number {
  const args = argv.slice(2);
  if (!args.length || args.includes("-h") || args.includes("--help")) {
    process.stdout.write(USAGE);
    return args.length ? 0 : 1;
  }

  const valued = new Set(["-o", "--out", "--entry", "--runtime", "--react-compat", "--manifests", "--as", "--root"]);
  const options: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (valued.has(arg)) options[arg] = args[++i];
    else if (!arg.startsWith("-")) positional.push(arg);
  }

  const manifests: ManifestSet | undefined = options["--manifests"]
    ? JSON.parse(readFileSync(options["--manifests"], "utf8"))
    : undefined;
  const strict = args.includes("--strict");
  const hydratable = args.includes("--hydratable");
  const clientBoundary = args.includes("--client-boundary");
  const sourceMaps = args.includes("--source-maps");

  if (positional[0] === "build") {
    return buildTree(positional[1], options, manifests, strict, hydratable, clientBoundary, sourceMaps);
  }

  if (positional[0] === "compile-deps") return compileDeps(positional.slice(1), options, manifests, hydratable);

  const file = positional[0];
  if (!file) {
    process.stderr.write("rfx: no input file\n");
    return 1;
  }

  const siblings = siblingResolver(manifests);
  const result = compile(readFileSync(file, "utf8"), {
    filename: file,
    runtimeModule: options["--runtime"] ?? "react-fgr/runtime",
    reactCompatModule: options["--react-compat"] ?? "react-fgr/runtime/react",
    hydratable,
    clientBoundary,
    sourceMaps,
    manifests,
    resolveLocalHook: siblings.forImporter(resolvePath(file)),
    resolveLocalComponent: siblings.componentsFor(resolvePath(file)),
    resolveLocalBoundary: siblings.boundaryFor(resolvePath(file)),
  });

  for (const diagnostic of result.diagnostics) {
    process.stderr.write(`${formatDiagnostic(diagnostic, file)}\n`);
  }

  if (args.includes("--emit-manifest")) {
    const key = options["--as"] ?? file;
    const manifest: PackageManifest = {
      abi: COMPILED_ABI,
      hooks: result.manifest,
      components: result.componentModes,
      ...(Object.keys(result.componentBoundary).length ? { boundary: result.componentBoundary } : {}),
    };
    process.stdout.write(`${JSON.stringify({ [key]: manifest }, null, 2)}\n`);
  } else if (args.includes("--report")) {
    for (const unit of result.report) process.stdout.write(`${unit.mode.padEnd(8)} ${unit.kind} ${unit.name}\n`);
  } else if (args.includes("--graph")) {
    process.stdout.write(`${describeGraph(result.ir)}\n`);
  } else {
    const out = options["-o"];
    if (out) writeFileSync(out, writeMapBeside(out, result.code, result.map));
    // Nothing on disk to point a `.map` file at, so it rides along inline —
    // otherwise the map would name a file that does not exist.
    else process.stdout.write(`${withInlineMap(result.code, result.map)}\n`);
  }

  // A bailout is a reported outcome, not a failure (the component keeps running
  // on React) unless --strict; a fatal diagnostic means the output cannot run.
  const failed = result.diagnostics.some(strict ? (d) => d.severity === "error" : isFatal);
  return failed ? 1 : 0;
}

/**
 * Package build: compiles every source file under `dir` into `--out`, keeping
 * the tree shape and each file's extension (types are preserved, so the
 * package's own tsc/bundler step runs after this one). Writes `manifest.json`
 * next to the output: the entry module's hooks and component modes, keyed by
 * the package specifier consumers import.
 */
function buildTree(
  dir: string | undefined,
  options: Record<string, string>,
  manifests: ManifestSet | undefined,
  strict: boolean,
  hydratable: boolean,
  clientBoundary: boolean,
  sourceMaps: boolean,
): number {
  if (!dir) {
    process.stderr.write("rfx build: no source directory\n");
    return 1;
  }
  const out = options["--out"];
  if (!out) {
    process.stderr.write("rfx build: --out <dir> is required\n");
    return 1;
  }
  const root = resolvePath(dir);
  const files = sourceFiles(root);
  if (!files.length) {
    process.stderr.write(`rfx build: no source files under ${dir}\n`);
    return 1;
  }

  const siblings = siblingResolver(manifests);
  let failed = false;
  let bailouts = 0;
  for (const file of files) {
    const result = compile(readFileSync(file, "utf8"), {
      filename: file,
      runtimeModule: options["--runtime"] ?? "react-fgr/runtime",
      reactCompatModule: options["--react-compat"] ?? "react-fgr/runtime/react",
      hydratable,
      clientBoundary,
      sourceMaps,
      manifests,
      resolveLocalHook: siblings.forImporter(file),
      resolveLocalComponent: siblings.componentsFor(file),
      resolveLocalBoundary: siblings.boundaryFor(file),
    });
    siblings.register(file, {
      hooks: result.manifest,
      components: result.componentModes,
      ...(Object.keys(result.componentBoundary).length ? { boundary: result.componentBoundary } : {}),
    });
    for (const diagnostic of result.diagnostics) process.stderr.write(`${formatDiagnostic(diagnostic, file)}\n`);
    bailouts += result.report.filter((unit) => unit.mode !== "native").length;
    if (result.diagnostics.some(strict ? (d) => d.severity === "error" : isFatal)) failed = true;
    const target = join(resolvePath(out), relative(root, file));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, writeMapBeside(target, result.code, result.map));
  }

  const entry = options["--entry"] ? resolvePath(options["--entry"]) : entryOf(root, files);
  if (!entry) {
    process.stderr.write(`rfx build: no entry module (looked for index.*); pass --entry\n`);
    return 1;
  }
  const key = options["--as"] ?? packageName(root);
  if (!key) {
    process.stderr.write("rfx build: --as <package> is required when no package.json names the package\n");
    return 1;
  }
  const manifest = packageManifestOf(entry, siblings);
  writeFileSync(join(resolvePath(out), "manifest.json"), `${JSON.stringify({ [key]: manifest }, null, 2)}\n`);

  const components = Object.keys(manifest.components ?? {}).length;
  process.stderr.write(
    `rfx build: ${files.length} file(s) -> ${out}; ${key} exports ${components} component(s), ` +
      `${Object.keys(manifest.hooks ?? {}).length} hook(s)${bailouts ? `; ${bailouts} unit(s) stayed on React` : ""}\n`,
  );
  return failed ? 1 : 0;
}

/**
 * Writes `<target>.map` and returns the code with the comment pointing at it.
 * The reference is the bare file name: a map is read relative to the file that
 * names it, and an absolute path from this machine would not survive being
 * moved anywhere else.
 */
function writeMapBeside(target: string, code: string, map: RawSourceMap | null): string {
  if (!map) return code;
  writeFileSync(`${target}.map`, `${JSON.stringify(map)}\n`);
  return `${code}\n//# sourceMappingURL=${basename(target)}.map\n`;
}

/** The same map, carried in the code itself, for output that has no file. */
function withInlineMap(code: string, map: RawSourceMap | null): string {
  if (!map) return code;
  const encoded = Buffer.from(JSON.stringify(map), "utf8").toString("base64");
  return `${code}\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${encoded}`;
}

/** Every compilable source file under `root`, depth first, skipping dependencies. */
function sourceFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith(".") || name === "node_modules") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (SOURCE.test(name) && !/\.d\.ts$/.test(name)) found.push(path);
    }
  };
  walk(root);
  return found;
}

function entryOf(root: string, files: string[]): string | null {
  return files.find((file) => dirname(file) === root && /^index\.[jt]sx?$/.test(basename(file))) ?? null;
}

function packageName(root: string): string | null {
  for (let dir = root; ; dir = dirname(dir)) {
    try {
      const name = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name;
      if (typeof name === "string") return name;
    } catch {
      // Keep walking up; the package root may be above the source directory.
    }
    if (dirname(dir) === dir) return null;
  }
}

/**
 * Consumer-side dependency compilation. Every package is attempted and
 * reported; one that cannot be located or compiled does not stop the others,
 * because the report is the point of the command.
 */
function compileDeps(
  names: string[],
  options: Record<string, string>,
  manifests: ManifestSet | undefined,
  hydratable: boolean,
): number {
  if (!names.length) {
    process.stderr.write("rfx compile-deps: name at least one installed package\n");
    return 1;
  }
  let failed = false;
  for (const name of names) {
    try {
      const [report] = compileDependencies([name], {
        root: options["--root"],
        out: options["--out"],
        manifests,
        runtimeModule: options["--runtime"],
        reactCompatModule: options["--react-compat"],
        hydratable,
      });
      process.stdout.write(`${describeDependency(report)}\n`);
      if (report.fatal.length) failed = true;
    } catch (error) {
      process.stderr.write(`rfx compile-deps: ${name}: ${(error as Error).message}\n`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}
