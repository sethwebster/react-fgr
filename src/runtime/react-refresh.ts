/** Development tooling only; the native runtime never imports this adapter. */

export interface RefreshRuntime {
  injectIntoGlobalHook(target: typeof globalThis): void;
  register(component: Function, id: string): void;
  setSignature(component: Function, signature: string): void;
  performReactRefresh(): unknown;
}

let runtime: RefreshRuntime | null = null;
if (process.env.NODE_ENV !== "production") {
  try {
    const refresh = (await import("react-refresh/runtime")).default;
    // A late hook cannot observe ReactDOM that initialized during the import.
    // Without a preamble or DevTools hook, use the normal remount fallback.
    if ((globalThis as any).__REACT_DEVTOOLS_GLOBAL_HOOK__) {
      refresh.injectIntoGlobalHook(globalThis);
      runtime = refresh;
    }
  } catch {
    // The optional peer may be absent; hot updates then remount normally.
  }
}
export default runtime;
