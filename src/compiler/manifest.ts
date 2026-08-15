/**
 * External hook resolution.
 *
 * A hook imported from another package is a black box: its return shape's
 * reactivity cannot be seen. Three sources can fill that in, in priority order:
 *
 *   1. a manifest the package ships (`react-fgr` field in package.json, or a
 *      `*.fgr.json` sidecar), or one the application provides for it;
 *   2. the built-in adapter table for the most common ecosystem hooks;
 *   3. nothing — in which case the call is a candidate for a hook island.
 *
 * A manifest entry uses the same signature vocabulary as compiled in-module
 * hooks, so a package that publishes one compiles natively.
 */

import type { HookSignature } from "./ir.js";

export type ManifestRole = "accessor" | "setter" | "value";

/** One package's declared hook shapes: export name -> signature. */
export interface PackageManifest {
  [exportName: string]: {
    shape: "object" | "array" | "value";
    fields: Record<string, ManifestRole>;
    /** For `[value, setValue]` shapes: setter field -> value field. */
    setterOf?: Record<string, string>;
  };
}

/** Manifests keyed by package specifier. */
export type ManifestSet = Record<string, PackageManifest>;

/**
 * Hooks whose reactive shape is stable and widely relied upon. Keyed by
 * package; the compiler consults this after any user-supplied manifest.
 *
 * Roles follow the hook's documented contract: a field that changes over
 * time is an accessor; a stable function or identity is a value.
 */
export const BUILTIN_MANIFESTS: ManifestSet = {
  zustand: {
    // useStore(store, selector?) — the selected slice is reactive.
    useStore: { shape: "value", fields: { value: "accessor" } },
  },
  "@tanstack/react-query": {
    useQuery: {
      shape: "object",
      fields: {
        data: "accessor",
        error: "accessor",
        status: "accessor",
        isPending: "accessor",
        isLoading: "accessor",
        isFetching: "accessor",
        isSuccess: "accessor",
        isError: "accessor",
        refetch: "value",
      },
    },
    useMutation: {
      shape: "object",
      fields: {
        mutate: "value",
        mutateAsync: "value",
        data: "accessor",
        error: "accessor",
        status: "accessor",
        isPending: "accessor",
        isSuccess: "accessor",
        isError: "accessor",
        reset: "value",
      },
    },
  },
  "react-hook-form": {
    useForm: {
      shape: "object",
      fields: {
        register: "value",
        handleSubmit: "value",
        control: "value",
        reset: "value",
        setValue: "value",
        getValues: "value",
        watch: "value",
        formState: "accessor",
      },
    },
  },
  "react-redux": {
    useSelector: { shape: "value", fields: { value: "accessor" } },
    useDispatch: { shape: "value", fields: { value: "value" } },
    useStore: { shape: "value", fields: { value: "value" } },
  },
  jotai: {
    useAtom: { shape: "array", fields: { "0": "accessor", "1": "value" }, setterOf: {} },
    useAtomValue: { shape: "value", fields: { value: "accessor" } },
    useSetAtom: { shape: "value", fields: { value: "value" } },
  },
  "react-use": {
    useToggle: { shape: "array", fields: { "0": "accessor", "1": "value" } },
    useBoolean: { shape: "array", fields: { "0": "accessor", "1": "value" } },
    useCounter: { shape: "array", fields: { "0": "accessor", "1": "value" } },
    useLocalStorage: { shape: "array", fields: { "0": "accessor", "1": "value", "2": "value" } },
    useWindowSize: { shape: "object", fields: { width: "accessor", height: "accessor" } },
    useMedia: { shape: "value", fields: { value: "accessor" } },
    useDebounce: { shape: "array", fields: { "0": "value", "1": "value" } },
    usePrevious: { shape: "value", fields: { value: "accessor" } },
  },
  "@uidotdev/usehooks": {
    useDebounce: { shape: "value", fields: { value: "accessor" } },
    useLocalStorage: { shape: "array", fields: { "0": "accessor", "1": "value" } },
    useMediaQuery: { shape: "value", fields: { value: "accessor" } },
    useWindowSize: { shape: "object", fields: { width: "accessor", height: "accessor" } },
    useToggle: { shape: "array", fields: { "0": "accessor", "1": "value" } },
    usePrevious: { shape: "value", fields: { value: "accessor" } },
  },
};

export interface ExternalHook {
  signature: HookSignature;
  source: "manifest" | "builtin";
}

/** Resolves an imported hook's shape, or null when nothing declares it. */
export function resolveExternalHook(
  name: string,
  packageSpecifier: string,
  manifests: ManifestSet | undefined,
): ExternalHook | null {
  const fromUser = manifests?.[packageSpecifier]?.[name];
  if (fromUser) return { signature: toSignature(name, fromUser), source: "manifest" };
  const fromBuiltin = BUILTIN_MANIFESTS[packageSpecifier]?.[name];
  if (fromBuiltin) return { signature: toSignature(name, fromBuiltin), source: "builtin" };
  return null;
}

function toSignature(name: string, entry: PackageManifest[string]): HookSignature {
  return { name, shape: entry.shape, fields: entry.fields, setterOf: entry.setterOf ?? {} };
}
