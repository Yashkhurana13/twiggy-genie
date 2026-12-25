'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { CartOut, OrderOut } from '@/core/schemas';
import { api, ApiError, requiresSignIn } from '@/lib/chat-client';
import { useOrderChanges, useStore } from './store';
import OrderCard from './order-card';
import { useConfirmDialog } from './confirm-dialog';
import { ErrorNotice } from './ui';
import styles from './order-detail.module.css';
export default function OrderDetail({ id }: { id: string }) {
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  const { signInPath, setQuantity, setCart } = useStore();
  const [order, setOrder] = useState<OrderOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const revision = useRef(0);
  const changed = useCallback(() => { ++revision.current; setRetry(value => value + 1); }, []);
  useOrderChanges(changed);
  const update = useCallback((value: OrderOut) => { ++revision.current; setOrder(value); }, []);
  const signIn = useCallback(() => router.replace(signInPath(`/orders/${encodeURIComponent(id)}`)), [router, signInPath, id]);
  useEffect(() => {
    const abort = new AbortController();
    const request = ++revision.current;
    api<OrderOut>(`/api/orders/${encodeURIComponent(id)}`, { signal: abort.signal }).then(value => {
      if (!abort.signal.aborted && request === revision.current) { setOrder(value); setLoading(false); setMissing(false); setError(''); }
    }).catch(e => {
      if (abort.signal.aborted || request !== revision.current) return;
      if (requiresSignIn(e)) { signIn(); return; }
      if (e instanceof ApiError && [403, 404].includes(e.status)) setMissing(true);
      else setError('Couldn’t load this order. Try again.');
      setLoading(false);
    });
    return () => abort.abort();
  }, [id, retry, signIn]);
  async function again(opener: HTMLElement) {
    if (!order || locked.current) return;
    locked.current = true; setBusy(true); setError('');
    const skipped: string[] = [];
    let added = false;
    let replacementApproved = false;
    try {
      for (const item of order.items) {
        const cart = await api<CartOut>('/api/cart');
        const existing = cart.items.find(current => current.dish.id === item.dish_id)?.quantity ?? 0;
        if (existing >= item.quantity) { setCart(cart); added = true; continue; }
        try { await setQuantity(item.dish_id, item.quantity); added = true; }
        catch (e) {
          if (requiresSignIn(e)) { signIn(); return; }
          if (e instanceof ApiError && e.code === 'CART_HAS_OTHER_RESTAURANT') {
            if (!replacementApproved && !await ask({ heading: 'Replace cart?', message: `This will replace your cart from ${cart?.restaurant?.name ?? 'another restaurant'} with the dishes from this order.`, action: 'Replace cart', safe: 'Keep cart', opener })) return;
            replacementApproved = true;
            try { await setQuantity(item.dish_id, item.quantity, { replaceCart: true }); added = true; }
            catch (replacementError) { if (requiresSignIn(replacementError)) { signIn(); return; } skipped.push(item.name); }
          } else skipped.push(item.name);
        }
      }
      if (skipped.length) setError(`${skipped.join(', ')} couldn’t be added. ${added ? 'The other dishes are in your cart.' : 'Choose something else from the menu.'}`);
      else router.push('/cart');
    } catch (e) {
      if (requiresSignIn(e)) signIn();
      else setError('Couldn’t load your cart. Try ordering again.');
    } finally { locked.current = false; setBusy(false); }
  }
  return <main id="main" className={`page-content ${styles.page}`}><Link href="/orders" className={styles.back}>← All orders</Link>{!order && <h1>Your order</h1>}
    {loading ? <p role="status">Getting your order…</p> : missing ? <section className="card"><h2>We couldn’t find that order</h2><p>Check your orders to find the meal you’re looking for.</p><Link className="button primary" href="/orders">View your orders</Link></section> : <>
      <ErrorNotice message={error} />{!order ? <button className="button secondary" onClick={() => { setError(''); setLoading(true); setRetry(n => n + 1); }}>Try again</button> : <>
        <OrderCard key={order.id} order={order} onChange={update} expanded detail disabled={busy} onSignInRequired={signIn}
          actions={<button className={`button ${['DELIVERED', 'CANCELLED'].includes(order.status) ? 'primary' : 'secondary'}`} disabled={busy || !order.items.length} onClick={event => void again(event.currentTarget)}>Order again</button>} />
        {busy && <p role="status">Adding dishes to your cart…</p>}
      </>}
    </>}
    {dialog}
  </main>;
}
