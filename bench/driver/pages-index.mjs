import { access, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const driverDir = dirname(fileURLToPath(import.meta.url));
const resultsDir = resolve(process.argv[2] ?? join(driverDir, "../results"));

const entries = await readdir(resultsDir, { withFileTypes: true });
const records = (
  await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const directory = join(resultsDir, entry.name);
        const manifestPath = join(directory, "manifest.json");
        const samplesPath = join(directory, "samples.json");
        if (!(await exists(manifestPath))) return null;

        const manifest = await readJson(manifestPath);
        const samples = (await exists(samplesPath)) ? await readJson(samplesPath) : null;
        const files = new Set(await readdir(directory));

        return {
          directory: entry.name,
          timestamp: manifest.timestamp ?? entry.name,
          commit: String(manifest.commit ?? "unknown").slice(0, 10),
          dirty: Boolean(manifest.dirty),
          samples: manifest.samples ?? "—",
          profile:
            manifest.mode === "aa"
              ? "A/A control"
              : manifest.mode === "hierarchy"
                ? "hierarchy comparison"
                : manifest.mode === "hierarchy-scale"
                  ? "hierarchy scale"
              : Number(manifest.cpuThrottle ?? 1) === 1
                ? "native CPU"
                : String(manifest.cpuThrottle) + "× CPU",
          browser: manifest.browser ?? "unknown browser",
          machine: [manifest.cpu, manifest.cores ? String(manifest.cores) + " cores" : null]
            .filter(Boolean)
            .join(" · "),
          gate: samples?.gate?.ok ?? samples?.correctness?.ok,
          hasDashboard: files.has("report.html"),
          hasMarkdown: files.has("REPORT.md"),
          hasSamples: files.has("samples.json"),
          hasManifest: files.has("manifest.json"),
        };
      }),
  )
)
  .filter(Boolean)
  .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));

if (records.length === 0) {
  throw new Error("No benchmark manifests found in " + resultsDir);
}

