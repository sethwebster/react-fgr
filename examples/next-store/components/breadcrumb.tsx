"use client";
import { useParams, useSelectedLayoutSegment } from "next/navigation";

export function Breadcrumb() {
  const segment = useSelectedLayoutSegment();
  const params = useParams();
  const slug = params?.slug;
  if (!segment) return null;
  return (
    <nav id="breadcrumb">
      <span data-segment>{segment}</span>
      {typeof slug === "string" ? <span data-slug>/ {slug}</span> : null}
    </nav>
  );
}
