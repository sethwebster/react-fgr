/**
 * The `client` graph. `hydrate` is imported first so the compiled subtrees
 * adopt the server's nodes instead of rebuilding over them — without it a
 * bridged component that finds server markup refuses by name rather than
 * quietly working by accident.
 */
import "/fgr/runtime/hydrate.ts";
import { createFromFetch, createFromReadableStream } from "@vitejs/plugin-rsc/browser";
import { hydrateRoot } from "react-dom/client";
import type { ReactNode } from "react";

async function main() {
  const seed = new URL(window.location.href).searchParams.get("seed") ?? "1";
  const response = await fetch(`/.rsc?seed=${seed}`);
  const root = await createFromReadableStream<ReactNode>(response.body!);
  const reactRoot = hydrateRoot(document, root);

  // A fresh server render, applied over the top of the live tree.
  (globalThis as any).__rscRefresh = async (next: number) => {
    reactRoot.render(await createFromFetch<ReactNode>(fetch(`/.rsc?seed=${next}`)));
  };
}

main();
