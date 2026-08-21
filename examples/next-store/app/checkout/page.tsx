import { CheckoutForm } from "../../components/checkout-form";
import { submitOrder } from "./actions";

export default function CheckoutPage() {
  return (
    <section>
      <h1>Checkout</h1>
      <CheckoutForm submit={submitOrder} />
    </section>
  );
}
