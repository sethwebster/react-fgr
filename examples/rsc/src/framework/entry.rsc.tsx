/**
 * The `rsc` graph: Server Components serialized to an RSC stream, then handed
 * to the `ssr` graph for HTML. Nothing here is compiled — this environment
 * resolves with the `react-server` condition, where react-fgr does nothing.
 *
 * The page's server data is derived from `?seed=`, so the HTML request and the
 * browser's payload fetch produce the same tree and hydration has something
 * exact to match. Asking for a different seed is what re-renders the server.
 */
import { renderToReadableStream } from "@vitejs/plugin-rsc/rsc/server";
import { Page } from "../routes/Page";

export default async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const seed = Number(url.searchParams.get("seed") ?? "1");
  const root = (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <title>react-fgr · RSC</title>
      </head>
      <body>
        <Page seed={seed} />
      </body>
    </html>
  );

  const rscStream = renderToReadableStream(root);
  if (url.pathname.endsWith(".rsc")) {
    return new Response(rscStream, { headers: { "content-type": "text/x-component;charset=utf-8" } });
  }

  const ssr = await import.meta.viteRsc.loadModule<typeof import("./entry.ssr.tsx")>("ssr", "index");
  return new Response(await ssr.handleSsr(rscStream), { headers: { "content-type": "text/html" } });
}

if (import.meta.hot) import.meta.hot.accept();
