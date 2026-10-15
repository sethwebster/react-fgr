/** Development tooling only; the native runtime never imports this adapter. */
import Refresh from "react-refresh/runtime";

export interface RefreshRuntime {
  injectIntoGlobalHook(target: typeof globalThis): void;
  register(component: Function, id: string): void;
  setSignature(component: Function, signature: string): void;
  performReactRefresh(): unknown;
}

const runtime: RefreshRuntime = Refresh;
if (process.env.NODE_ENV !== "production") runtime.injectIntoGlobalHook(globalThis);
export default runtime;
