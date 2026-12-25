'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { OrderOut } from '@/core/schemas';
import { api, ApiError, requiresSignIn } from '@/lib/chat-client';
import { useOrderChanges, useStore } from './store';
import OrderCard, { useOrderAgain } from './order-card';
import { Button, EmptyState, ErrorNotice, Skeleton } from './ui';
import { Icon } from './icons';
import type { OrderCatalogue } from './order-card.catalogue';
import styles from './order-detail.module.css';
export default function OrderDetail({ id, catalogue }: { id: string; catalogue?: OrderCatalogue }) {
  const router = useRouter();
  const { signInPath } = useStore();
  const [order, setOrder] = useState<OrderOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const revision = useRef(0);
  const changed = useCallback(() => { ++revision.current; setRetry(value => value + 1); }, []);
  useOrderChanges(changed);
  const update = useCallback((value: OrderOut) => { ++revision.current; setOrder(value); }, []);
  const signIn = useCallback(() => router.replace(signInPath(`/orders/${encodeURIComponent(id)}`)), [router, signInPath, id]);
  const { again, busy, error: reorderError, dialog } = useOrderAgain(order, signIn);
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
  return <main id="main" className={`page-content ${styles.page}`}><Link href="/orders" className={styles.back}><Icon name="arrow-left" />All orders</Link>{!order && <h1>Your order</h1>}
    {loading ? <Skeleton variant="dish-card" label="Getting your order…" /> : missing ? <EmptyState title="We couldn’t find that order" action={<Link className="button primary" href="/orders">View your orders</Link>} /> : <>
      <ErrorNotice message={error || reorderError} />{!order ? <button className="button secondary" onClick={() => { setError(''); setLoading(true); setRetry(n => n + 1); }}>Try again</button> : <>
        <OrderCard key={order.id} order={order} catalogue={catalogue} onChange={update} expanded detail disabled={busy} onSignInRequired={signIn}
          actions={<Button variant={['DELIVERED', 'CANCELLED'].includes(order.status) ? 'primary' : 'secondary'} busy={busy} disabled={!order.items.length} onClick={event => void again(event.currentTarget)}>Order again</Button>} />
        {busy && <p role="status">Adding dishes to your cart…</p>}
      </>}
    </>}
    {dialog}
  </main>;
}
