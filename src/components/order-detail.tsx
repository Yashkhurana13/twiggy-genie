'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { OrderOut } from '@/core/schemas';
import { api, ApiError, requiresSignIn } from '@/lib/chat-client';
import { useStore } from './store';
import OrderCard from './order-card';
import { ErrorNotice } from './ui';
import styles from './order-detail.module.css';
export default function OrderDetail({ id }: { id: string }) {
  const router = useRouter();
  const { signInPath, setQuantity, cart } = useStore();
  const [order, setOrder] = useState<OrderOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const signIn = useCallback(() => router.replace(signInPath(`/orders/${encodeURIComponent(id)}`)), [router, signInPath, id]);
  useEffect(() => {
    const abort = new AbortController();
    api<OrderOut>(`/api/orders/${encodeURIComponent(id)}`, { signal: abort.signal }).then(value => {
      if (!abort.signal.aborted) { setOrder(value); setLoading(false); }
    }).catch(e => {
      if (abort.signal.aborted) return;
      if (requiresSignIn(e)) { signIn(); return; }
      if (e instanceof ApiError && [403, 404].includes(e.status)) setMissing(true);
      else setError('Couldn’t load this order. Try again.');
      setLoading(false);
    });
    return () => abort.abort();
  }, [id, retry, signIn]);
  async function again() {
    if (!order || locked.current) return;
    locked.current = true; setBusy(true); setError('');
    const skipped: string[] = [];
    let added = false;
    let replacementApproved = false;
    try {
      for (const item of order.items) {
        try { await setQuantity(item.dish_id, item.quantity); added = true; }
        catch (e) {
          if (requiresSignIn(e)) { signIn(); return; }
          if (e instanceof ApiError && e.code === 'CART_HAS_OTHER_RESTAURANT') {
            if (!replacementApproved && !window.confirm(`Replace your cart from ${cart?.restaurant?.name ?? 'another restaurant'} with the dishes from this order?`)) return;
            replacementApproved = true;
            try { await setQuantity(item.dish_id, item.quantity, { replaceCart: true }); added = true; }
            catch (replacementError) { if (requiresSignIn(replacementError)) { signIn(); return; } skipped.push(item.name); }
          } else skipped.push(item.name);
        }
      }
      if (skipped.length) setError(`${skipped.join(', ')} couldn’t be added. ${added ? 'The other dishes are in your cart.' : 'Choose something else from the menu.'}`);
      else router.push('/cart');
    } finally { locked.current = false; setBusy(false); }
  }
  return <main id="main" className={`page-content ${styles.page}`}><Link href="/orders" className={styles.back}>Your orders</Link><h1>Your order</h1>
    {loading ? <p role="status">Getting your order…</p> : missing ? <section className="card"><h2>We couldn’t find that order</h2><p>Check your orders to find the meal you’re looking for.</p><Link className="button primary" href="/orders">View your orders</Link></section> : <>
      <ErrorNotice message={error} />{!order ? <button className="button secondary" onClick={() => { setError(''); setLoading(true); setRetry(n => n + 1); }}>Try again</button> : <>
        <OrderCard key={order.id} order={order} onChange={setOrder} expanded onSignInRequired={signIn} />
        <div className={styles.actions}><button className="button primary" disabled={busy || !order.items.length} onClick={() => void again()}>Order again</button><Link className="button secondary" href="/cart">View cart</Link></div>
        {busy && <p role="status">Adding dishes to your cart…</p>}
      </>}
    </>}
  </main>;
}
