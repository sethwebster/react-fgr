import Link from "next/link";
import { Suspense } from "react";
import { featured } from "../lib/catalog";
import { money } from "../lib/format";

async function Featured() {
  const products = await featured();
  return (
    <ul className="product-grid" id="featured">
      {products.map((product) => (
        <li key={product.slug}>
          <Link href={`/products/${product.slug}`} data-product={product.slug}>
            <span className="swatch" style={{ background: product.swatches[0] }} />
            <b>{product.name}</b>
            <span>{money(product.price)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function HomePage() {
  return (
    <section>
      <h1>Gear that stays out of the way</h1>
      <Suspense fallback={<p>Loading…</p>}>
        <Featured />
      </Suspense>
    </section>
  );
}
