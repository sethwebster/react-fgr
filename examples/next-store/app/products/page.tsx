import Link from "next/link";
import { Suspense } from "react";
import { CategoryFilter } from "../../components/category-filter";
import { SearchBox } from "../../components/search-box";
import { CATEGORIES, listProducts } from "../../lib/catalog";
import { money } from "../../lib/format";

async function Listing({ category, q }: { category?: string; q?: string }) {
  const products = await listProducts({ category, q });
  if (products.length === 0) return <p id="no-results">Nothing matches.</p>;
  return (
    <ul className="product-grid" id="listing">
      {products.map((product) => (
        <li key={product.slug}>
          <Link href={`/products/${product.slug}`} data-product={product.slug}>
            <span className="swatch" style={{ background: product.swatches[0] }} />
            <b>{product.name}</b>
            <span>{money(product.price)}</span>
            {product.stock === 0 ? <em>out of stock</em> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default async function ProductsPage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string; q?: string }>;
}) {
  const { category, q } = await searchParams;
  return (
    <section>
      <h1>Catalog</h1>
      <Suspense>
        <SearchBox />
        <CategoryFilter categories={CATEGORIES} />
      </Suspense>
      <Suspense fallback={<p>Loading…</p>}>
        <Listing category={category} q={q} />
      </Suspense>
    </section>
  );
}
