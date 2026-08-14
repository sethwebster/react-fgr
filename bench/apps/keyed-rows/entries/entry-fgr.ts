import { render } from "react-fgr/runtime";
import { App } from "../src/App";

render(() => (App as unknown as (props: object) => unknown)({}), document.getElementById("main")!);
