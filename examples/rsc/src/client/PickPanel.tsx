"use client";

import { Suspense, use } from "react";
import { money } from "../lib/money";
import { setupRan } from "../lib/instrument";

/** Suspends on a promise handed across the seam unresolved. Not exported: an
 *  export across a `"use client"` boundary is a React component, and `PickPanel`
 *  calls this one directly. */
function Recommendation({ pick }: { pick: Promise<{ name: string; price: number }> }) {
  setupRan("Recommendation");
  const chosen = use(pick);
  return (
    <p className="pick" id="pick">
      Buyers also liked <b id="pick-name">{chosen.name}</b> at <b id="pick-price">{money(chosen.price)}</b>
    </p>
  );
}

/** The compiled runtime's own boundary, and the root of this component. */
export function PickPanel({ pick }: { pick: Promise<{ name: string; price: number }> }) {
  setupRan("PickPanel");
  return (
    <Suspense fallback={<p className="pick" id="pick-pending">Looking for a recommendation…</p>}>
      <Recommendation pick={pick} />
    </Suspense>
  );
}
