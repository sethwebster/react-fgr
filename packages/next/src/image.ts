/**
 * A compiled-convention `next/image`.
 *
 * All of Image's real logic is a pure, importable function: `getImgProps`
 * computes the src/srcSet/sizes/style set from the props and the image
 * config, and the default loader ships alongside it. This shell computes
 * those attributes reactively, binds them to a template-built `<img>`, and
 * replicates the component's two behaviors around the element: the
 * load/decode handling (blur-placeholder completion, `onLoad` with a
 * synthetic-shaped event, `onLoadingComplete`) and the priority preload,
 * which calls `ReactDOM.preload` — during a server render this executes
 * inside the bridge's React pass, so the preload lands in the same request
 * stream Next's own Image would use.
 *
 * The image config resolves exactly as Next's component resolves it:
 * `process.env.__NEXT_IMAGE_OPTS` (a build-time define) first, then the
 * `ImageConfigContext` instance the loader preamble provides (the bundler
 * owns context identity — same rule as the navigation adapter), then the
 * defaults. On the server the context's `localPatterns` wins, mirroring the
 * upstream comment about validation.
 */

import ReactDOM from "react-dom";
import { getImgProps } from "next/dist/shared/lib/get-img-props";
import defaultLoader from "next/dist/shared/lib/image-loader";
import { imageConfigDefault } from "next/dist/shared/lib/image-config";
import {
  adoptReactContext,
  applyRef,
  bindProp,
  computed,
  effect,
  readInput,
  runEvent,
  scope,
  signal,
  template,
  untrack,
  useContext,
  type Context,
} from "react-fgr/runtime";

const image = template("<img>");

const configEnv = process.env.__NEXT_IMAGE_OPTS as unknown as Record<string, any> | undefined;

let adopted: { config: Context<unknown> } | null = null;

/** Called by the loader preamble with the bundler's own `ImageConfigContext` instance. */
export function provideNextImageConfig(context: unknown): void {
  adopted = { config: adoptReactContext(context as never) };
}

function imageConfigContext(): Context<unknown> {
  if (!adopted) {
    throw new Error(
      "react-fgr: the next/image adapter has no ImageConfigContext. The @react-fgr/next loader provides it; " +
        "importing @react-fgr/next/image outside that loader is unsupported.",
    );
  }
  return adopted.config;
}

/** Mirrors the component's config memo, including the SSR `localPatterns` rule. */
function resolveConfig(contextValue: Record<string, any> | undefined) {
  const c = configEnv || contextValue || imageConfigDefault;
  const allSizes = [...c.deviceSizes, ...c.imageSizes].sort((a: number, b: number) => a - b);
  const deviceSizes = [...c.deviceSizes].sort((a: number, b: number) => a - b);
  const qualities = c.qualities ? [...c.qualities].sort((a: number, b: number) => a - b) : undefined;
  return {
    ...c,
    allSizes,
    deviceSizes,
    qualities,
    localPatterns: typeof window === "undefined" ? contextValue?.localPatterns : c.localPatterns,
  };
}

/** Replicated from next/dist/client/image-component.js, where it is module-local. */
function handleLoading(
  img: HTMLImageElement,
  placeholder: string,
  onLoad: unknown,
  onLoadingComplete: unknown,
  setBlurComplete: () => void,
): void {
  const src = img?.src;
  if (!img || (img as never as Record<string, string>)["data-loaded-src"] === src) return;
  (img as never as Record<string, string>)["data-loaded-src"] = src;
  const decoded = "decode" in img ? img.decode() : Promise.resolve();
  decoded
    .catch(() => {})
    .then(() => {
      if (!img.parentElement || !img.isConnected) return;
      if (placeholder !== "empty") setBlurComplete();
      if (typeof onLoad === "function") {
        const event = new Event("load");
        Object.defineProperty(event, "target", { writable: false, value: img });
        let prevented = false;
        let stopped = false;
        onLoad({
          ...event,
          nativeEvent: event,
          currentTarget: img,
          target: img,
          isDefaultPrevented: () => prevented,
          isPropagationStopped: () => stopped,
          persist: () => {},
          preventDefault: () => {
            prevented = true;
            event.preventDefault();
          },
          stopPropagation: () => {
            stopped = true;
            event.stopPropagation();
          },
        });
      }
      if (typeof onLoadingComplete === "function") onLoadingComplete(img);
    });
}

export default function Image(props: Record<string, unknown>) {
  return scope(() =>
    untrack(() => {
      const element = image() as HTMLImageElement;
      const contextValue = useContext(imageConfigContext());
      const blurComplete = signal(false);
      const showAltText = signal(false);

      // A plain-value snapshot of the props for the pure computation; handler
      // props pass through uncalled.
      const snapshot = (): Record<string, unknown> => {
        const plain: Record<string, unknown> = {};
        for (const key in props) {
          const value = props[key];
          plain[key] = /^on[A-Z]/.test(key) && typeof value === "function" ? value : readInput(value);
        }
        return plain;
      };

      let meta: { unoptimized: boolean; priority: boolean; placeholder: string; fill: boolean; preload?: boolean } = {
        unoptimized: false,
        priority: false,
        placeholder: "empty",
        fill: false,
      };
      const attributes = computed(() => {
        const result = getImgProps(snapshot() as never, {
          defaultLoader,
          imgConf: resolveConfig(contextValue() as never),
          blurComplete: blurComplete(),
          showAltText: showAltText(),
        });
        meta = result.meta as never;
        return result.props as Record<string, unknown>;
      });

      // The output key set is stable per call site (it derives from the
      // props), so binding the keys of the first computation covers them all.
      const initial = attributes();
      for (const key of Object.keys(initial)) {
        if (key === "onLoad" || key === "onError" || key === "ref") continue;
        bindProp(element, key, () => attributes()[key]);
      }

      element.addEventListener("load", () =>
        runEvent(() => {
          handleLoading(element, meta.placeholder, props.onLoad, props.onLoadingComplete, () => blurComplete.set(true));
        }),
      );
      element.addEventListener("error", (event) =>
        runEvent(() => {
          showAltText.set(true);
          if (meta.placeholder !== "empty") blurComplete.set(true);
          const onError = props.onError;
          if (typeof onError === "function") onError(event);
        }),
      );
      // A cached image can be complete before the load listener attaches; the
      // effect also re-checks when a src change commits.
      effect(() => {
        attributes();
        if (element.complete) {
          handleLoading(element, meta.placeholder, props.onLoad, props.onLoadingComplete, () => blurComplete.set(true));
        }
      });

      // Priority preload, computed synchronously so a server render emits it
      // into the request stream exactly as Next's ImagePreload does.
      if (meta.preload && typeof (ReactDOM as never as { preload?: unknown }).preload === "function") {
        const attrs = initial as Record<string, string | undefined>;
        (ReactDOM as never as { preload: (href: string, opts: Record<string, unknown>) => void }).preload(attrs.src as string, {
          as: "image",
          imageSrcSet: attrs.srcSet,
          imageSizes: attrs.sizes,
          crossOrigin: attrs.crossOrigin,
          referrerPolicy: attrs.referrerPolicy,
          ...(attrs.fetchPriority ? { fetchPriority: attrs.fetchPriority } : {}),
        });
      }

      if (props.ref !== undefined) applyRef(element, props.ref as never);
      return element;
    }),
  );
}
