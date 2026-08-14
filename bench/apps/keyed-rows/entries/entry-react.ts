import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../src/App";

createRoot(document.getElementById("main")!).render(createElement(App));
