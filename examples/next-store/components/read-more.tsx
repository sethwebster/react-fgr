"use client";

export default function ReadMore({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button data-testid="read-more" onClick={onClick}>
      {children}
    </button>
  );
}
