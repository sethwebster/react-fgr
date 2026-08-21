"use client";

export function Quantity({ value, onChange }: { value: number; onChange: (next: number) => void }) {
  return (
    <span className="quantity">
      <button className="qty-down" onClick={() => onChange(value - 1)}>−</button>
      <b className="qty-value">{value}</b>
      <button className="qty-up" onClick={() => onChange(value + 1)}>+</button>
    </span>
  );
}
