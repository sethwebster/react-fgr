#!/usr/bin/env node
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cli = new URL("../dist/cli.js", import.meta.url);
if (!existsSync(fileURLToPath(cli))) {
  process.stderr.write("rfx: not built. Run `npm run build` first.\n");
  process.exit(1);
}
const { main } = await import(cli.href);
process.exit(main(process.argv));
