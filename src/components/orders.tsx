'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Profile } from '@/core/types';
import type { OrderOut } from '@/core/schemas';
import { api, requiresSignIn } from '@/lib/chat-client';
import Shell, { ErrorNotice } from './shell';
import OrderCard from './order-card';
export default function Orders() {
  const router = useRouter();
  const [orders, setOrders] = useState<OrderOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    api<Profile>('/api/me', { signal: abort.signal }).then(() => api<OrderOut[] | { orders: OrderOut[] }>('/api/orders', { signal: abort.signal })).then(value => { setOrders(Array.isArray(value) ? value : value.orders); setLoading(false); }).catch(e => { if (!abort.signal.aborted) { if (requiresSignIn(e)) { router.replace('/?signin=1'); return; } setError(e instanceof Error ? e.message : 'Couldn’t load your orders.'); setLoading(false); } });
    return () => abort.abort();
  }, [reload, router]);
  const update = useCallback((order: OrderOut) => setOrders(previous => previous.map(item => item.id === order.id ? order : item)), []);
  return <Shell active="orders"><main id="main" className="page-content"><div className="page-title"><span className="eyebrow">THE FOOD DIARY</span><h1>Your orders<span className="red-period">.</span></h1><p className="muted">From the first yes to the last bite. Sped-up demo tracking.</p></div><ErrorNotice message={error} />{error && <button className="button secondary" onClick={() => { setLoading(true); setError(''); setReload(value => value + 1); }}>Try again</button>}{loading && <p role="status">Getting your orders…</p>}{!loading && !error && !orders.length && <div className="empty-state"><h2>Nothing on the bill yet.</h2><p>Start with a craving. Genie will take it from there.</p><Link className="button primary" href="/chat">Find some food ↗</Link></div>}<div className="orders-grid">{orders.map(order => <OrderCard key={order.id} order={order} onChange={update} />)}</div></main></Shell>;
}
