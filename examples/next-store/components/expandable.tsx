"use client";

import { useState } from "react";
import ReadMore from "./read-more";

export default function Expandable(props: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const { children } = props;
  const readText = !open ? "Read more..." : "Read less...";

  return (
    <>
      {open && <div className="space-y-6">{children}</div>}
      <ReadMore onClick={() => setOpen(!open)}>{readText}</ReadMore>
    </>
  );
}
