import * as React from "react";
import { renderToReadableStream } from "react-dom/server.edge";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compiler/index.js";
import * as runtime from "../../src/runtime/index.js";
import * as reactCompat from "../../src/runtime/react.js";
import { declareServerEnvironment } from "../../src/runtime/server.js";
import "../../src/runtime/hydrate.js";
import "../../src/runtime/react-server.js";

/**
 * The eighth real-app crash (letterstopushkin.com's /about prerender):
 * "react-fgr: a reactive slot was materialized outside any parent".
 *
 * The shape: a compiled component returns a fragment whose first child is a
 * conditional slot and whose second is an island — and the island's component
 * re-enters this renderer (a clientBoundary sibling's export is its bridged
 * seam, so a compiled importer islands a component that is itself a bridge).
 * Mounting that island during `materialize` ran a nested compiled render whose
 * `drain()` consumed the sibling slot's marker before the caller had inserted
 * it into any parent. The mount now stashes `pendingSlots` around itself.
 */

const injected = { ...runtime, ...reactCompat, React };

function build(source: string) {
  const result = compile(source, { inject: true, hydratable: true });
  const names = [...result.ir.components.map((c) => c.name), ...result.ir.hooks.map((h) => h.name)];
  return new Function("__rt", `${result.code}\nreturn { ${names.join(", ")} };`)(injected) as Record<string, any>;
}

describe("an island sibling of a conditional slot, where the island holds a bridge", () => {
  it("server-renders through the bridge without draining the unparented slot", async () => {
    const inner = build(`
      function Inner({ label }) {
        return <button id="inner">{label}</button>;
      }
    `);
    // What a clientBoundary sibling module actually exports: the bridged seam.
    const BridgedInner = reactCompat.bridge(inner.Inner);

    // Rest props keep IslandTarget a bailout, so the compiled caller islands
    // it; its React render enters the bridge, which re-enters this renderer.
    const outer = build(`
      function IslandTarget({ widget: Widget, label, ...rest }) {
        return <Widget label={label} {...rest} />;
      }
      function Expandable(props) {
        const [open, setOpen] = useState(false);
        const label = !open ? "Read more..." : "Read less...";
        return (
          <>
            {open && <div id="body">body</div>}
            <IslandTarget widget={props.widget} label={label} />
          </>
        );
      }
    `);
    const BridgedExpandable = reactCompat.bridge(outer.Expandable);

    declareServerEnvironment();
    const stream = await renderToReadableStream(
      React.createElement("main", null, React.createElement(BridgedExpandable, { widget: BridgedInner })),
    );
    await stream.allReady;
    const html = await new Response(stream).text();
    expect(html).toContain("Read more...");
    expect(html).toContain('id="inner"');
    expect(html).not.toContain('id="body"');
  });
});
