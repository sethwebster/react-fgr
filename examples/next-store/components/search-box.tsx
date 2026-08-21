"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

export function SearchBox() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [text, setText] = useState(params.get("q") ?? "");

  const apply = (q: string) => {
    setText(q);
    const next = new URLSearchParams(params);
    if (q) next.set("q", q);
    else next.delete("q");
    router.replace(`${pathname}?${next}`);
  };

  return <input id="search" placeholder="Search the catalog" value={text} onChange={(event) => apply(event.target.value)} />;
}
