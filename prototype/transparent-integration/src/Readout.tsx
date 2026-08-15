interface ReadoutProps {
  prefix: string;
  label: string;
  count: number;
  doubled: number;
}

export function Readout({ prefix, label, count, doubled }: ReadoutProps) {
  return <output data-readout>{prefix}:{label}:{count}/{doubled}</output>;
}
