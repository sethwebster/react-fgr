import { render } from "solid-js/web";
import { App } from "../src/App.solid";

render(App as () => any, document.getElementById("main")!);
