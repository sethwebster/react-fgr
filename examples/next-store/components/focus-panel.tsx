"use client";

import { createPortal } from "react-dom";
import { useFocusFlag } from "./use-focus-flag";

/** Rest props keep this on React; the sibling hook it calls is compiled. */
export default function FocusPanel({ ...rest }: Record<string, unknown>) {
  const { isActive, toggle } = useFocusFlag();
  if (!isActive) {
    return (
      <button data-testid="focus-toggle" onClick={toggle} {...rest}>
        focus off
      </button>
    );
  }
  return (
    <>
      <button data-testid="focus-toggle" onClick={toggle} {...rest}>
        focus on
      </button>
      {createPortal(<div data-testid="focus-overlay">overlay</div>, document.body)}
    </>
  );
}
