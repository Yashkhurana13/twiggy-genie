import type { CartOut } from '@/core/schemas';
import { rupees } from '@/lib/chat-client';
export default function Cart({ cart }: { cart: CartOut | null }) {
  return <div className="cart-content">
    <div className="cart-heading"><span className="eyebrow">THE SIDE ORDER</span><h2>Your cart<span aria-hidden="true">↙</span></h2></div>
    {!cart?.items.length ? <div className="empty-cart"><div className="tiffin" aria-hidden="true"><i /><i /><i /></div><h3>Room for something good.</h3><p>Your next good meal starts here.</p><p className="muted">Pick a dish with Genie.<br />We’ll keep the bill here.</p></div> : <>
      <p className="cart-restaurant">{cart.restaurant?.name}</p><ul className="cart-items">{cart.items.map(item => <li key={item.dish.id}><div className="quantity-mark">{item.quantity}×</div><div><strong>{item.dish.name}</strong><small>{rupees(item.dish.price)} each</small></div><b>{rupees(item.line_total)}</b></li>)}</ul>
      <div className="cart-totals"><p><span>Total</span><strong>{rupees(cart.total)}</strong></p><p><span>Estimated arrival</span><b>{cart.eta_minutes} min</b></p></div>
      <p className="fine-print">No delivery fees or taxes.</p>
      {(cart.rules.diets.length > 0 || cart.rules.allergens.length > 0 || cart.rules.max_total !== null) && <div className="cart-rules"><strong>For this order</strong>{cart.rules.diets.length > 0 && <p>{cart.rules.diets.join(', ')}</p>}{cart.rules.allergens.length > 0 && <p>No {cart.rules.allergens.map(a => a.replace('_', ' ')).join(', ')}</p>}{cart.rules.max_total !== null && <p>Up to {rupees(cart.rules.max_total)}</p>}</div>}
      {cart.warnings.map((warning, i) => <p className="error-notice" key={i}>{warning}</p>)}
    </>}
    <div className="cart-note"><span aria-hidden="true">✳</span><p>You get the final say.<br />Nothing’s ordered until you confirm.</p></div>
  </div>;
}
