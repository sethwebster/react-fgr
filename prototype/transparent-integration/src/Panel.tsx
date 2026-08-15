import { Readout } from "./Readout";
import { useCounter } from "./useCounter";

interface PanelProps {
  prefix: string;
  onReport: (value: number) => void;
}

export function Panel({ prefix, onReport }: PanelProps) {
  const { count, doubled, label, increment } = useCounter();

  const bump = () => {
    const next = count + 1;
    increment();
    onReport(next);
  };

  return (
    <section data-panel>
      <Readout prefix={prefix} label={label} count={count} doubled={doubled} />
      <button data-increment onClick={bump}>increment</button>
    </section>
  );
}
