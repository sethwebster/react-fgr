export function useCounter(start) {
  const [count, setCount] = useState(start);
  const increment = () => setCount(count + 1);
  return { count, increment };
}
export function useToggle(initial) {
  const [on, setOn] = useState(initial);
  const toggle = () => setOn(!on);
  return [on, toggle];
}
