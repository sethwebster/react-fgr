import { useCounter, useToggle } from "./hooks";
export function App() {
  const { count, increment } = useCounter(10);
  const [on, toggle] = useToggle(false);
  const doubled = count * 2;
  return (
    <div>
      <button id="inc" onClick={increment}>{count}/{doubled}</button>
      <button id="tog" onClick={toggle}>{on ? "on" : "off"}</button>
    </div>
  );
}
