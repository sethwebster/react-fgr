// One application, five ecosystem libraries, ordinary React source.
// Compiled units run on the reactive graph; library React components run as
// islands; library hooks run as hook islands with per-field reactivity.

import * as React from "react";
import { create, useStore } from "zustand";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { MemoryRouter, Routes, Route, useNavigate, useLocation } from "react-router-dom";
import { useForm } from "react-hook-form";
import { format } from "date-fns";

const useCart = create((set) => ({
  items: [],
  add: (name) => set((s) => ({ items: [...s.items, { id: Date.now(), name }] })),
  clear: () => set({ items: [] }),
}));

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const fetchDeals = () =>
  new Promise((resolve) => setTimeout(() => resolve(["compiler", "runtime", "islands"]), 400));

function Nav() {
  renderCount("Nav");
  const navigate = useNavigate();
  const location = useLocation();
  const count = useStore(useCart, (s) => s.items.length);
  return (
    <nav class="nav">
      <button onClick={() => navigate("/")} class={location.pathname === "/" ? "on" : ""}>deals</button>
      <button onClick={() => navigate("/cart")} class={location.pathname === "/cart" ? "on" : ""}>cart ({count})</button>
    </nav>
  );
}

function Deals() {
  renderCount("Deals");
  const { data, isPending } = useQuery({ queryKey: ["deals"], queryFn: fetchDeals });
  const add = useStore(useCart, (s) => s.add);
  return (
    <section>
      <h2>deals · {format(new Date(2026, 7, 15), "MMM d")}</h2>
      {isPending ? <p class="muted">loading…</p> : (
        <ul>{data.map((deal) => <li key={deal}>{deal} <button onClick={() => add(deal)}>add</button></li>)}</ul>
      )}
    </section>
  );
}

function Cart() {
  renderCount("Cart");
  const items = useStore(useCart, (s) => s.items);
  const clear = useStore(useCart, (s) => s.clear);
  const { register, handleSubmit, formState } = useForm({ defaultValues: { promo: "" } });
  const promo = register("promo");
  const [applied, setApplied] = useState("");
  return (
    <section>
      <h2>cart</h2>
      <ul>{items.map((item) => <li key={item.id}>{item.name}</li>)}</ul>
      <form onSubmit={handleSubmit((values) => setApplied(values.promo))}>
        <input placeholder="promo code" name={promo.name} ref={promo.ref} onInput={promo.onChange} onBlur={promo.onBlur} />
        <button type="submit">apply</button>
        <span class="muted"> {formState.isDirty ? "edited" : "untouched"}{applied ? ` · applied ${applied}` : ""}</span>
      </form>
      <button onClick={() => clear()}>clear</button>
    </section>
  );
}

export function App() {
  renderCount("App");
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/"]}>
        <main>
          <h1>ecosystem</h1>
          <Nav />
          <Routes>
            <Route path="/" element={<Deals />} />
            <Route path="/cart" element={<Cart />} />
          </Routes>
        </main>
      </MemoryRouter>
    </QueryClientProvider>
  );
}
