'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { OrderOut, PreviewOut } from '@/core/schemas';
import { api, ApiError, requiresSignIn, rupees } from '@/lib/chat-client';
import { ConfirmationNotice } from './confirmation';
import { useStore } from './store';
import { ErrorNotice, Price, QuantityStepper, VegMark } from './ui';
import styles from './cart.module.css';

const reviewAgain = 'Your cart changed. Review your order again before confirming.';
const expired = 'This bill has expired. Review your order again before confirming.';
const uncertain = "We couldn't confirm whether your order went through. Check your orders before trying again.";
const diets = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-vegetarian' };
const allergens: Record<string, string> = { peanut: 'peanuts', tree_nut: 'tree nuts', dairy: 'dairy', gluten: 'gluten', soy: 'soy', egg: 'egg', shellfish: 'shellfish', fish: 'fish' };
function customerWarning(message: string) {
  return message.replace('does not satisfy all your diet rules', 'doesn’t match your food preferences').replace('outside your delivery city', 'too far from your delivery address').replace('order limit', 'limit for this order').replaceAll('tree_nut', 'tree nuts');
}
type Bill = { preview: PreviewOut; version: number; second: boolean };
export default function Cart() {
  const router = useRouter();
  const { user, ready, cart, setCart, refreshCart, setQuantity, signInPath, openGenie } = useStore();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [bill, updateBill] = useState<Bill | null>(null);
  const billRef = useRef<Bill | null>(null);
  const previewRequest = useRef(0);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [error, setError] = useState('');
  const [unknown, setUnknown] = useState(false);
  function setBill(value: Bill | null) { billRef.current = value; updateBill(value); }
  useEffect(() => {
    if (!ready) return;
    if (!user) { router.replace(signInPath('/cart')); return; }
    let active = true;
    refreshCart().then(() => { if (active) { setLoading(false); setLoadError(''); } }).catch(e => {
      if (!active) return;
      if (requiresSignIn(e)) router.replace(signInPath('/cart'));
      else { setLoadError('Couldn’t load your cart. Try again.'); setLoading(false); }
    });
    return () => { active = false; };
  }, [ready, user, refreshCart, router, signInPath, retry]);
  useEffect(() => {
    const request = previewRequest;
    const changed = () => {
      ++previewRequest.current;
      if (billRef.current) { billRef.current = null; updateBill(null); setError(reviewAgain); }
    };
    window.addEventListener('twiggy:cart-changed', changed);
    return () => { window.removeEventListener('twiggy:cart-changed', changed); ++request.current; };
  }, []);
  useEffect(() => {
    if (!bill) return;
    const timer = setTimeout(() => { billRef.current = null; updateBill(null); setError(expired); }, Math.max(0, Date.parse(bill.preview.expires_at) - Date.now()));
    return () => clearTimeout(timer);
  }, [bill]);
  async function change(action: () => Promise<unknown>) {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError(billRef.current ? reviewAgain : ''); setBill(null); ++previewRequest.current;
    try { await action(); }
    catch (e) {
      if (requiresSignIn(e)) router.replace(signInPath('/cart'));
      else setError(e instanceof Error ? customerWarning(e.message) : 'Couldn’t change your cart. Try again.');
    } finally { locked.current = false; setBusy(false); }
  }
  async function review() {
    if (locked.current || unknown) return;
    locked.current = true; setBusy(true); setError('');
    const request = ++previewRequest.current;
    const version = request;
    try {
      const preview = await api<PreviewOut>('/api/orders/preview', { method: 'POST', body: '{}' });
      if (request !== previewRequest.current) { setError(reviewAgain); return; }
      if (Date.parse(preview.expires_at) <= Date.now()) { setError(expired); return; }
      setBill({ preview, version, second: false });
    } catch (e) {
      if (requiresSignIn(e)) router.replace(signInPath('/cart'));
      else setError(e instanceof Error ? customerWarning(e.message) : 'Couldn’t review your order. Try again.');
    } finally { locked.current = false; setBusy(false); }
  }
  async function confirm(acknowledge: boolean) {
    const current = billRef.current;
    if (!current || locked.current || unknown) return;
    if (current.version !== previewRequest.current) { setBill(null); setError(reviewAgain); return; }
    if (Date.parse(current.preview.expires_at) <= Date.now()) { setBill(null); setError(expired); return; }
    if (current.preview.needs_acknowledgement && !current.second) { setBill({ ...current, second: true }); return; }
    // Only the explicit second-step button can supply the acknowledgement.
    if (current.preview.needs_acknowledgement && !acknowledge) return;
    locked.current = true; setBusy(true); setError('');
    try {
      const placed = await api<OrderOut>('/api/orders', { method: 'POST', body: JSON.stringify({ confirmation_id: current.preview.confirmation_id, ...(acknowledge && current.second ? { acknowledge_total: current.preview.total } : {}) }) });
      setBill(null); setCart(null); router.push(`/orders/${encodeURIComponent(placed.id)}`);
    } catch (e) {
      setBill(null);
      if (requiresSignIn(e)) { router.replace(signInPath('/cart')); return; }
      if (!(e instanceof ApiError) || e.status >= 500) { setUnknown(true); setError(uncertain); return; }
      if (e.code === 'CONFIRMATION_EXPIRED') setError(expired);
      else if (e.code === 'CONFIRMATION_USED') setError('This bill has already been used; check your orders. Review your order again if needed.');
      else setError('This bill is no longer current. Review your order again before confirming.');
    } finally { locked.current = false; setBusy(false); }
  }
  const limits = cart && [...new Set([...(user ? [user.diet] : []), ...cart.rules.diets])].map(diet => diets[diet]).concat(
    [...new Set([...(user?.allergens ?? []), ...cart.rules.allergens])].map(allergen => `no ${allergens[allergen]}`),
    cart.rules.max_total !== null ? [`up to ${rupees(cart.rules.max_total)}`] : [],
  ).join(', ');
  return <main id="main" className={`page-content ${styles.page}`}>
    <h1>Your cart</h1>
    {!ready || !user || loading ? <p role="status">Getting your cart…</p> : loadError ? <><ErrorNotice message={loadError} /><button className="button secondary" onClick={() => { setLoading(true); setRetry(n => n + 1); }}>Try again</button></> : <>
      <ErrorNotice message={error} />{unknown && <Link className="button secondary" href="/orders">Check your orders</Link>}
      {!cart?.items.length ? <section className="card"><h2>Your cart is empty</h2><div className={styles.actions}><Link className="button primary" href="/">Browse restaurants</Link><button className="button genie-button" onClick={() => openGenie()}>Ask Genie</button></div></section> : <div className={styles.columns}>
        <section aria-label="Cart items" className={styles.items}>
          <div className={styles.heading}><h2><Link href={`/restaurants/${encodeURIComponent(cart.restaurant!.id)}`}>{cart.restaurant!.name}</Link></h2><button className="text-button" disabled={busy} onClick={() => { if (window.confirm('Clear all items from your cart?')) void change(async () => { await api('/api/cart', { method: 'DELETE' }); setCart(null); }); }}>Clear cart</button></div>
          <ul className={styles.list}>{cart.items.map(item => <li key={item.dish.id}>
            <div className={styles.dish}><VegMark type={item.dish.veg_type} /><div><h3>{item.dish.name}</h3><p><Price value={item.dish.price} /> each</p></div><Price value={item.line_total} /></div>
            <div className={styles.actions}><QuantityStepper label={`${item.dish.name} quantity`} quantity={item.quantity} disabled={busy} onChange={quantity => void change(() => setQuantity(item.dish.id, quantity))} /><button className="text-button" disabled={busy} aria-label={`Remove ${item.dish.name}`} onClick={() => void change(() => setQuantity(item.dish.id, 0))}>Remove</button></div>
          </li>)}</ul>
          <Link className="button secondary" href={`/restaurants/${encodeURIComponent(cart.restaurant!.id)}`}>Add more items</Link>
        </section>
        <aside className={styles.summary} aria-label="Order summary">
          <h2>Delivery address</h2><p className="address-line">{user.addressText}</p><Link href="/account">Change address</Link>
          <p className={styles.estimate}>Estimated arrival {cart.eta_minutes} min</p>
          <h3>Saved limits for this order</h3><p>{limits || 'No extra limits for this order.'}</p>
          {cart.warnings.length > 0 && <div role="status"><h3>Before you order</h3><ul>{cart.warnings.map((warning, i) => <li key={i}>{customerWarning(warning)}</li>)}</ul></div>}
          <p className="total-line"><span>Total</span><Price value={cart.total} /></p><p className="muted">No delivery fees or taxes.</p>
          {bill ? <section className={styles.bill} aria-label="Review your order"><h2>Review your order</h2>
            <ul className="plain-list">{bill.preview.items.map(item => <li key={item.dish.id}><span>{item.quantity} × {item.dish.name}</span><Price value={item.line_total} /></li>)}</ul>
            <p className="total-line"><span>Total</span><Price value={bill.preview.total} /></p><p>{bill.preview.address}</p><p>Estimated arrival {bill.preview.eta_minutes} min</p>
            <ConfirmationNotice event={{ type: 'preview', preview: bill.preview, stage: bill.second ? 'second' : 'first', bill: '' }} />
            <p className="fine-print">Preview release. Payments and deliveries are simulated.</p>
            <div className={styles.actions}>
              {bill.second ? <button className="button primary full" disabled={busy} onClick={() => void confirm(true)}>Yes, order for {rupees(bill.preview.total)}</button> : <button className="button primary full" disabled={busy} onClick={() => void confirm(false)}>Confirm order</button>}
              <button className="button secondary full" disabled={busy} onClick={() => setBill(null)}>Edit cart</button>
            </div>
          </section> : <button className="button primary full" disabled={busy || unknown} onClick={() => void review()}>Review order</button>}
          {busy && <p role="status">Updating your order…</p>}
        </aside>
      </div>}
    </>}
  </main>;
}
