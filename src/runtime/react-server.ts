/**
 * React islands on the server.
 *
 * A component the compiler could not lower stays a React component, and a
 * server render of the compiled tree has no way to produce its markup on its
 * own — that needs `react-dom/server`. This module supplies it, and is a
 * separate entry for the same reason `react-fgr/runtime/react` is: importing
 * `react-dom/server` costs a browser bundle a great deal and buys it nothing.
 *
 * Import it in the server entry:
 *
 * ```ts
 * import "react-fgr/runtime/react-server";
 * ```
 *
 * The markup goes through untouched — it is React's vocabulary, not the
 * compiler's, and nothing on this side needs to walk inside it. On the client
 * the island's container is claimed and handed to `hydrateRoot`, so React
 * adopts what it wrote rather than replacing it.
 */

import { renderToString } from "react-dom/server";
import type { ReactNode } from "react";
import { registerIslandHtml } from "./dom.js";
import { ServerRaw } from "./server-dom.js";

registerIslandHtml((view: unknown) => new ServerRaw(renderToString(view as ReactNode)) as unknown as Node);
