"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

export function CategoryFilter({ categories }: { categories: readonly string[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const active = params.get("category");

  const pick = (category: string | null) => {
    const next = new URLSearchParams(params);
    if (category) next.set("category", category);
    else next.delete("category");
    router.replace(`${pathname}?${next}`);
  };

  return (
    <nav id="category-filter">
      <button className={active === null ? "chip selected" : "chip"} data-category="all" onClick={() => pick(null)}>
        All
      </button>
      {categories.map((category) => (
        <button
          key={category}
          className={active === category ? "chip selected" : "chip"}
          data-category={category}
          onClick={() => pick(category)}
        >
          {category}
        </button>
      ))}
    </nav>
  );
}
