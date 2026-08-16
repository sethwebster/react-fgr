// Live demo server: builds to its own directory (bench/dist-demo) with the
// component-call counter kept, so it never collides with a bench run using
// bench/dist. Usage: node bench/driver/demo.mjs [--port 4573] [--skip-build]

import { fileURLToPath } from "node:url";
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { serve } from "./serve.mjs";
import { buildAll } from "./build.mjs";

const demoDist = fileURLToPath(new URL("../dist-demo", import.meta.url));
const liveSource = fileURLToPath(new URL("../live", import.meta.url));
if (!process.argv.includes("--skip-build")) {
  await buildAll({ keepRc: true, outDir: demoDist, app: "market-grid" });
}

// The controller is deliberately outside every measured framework bundle. It
// hosts one target at a time in an iframe and receives demo-only telemetry via
// postMessage, so the production benchmark matrix remains untouched.
mkdirSync(demoDist, { recursive: true });
for (const file of ["index.html", "live.css", "live.js"]) {
  cpSync(join(liveSource, file), join(demoDist, file));
}

const i = process.argv.indexOf("--port");
const { port } = await serve(i >= 0 ? Number(process.argv[i + 1]) : 4573, demoDist);

console.log(`framework stress lab — live market-grid telemetry`);
console.log(`  http://127.0.0.1:${port}/`);
console.log(`FGR, React 19, React Compiler, and SolidJS are switchable in the lab; Ctrl-C to stop.`);
