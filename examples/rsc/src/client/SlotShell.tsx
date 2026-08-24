"use client";

import { useState, type ReactNode } from "react";
import { setupRan } from "../lib/instrument";

/** A native compiled shell whose opaque children arrive in later RSC payloads. */
export function SlotShell({ children }: { children: ReactNode }) {
  setupRan("SlotShell");
  const [count, setCount] = useState(0);
  return (
    <section
      data-shell-count={count}
      id="slot-shell"
      onDoubleClick={() => setCount(count + 1)}
      style={{ display: "contents" }}
    >
      <div id="slot-payload" style={{ display: "contents" }}>{children}</div>
    </section>
  );
}
