/**
 * The `ssr` graph: the RSC stream becomes a React tree again, and React renders
 * it to HTML. The compiled components in that tree are bridges, and a bridge
 * inside a server render emits its subtree's markup inline — which is the whole
 * point of this example, since without it the page would arrive with a hole.
 */
import type { ReactNode } from "react";
import { createFromReadableStream, getClientEntryUrl } from "@vitejs/plugin-rsc/ssr";
import { renderToReadableStream } from "react-dom/server.edge";

export async function handleSsr(rscStream: ReadableStream<Uint8Array>) {
  const root = await createFromReadableStream<ReactNode>(rscStream);
  return renderToReadableStream(root, { bootstrapModules: [getClientEntryUrl()] });
}
