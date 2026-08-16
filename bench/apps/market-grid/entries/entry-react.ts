import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../src/App";

const root = createRoot(document.getElementById("main")!);
root.render(createElement(App));
(globalThis as any).__benchUnmount = () => root.unmount();
