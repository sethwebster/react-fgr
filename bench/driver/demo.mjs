// Live demo server: builds to its own directory (bench/dist-demo) with the
// component-call counter kept, so it never collides with a bench run using
// bench/dist. Usage: node bench/driver/demo.mjs [--port 4573] [--skip-build]

import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { buildAll } from "./build.mjs";

const demoDist = fileURLToPath(new URL("../dist-demo", import.meta.url));
if (!process.argv.includes("--skip-build")) await buildAll({ keepRc: true, outDir: demoDist });

const i = process.argv.indexOf("--port");
const { port } = await serve(i >= 0 ? Number(process.argv[i + 1]) : 4573, demoDist);

console.log(`keyed-rows live demo — same source, three execution models`);
for (const t of ["fgr", "react", "react-memo"]) console.log(`  http://127.0.0.1:${port}/${t}/?stats`);
console.log(`(switch modes from the overlay; Ctrl-C to stop)`);
