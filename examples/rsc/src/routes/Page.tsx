/**
 * A Server Component. Ordinary React, owned by `@vitejs/plugin-react`, never
 * compiled and never shipped — it runs in the `react-server` graph, reads the
 * catalog there, and sends the browser markup plus a few props.
 */
import { Suspense } from "react";
import { CATEGORIES, pageOf, recommendationFor, type Category } from "../data/catalog";
import { money } from "../lib/money";
import { AddToCart } from "../client/AddToCart";
import { Cart } from "../client/Cart";
import { CategoryTabs } from "../client/CategoryTabs";
import { PickPanel } from "../client/PickPanel";
import { Pager } from "../client/Pager";
import { SlotShell } from "../client/SlotShell";

/**
 * An async Server Component: it awaits the lookup and hands the compiled
 * component plain, resolved props, so the streamed markup and the client's own
 * render agree exactly.
 */
async function Recommendation({ category }: { category: Category }) {
  const pick = await recommendationFor(category);
  return <PickPanel name={pick.name} price={pick.price} />;
}

export function Page({ category, page }: { category: Category; page: number }) {
  const slice = pageOf(category, page);

  return (
    <div className="shop">
      <header className="masthead">
        <div>
          <h1>Fine Grained Goods</h1>
          <p className="tagline">
            catalog read on node <b id="server-runtime">{process.versions.node}</b> ·{" "}
            <b id="category">{category}</b> · showing{" "}
            <b id="range">
              {slice.from}–{slice.to}
            </b>{" "}
            of <b id="total-items">{slice.total}</b>
          </p>
        </div>
        <Cart />
      </header>

      <CategoryTabs categories={CATEGORIES} active={category} />

      <SlotShell>
        {/* The shell does not wait for this. `Recommendation` is an async Server
            Component, so React sends everything above it immediately with the
            fallback in place, and streams the compiled subtree in when the
            lookup settles. */}
        <Suspense fallback={<p className="pick" id="pick-pending">Looking for a recommendation…</p>}>
          <PickPanel pick={recommendationFor(category)} />
        </Suspense>

        <ul className="grid" id="grid">
          {slice.items.map((product) => (
            <li className="card" key={product.id} data-product={product.id}>
              <div className="thumb" style={{ background: product.swatch }} aria-hidden="true">
                {product.glyph}
              </div>
              <h2>{product.name}</h2>
              <p className="blurb">{product.blurb}</p>
              <p className="price">{money(product.price)}</p>
              <AddToCart id={product.id} name={product.name} price={product.price} />
            </li>
          ))}
        </ul>
      </SlotShell>

      <Pager category={category} page={slice.page} pages={slice.pages} />

      <footer className="notes">
        <p>
          The grid above is server-rendered React that never reaches your browser, and only the page you are
          looking at is ever sent. The cart is compiled by react-fgr: adding an item writes the text nodes that
          changed and re-runs nothing. Paging or switching category fetches a whole new RSC payload — the cart
          keeps its contents, its DOM, and its setup count through every one of them.
        </p>
        <p>
          <code>__fgrSetups</code> in the console counts how many times each compiled component function has
          been called.
        </p>
      </footer>
    </div>
  );
}
