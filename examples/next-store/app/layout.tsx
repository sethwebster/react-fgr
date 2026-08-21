import Link from "next/link";
import type { ReactNode } from "react";
import { CartButton } from "../components/cart-button";
import { CartDrawer } from "../components/cart-drawer";
import "./store.css";

export const metadata = { title: "Northslope Supply" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="site-header">
          <Link id="home-link" href="/">
            Northslope Supply
          </Link>
          <nav>
            <Link id="catalog-link" href="/products">
              Catalog
            </Link>
            <CartButton />
          </nav>
        </header>
        <CartDrawer />
        <main>{children}</main>
      </body>
    </html>
  );
}
