import { notFound } from "next/navigation";
import { AddToCart } from "../../../components/add-to-cart";
import { Gallery } from "../../../components/gallery";
import { getProduct } from "../../../lib/catalog";
import { money } from "../../../lib/format";

export default async function ProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const product = await getProduct(slug);
  if (!product) notFound();
  return (
    <article className="product-page">
      <Gallery name={product.name} swatches={product.swatches} />
      <div>
        <h1 id="product-name">{product.name}</h1>
        <p id="product-price">{money(product.price)}</p>
        <p>{product.blurb}</p>
        <AddToCart slug={product.slug} name={product.name} price={product.price} stock={product.stock} />
      </div>
    </article>
  );
}
