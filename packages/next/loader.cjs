"use strict";
/**
 * The webpack loader shim. CJS because webpack requires loaders; the
 * implementation lives in the ESM build and is reached with a dynamic import,
 * which a loader may be async for.
 */
module.exports = function reactFgrNextLoader(source, map) {
  const callback = this.async();
  const layer = (this._module && this._module.layer) || null;
  const options = this.getOptions ? this.getOptions() : {};
  import("./dist/index.js")
    .then(({ transformForNext }) => {
      const result = transformForNext(source, {
        filename: this.resourcePath,
        layer,
        isServer: !!options.isServer,
        // Only webpack gives a loader its compiler; Turbopack's shim does not.
        bundler: this._compiler ? "webpack" : "turbopack",
        logGraph: !!options.logGraph,
        census: options.census,
        censusBaseline: options.censusBaseline,
        diagnosticsFile: options.diagnosticsFile,
        includePolicy: options.includePolicy,
      });
      if (!result) return callback(null, source, map);
      for (const dependency of result.dependencies) this.addDependency(dependency);
      // Printed directly, not through emitWarning: Next renders each emitted
      // warning as its own multi-line "Error:" block, per layer — the loader
      // already deduplicates per file content, and one compact line per
      // diagnostic (file:line, code, unit, message) is the readable and
      // greppable form for humans and agents alike. `info:` lines are advice
      // and stay out of the console entirely; they remain in the census.
      for (const warning of result.warnings) {
        if (warning.startsWith("info:")) continue;
        console.warn("react-fgr " + warning);
      }
      // code null: the module stays React's (a hook island cannot server-render).
      if (result.code === null) return callback(null, source, map);
      callback(null, result.code, result.map || undefined);
    })
    .catch((error) => {
      for (const dependency of error && error.reactFgrDependencies || []) this.addDependency(dependency);
      callback(error);
    });
};
