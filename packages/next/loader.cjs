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
      });
      if (!result) return callback(null, source, map);
      for (const dependency of result.dependencies) this.addDependency(dependency);
      for (const warning of result.warnings) {
        // `info:` diagnostics are advice, not problems; surfacing them through
        // emitWarning made Next print each one as a per-layer "Error:" block.
        if (warning.startsWith("info:")) continue;
        const error = new Error("[react-fgr] " + warning);
        error.stack = ""; // the frame is the diagnostic's file:line, not this shim
        this.emitWarning(error);
      }
      // code null: the module stays React's (a hook island cannot server-render).
      if (result.code === null) return callback(null, source, map);
      callback(null, result.code, result.map || undefined);
    })
    .catch((error) => callback(error));
};
