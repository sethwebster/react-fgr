import { render } from "solid-js/web";
import { App } from "../src/App.solid";

(globalThis as any).__benchUnmount = render(App as () => any, document.getElementById("main")!);
