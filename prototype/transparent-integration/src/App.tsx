import { useState } from "react";
import { Panel } from "./Panel";

export function App() {
  const [prefix, setPrefix] = useState("count");
  const [reported, setReported] = useState(0);

  return (
    <main>
      <Panel prefix={prefix} onReport={setReported} />
      <p data-parent>React parent: {reported}</p>
      <button data-rename onClick={() => setPrefix("total")}>rename</button>
    </main>
  );
}
