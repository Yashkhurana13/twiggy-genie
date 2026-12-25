'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Profile } from '@/core/types';
import type { OrderOut } from '@/core/schemas';
import { api, requiresSignIn } from '@/lib/chat-client';
import { Button, EmptyState, ErrorNotice, Skeleton } from './ui';
import { useOrderChanges, useStore } from './store';
import type { OrderCatalogue } from './order-card.catalogue';
import styles from './orders.module.css';
import OrderCard, { PastOrderCard } from './order-card';
export default function Orders({ catalogue }: { catalogue?: OrderCatalogue } = {}) {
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
    <ErrorNotice message={error} />{error && <Button variant="secondary" onClick={() => { setLoading(!orders.length); setError(''); setReload(value => value + 1); }}>Try again</Button>}
    {loading ? <Skeleton variant="dish-card" label="Getting your orders…" /> : (!error || orders.length > 0) && <>
      {!orders.length ? <EmptyState title="No orders yet" action={<Link className="button primary" href="/">Browse restaurants</Link>} /> : <>
        <section aria-labelledby="current-orders"><h2 id="current-orders">Current orders</h2>
          {current.length ? <div className="orders-grid">{current.map(order => <OrderCard key={order.id} order={order} catalogue={catalogue} onChange={update} expanded onSignInRequired={signIn} />)}</div> : <p className="muted">You have no current orders.</p>}
        </section>
        <section aria-labelledby="past-orders"><h2 id="past-orders">Past orders</h2>
          {past.length ? <div className={styles.history}>{past.map(order => <PastOrderCard key={order.id} order={order} catalogue={catalogue} onSignInRequired={signIn} />)}</div> : <p className="muted">Your past orders will appear here.</p>}
        </section>
      </>}
    </>}
  </main>;
}
