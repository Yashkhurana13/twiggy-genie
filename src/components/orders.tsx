'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Profile } from '@/core/types';
import type { OrderOut } from '@/core/schemas';
import { api, requiresSignIn, rupees, statusLabel } from '@/lib/chat-client';
import { ErrorNotice } from './ui';
import { useOrderChanges, useStore } from './store';
import styles from './orders.module.css';
import OrderCard, { orderDate } from './order-card';
export default function Orders() {
  const router = useRouter();
  const { signInPath } = useStore();
  const [orders, setOrders] = useState<OrderOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const revision = useRef(0);
  const tracked = useRef(new Map<string, OrderOut>());
  const changed = useCallback(() => { ++revision.current; setReload(value => value + 1); }, []);
  useOrderChanges(changed);
  const signIn = useCallback(() => router.replace(signInPath('/orders')), [router, signInPath]);
  useEffect(() => {
    const abort = new AbortController();
    const request = ++revision.current;
    tracked.current.clear();
    api<Profile>('/api/me', { signal: abort.signal }).then(() => api<OrderOut[] | { orders: OrderOut[] }>('/api/orders', { signal: abort.signal })).then(value => {
      if (abort.signal.aborted || request !== revision.current) return;
      setOrders((Array.isArray(value) ? value : value.orders).map(order => tracked.current.get(order.id) ?? order)); setLoading(false); setError('');
    }).catch(e => {
      if (abort.signal.aborted || request !== revision.current) return;
      if (requiresSignIn(e)) { signIn(); return; }
      setError('Couldn’t load your orders. Try again.'); setLoading(false);
    });
    return () => abort.abort();
  }, [reload, signIn]);
  const update = useCallback((order: OrderOut) => { tracked.current.set(order.id, order); setOrders(previous => previous.map(item => item.id === order.id ? order : item)); }, []);
  const sorted = [...orders].sort((a, b) => Date.parse(b.placed_at) - Date.parse(a.placed_at));
  const current = sorted.filter(order => !['DELIVERED', 'CANCELLED'].includes(order.status));
  const past = sorted.filter(order => ['DELIVERED', 'CANCELLED'].includes(order.status));
  return <main id="main" className={`page-content ${styles.page}`}>
    <div className="page-title"><h1>Your orders</h1><p className="muted">Track your current orders and view past meals.</p></div>
    <ErrorNotice message={error} />{error && <button className="button secondary" onClick={() => { setLoading(!orders.length); setError(''); setReload(value => value + 1); }}>Try again</button>}
    {loading ? <p role="status">Getting your orders…</p> : (!error || orders.length > 0) && <>
      {!orders.length ? <section className="empty-state"><h2>No orders yet</h2><p>Choose a meal to get started.</p><div className={styles.actions}><Link className="button primary" href="/">Browse restaurants</Link></div></section> : <>
        <section aria-labelledby="current-orders"><h2 id="current-orders">Current orders</h2>
          {current.length ? <div className="orders-grid">{current.map(order => <OrderCard key={order.id} order={order} onChange={update} expanded onSignInRequired={signIn} />)}</div> : <p className="muted">You have no current orders.</p>}
        </section>
        <section aria-labelledby="past-orders"><h2 id="past-orders">Past orders</h2>
          {past.length ? <ul className={styles.history}>{past.map(order => <li key={order.id}><Link href={`/orders/${encodeURIComponent(order.id)}`}>
            <time dateTime={order.placed_at}>{orderDate(order.placed_at)}</time>
            <span className={styles.dishes}>{order.items.map(item => `${item.quantity} × ${item.name}`).join(', ')}</span><strong>{rupees(order.total)}</strong><span>{statusLabel(order.status)}</span>
          </Link></li>)}</ul> : <p className="muted">Your past orders will appear here.</p>}
        </section>
      </>}
    </>}
  </main>;
}
