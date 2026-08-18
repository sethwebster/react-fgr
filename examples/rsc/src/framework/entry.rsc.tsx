/**
 * The `rsc` graph: Server Components serialized to an RSC stream, then handed
 * to the `ssr` graph for HTML. Nothing here is compiled — this environment
 * resolves with the `react-server` condition, where react-fgr does nothing.
 *
 * The catalog slice is derived from `?category=` and `?page=`, so the HTML
 * request and the browser's payload fetch produce the same tree and hydration
 * has something exact to match. Asking for a different slice is what re-renders
 * the server.
 */
import { renderToReadableStream } from "@vitejs/plugin-rsc/rsc/server";
// `?inline` hands us the stylesheet as a string instead of emitting a file, so
// it ships inside the HTML rather than as a second round trip the browser must
// finish before it may paint. Worth it at this size (~3.5 kB); a large
// stylesheet belongs in a cacheable file. The cost is that editing it in dev
// needs a reload, because an inlined string has no HMR channel.
import styles from "../styles.css?inline";
import { isCategory } from "../data/catalog";
import { Page } from "../routes/Page";

export default async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const requested = url.searchParams.get("category");
  const category = isCategory(requested) ? requested : "all";
  const page = Number(url.searchParams.get("page") ?? "1") || 1;

  const root = (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Fine Grained Goods</title>
        <style dangerouslySetInnerHTML={{ __html: styles }} />
      </head>
      <body>
        <Page category={category} page={page} />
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