const dashboards = records.filter((record) => record.hasDashboard).length;
const latest = records[0];
const generatedAt = new Date().toISOString();
const html = [
  "<!doctype html>",
  "<html lang='en'>",
  "<head>",
  "  <meta charset='utf-8'>",
  "  <meta name='viewport' content='width=device-width, initial-scale=1'>",
  "  <meta name='color-scheme' content='light dark'>",
  "  <meta name='description' content='Interactive react-fgr benchmark report archive'>",
  "  <title>react-fgr benchmark reports</title>",
  "  <style>",
  "    :root {",
  "      color-scheme: light;",
  "      --bg: #f4f2ed;",
  "      --surface: rgba(255, 255, 255, .86);",
  "      --surface-strong: #fff;",
  "      --ink: #171713;",
  "      --muted: #6a6860;",
  "      --line: #d9d5cb;",
  "      --accent: #146b4d;",
  "      --accent-soft: #dff2e9;",
  "      --warn: #8a4d00;",
  "      --warn-soft: #fff0cf;",
  "      --shadow: 0 18px 48px rgba(46, 41, 30, .08);",
  "    }",
  "    * { box-sizing: border-box; }",
  "    body {",
  "      margin: 0;",
  "      color: var(--ink);",
  "      background:",
  "        radial-gradient(circle at 15% -10%, #d9ece1 0, transparent 32rem),",
  "        radial-gradient(circle at 100% 20%, #f5e4bc 0, transparent 28rem),",
  "        var(--bg);",
  "      font: 15px/1.5 ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;",
  "    }",
  "    a { color: inherit; }",
  "    .shell { width: min(1120px, calc(100% - 32px)); margin: 0 auto; padding: 72px 0 64px; }",
  "    .eyebrow { margin: 0 0 10px; color: var(--accent); font-size: 12px; font-weight: 760; letter-spacing: .14em; text-transform: uppercase; }",
  "    h1 { margin: 0; max-width: 760px; font-size: clamp(34px, 7vw, 68px); line-height: .98; letter-spacing: -.055em; }",
  "    .lede { max-width: 690px; margin: 24px 0 0; color: var(--muted); font-size: 18px; }",
  "    .summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin: 36px 0 44px; }",
  "    .stat { padding: 18px 20px; border: 1px solid var(--line); border-radius: 18px; background: var(--surface); box-shadow: var(--shadow); backdrop-filter: blur(12px); }",
  "    .stat strong { display: block; font-size: 24px; letter-spacing: -.03em; }",
  "    .stat span { color: var(--muted); font-size: 13px; }",
  "    .section-head { display: flex; align-items: end; justify-content: space-between; gap: 20px; margin-bottom: 14px; }",
  "    h2 { margin: 0; font-size: 20px; letter-spacing: -.02em; }",
  "    .section-head p { margin: 0; color: var(--muted); font-size: 13px; }",
  "    .runs { display: grid; gap: 10px; }",
  "    .run {",
  "      display: grid;",
  "      grid-template-columns: minmax(220px, 1.5fr) minmax(120px, .65fr) minmax(110px, .55fr) minmax(270px, 1.35fr);",
  "      align-items: center;",
  "      gap: 18px;",
  "      padding: 17px 18px;",
  "      border: 1px solid var(--line);",
  "      border-radius: 16px;",
  "      background: var(--surface);",
  "      box-shadow: 0 5px 20px rgba(46, 41, 30, .04);",
  "    }",
  "    .run.latest { border-color: #8bbca9; background: linear-gradient(100deg, var(--surface-strong), #edf8f2); }",
  "    .when { display: flex; align-items: center; gap: 9px; font-weight: 720; }",
  "    .meta { margin-top: 3px; color: var(--muted); font: 12px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace; }",
  "    .profile strong, .sample strong { display: block; font-size: 14px; }",
  "    .profile span, .sample span { color: var(--muted); font-size: 12px; }",
  "    .pill { display: inline-flex; padding: 3px 8px; border-radius: 999px; color: var(--accent); background: var(--accent-soft); font-size: 11px; font-weight: 760; text-transform: uppercase; letter-spacing: .06em; }",
  "    .pill.unknown { color: var(--warn); background: var(--warn-soft); }",
  "    .links { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 7px; }",
  "    .links a { padding: 7px 10px; border: 1px solid var(--line); border-radius: 9px; background: var(--surface-strong); font-size: 12px; font-weight: 680; text-decoration: none; }",
  "    .links a:hover, .links a:focus-visible { border-color: var(--accent); color: var(--accent); outline: none; }",
  "    .links .primary { color: #fff; border-color: var(--accent); background: var(--accent); }",
  "    .links .primary:hover, .links .primary:focus-visible { color: #fff; filter: brightness(.92); }",
  "    footer { margin-top: 34px; color: var(--muted); font-size: 12px; }",
  "    @media (max-width: 820px) {",
  "      .shell { padding-top: 48px; }",
  "      .summary { grid-template-columns: 1fr; }",
  "      .run { grid-template-columns: 1fr 1fr; }",
  "      .links { grid-column: 1 / -1; justify-content: flex-start; }",
  "    }",
  "    @media (max-width: 520px) {",
  "      .run { grid-template-columns: 1fr; }",
  "      .links { grid-column: auto; }",
  "      .section-head { align-items: start; flex-direction: column; gap: 3px; }",
  "    }",
  "    @media (prefers-color-scheme: dark) {",
  "      :root {",
  "        color-scheme: dark;",
  "        --bg: #111310;",
  "        --surface: rgba(27, 29, 25, .9);",
  "        --surface-strong: #232620;",
  "        --ink: #f0f0e8;",
  "        --muted: #aaa99f;",
  "        --line: #3b3e36;",
  "        --accent: #74d8af;",
  "        --accent-soft: #173f31;",
  "        --warn: #ffca77;",
  "        --warn-soft: #4a3514;",
  "        --shadow: none;",
  "      }",
  "      body { background: radial-gradient(circle at 15% -10%, #19382b 0, transparent 32rem), radial-gradient(circle at 100% 20%, #392f19 0, transparent 28rem), var(--bg); }",
  "      .run.latest { border-color: #3d8068; background: linear-gradient(100deg, var(--surface-strong), #172f26); }",
  "    }",
  "  </style>",
  "</head>",
  "<body>",
  "  <main class='shell'>",
  "    <p class='eyebrow'>react-fgr · evidence archive</p>",
  "    <h1>Benchmark reports, without the victory lap.</h1>",
  "    <p class='lede'>Every committed run stays inspectable: the interactive dashboard, narrative report, raw samples, and exact environment manifest. Newest evidence appears first.</p>",
  "    <section class='summary' aria-label='Archive summary'>",
  "      <div class='stat'><strong>" + records.length + "</strong><span>committed runs</span></div>",
  "      <div class='stat'><strong>" + dashboards + "</strong><span>interactive dashboards</span></div>",
  "      <div class='stat'><strong>" + escapeHtml(formatTimestamp(latest.timestamp)) + "</strong><span>latest run</span></div>",
  "    </section>",
  "    <div class='section-head'>",
  "      <h2>All runs</h2>",
  "      <p>Times are shown in UTC · newest first</p>",
  "    </div>",
  "    <section class='runs' aria-label='Benchmark runs'>",
  records.map(renderRecord).join("\n"),
  "    </section>",
  "    <footer>Generated from committed manifests at " + escapeHtml(generatedAt) + ". A passing gate means normalized DOM matched every target at every benchmark step.</footer>",
  "  </main>",
  "</body>",
  "</html>",
].join("\n");

