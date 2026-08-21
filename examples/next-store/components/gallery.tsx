"use client";
import { useState } from "react";

/** Swatch picker standing in for a product image gallery. */
export function Gallery({ name, swatches }: { name: string; swatches: string[] }) {
  const [active, setActive] = useState(0);
  return (
    <figure className="gallery">
      <div id="gallery-active" className="gallery-main" style={{ background: swatches[active] }} aria-label={`${name} in finish ${active + 1}`} />
      <div className="gallery-thumbs">
        {swatches.map((color, index) => (
          <button
            key={color}
            className={index === active ? "thumb selected" : "thumb"}
            data-thumb={index}
            style={{ background: color }}
            onClick={() => setActive(index)}
          />
        ))}
      </div>
    </figure>
  );
}