await Promise.all([
  writeFile(join(resultsDir, "index.html"), html),
  writeFile(join(resultsDir, ".nojekyll"), ""),
]);

console.log(
  "Generated " +
    join(resultsDir, "index.html") +
    " with " +
    records.length +
    " runs and " +
    dashboards +
    " dashboards.",
);

function renderRecord(record, index) {
  const prefix = "./" + encodeURIComponent(record.directory) + "/";
  const links = [];
  if (record.hasDashboard) {
    links.push(link(prefix + "report.html", "Dashboard", "primary"));
  }
  if (record.hasMarkdown) links.push(link(prefix + "REPORT.md", "Markdown"));
  if (record.hasSamples) links.push(link(prefix + "samples.json", "Samples"));
  if (record.hasManifest) links.push(link(prefix + "manifest.json", "Environment"));

  const gateClass = record.gate === true ? "pill" : "pill unknown";
  const gateLabel = record.gate === true ? "gate passed" : record.gate === false ? "gate failed" : "gate unknown";
  const latestLabel = index === 0 ? " <span class='pill'>latest</span>" : "";
  const dirty = record.dirty ? " · dirty tree" : "";

  return [
    "      <article class='run" + (index === 0 ? " latest" : "") + "'>",
    "        <div>",
    "          <div class='when'>" + escapeHtml(formatTimestamp(record.timestamp)) + latestLabel + "</div>",
    "          <div class='meta'>" + escapeHtml(record.directory) + " · " + escapeHtml(record.commit) + escapeHtml(dirty) + "</div>",
    "        </div>",
    "        <div class='profile'><strong>" + escapeHtml(record.profile) + "</strong><span>" + escapeHtml(record.browser) + "</span></div>",
    "        <div class='sample'><strong>" + escapeHtml(String(record.samples)) + " samples</strong><span class='" + gateClass + "'>" + gateLabel + "</span></div>",
    "        <div class='links'>" + links.join("") + "</div>",
    "      </article>",
  ].join("\n");
}

function link(href, label, className = "") {
  return (
    "<a" +
    (className ? " class='" + className + "'" : "") +
    " href='" +
    escapeHtml(href) +
    "'" +
    (label === "Dashboard" ? " target='_blank' rel='noreferrer'" : "") +
    ">" +
    label +
    "</a>"
  );
}

function formatTimestamp(value) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return String(value);
  return (
    new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }).format(date) + " UTC"
  );
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}
