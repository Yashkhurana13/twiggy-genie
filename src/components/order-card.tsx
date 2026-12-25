'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { OrderOut } from '@/core/schemas';
import { api, requiresSignIn, rupees, statusLabel } from '@/lib/chat-client';
import { ErrorNotice } from './ui';
import styles from './order-card.module.css';
import OrderProgress, { orderHeading } from './order-progress';

export function useOrderTracking(orderId: string | undefined, onOrder: (order: OrderOut) => void, enabled = true, onSignInRequired?: () => void) {
  const router = useRouter();
  const [connection, setConnection] = useState('');
  useEffect(() => {
    if (!orderId || !enabled) return;
    const source = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/events`);
    let stopped = false;
    const abort = new AbortController();
    function signIn() {
      stopped = true; source.close();
      setConnection('Order updates are paused until you sign in.');
      if (onSignInRequired) onSignInRequired(); else router.replace('/signin?next=%2Forders');
    }
    function update(order: OrderOut) {
      if (stopped) return;
      onOrder(order); setConnection('');
      if (order.status === 'DELIVERED' || order.status === 'CANCELLED') { stopped = true; source.close(); }
    }
    async function receive(event: MessageEvent<string>) {
      try {
        const data = JSON.parse(event.data);
        const parsed = OrderOut.safeParse(data.order ?? data);
        if (parsed.success) update(parsed.data);
        else update(OrderOut.parse(await api<OrderOut>(`/api/orders/${encodeURIComponent(orderId!)}`, { signal: abort.signal })));
      } catch (e) {
        if (stopped) return;
        if (requiresSignIn(e)) { signIn(); return; }
        setConnection('Checking the latest status…');
      }
    }
    source.onmessage = receive;
    source.addEventListener('status', event => { if (event instanceof MessageEvent) void receive(event); });
    source.onerror = async () => {
      if (stopped) return;
      setConnection('Reconnecting to order updates…');
      try {
        update(OrderOut.parse(await api<OrderOut>(`/api/orders/${encodeURIComponent(orderId)}`, { signal: abort.signal })));
        if (!stopped) setConnection('Reconnecting to order updates…');
      }
      catch (e) { if (!stopped && requiresSignIn(e)) signIn(); }
    };
    return () => { stopped = true; abort.abort(); source.close(); };
  }, [orderId, onOrder, enabled, onSignInRequired, router]);
  return connection;
}
export default function OrderCard({ order, onChange, disabled = false, track = true, expanded = false, onSignInRequired }: { order: OrderOut; onChange: (order: OrderOut) => void; disabled?: boolean; track?: boolean; expanded?: boolean; onSignInRequired?: () => void }) {
  const router = useRouter();
  const active = order.status !== 'DELIVERED' && order.status !== 'CANCELLED';
  const connection = useOrderTracking(order.id, onChange, active && track, onSignInRequired);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [error, setError] = useState('');
  async function cancel() {
    if (locked.current || !window.confirm('Cancel this order?')) return;
    locked.current = true;
    setBusy(true); setError('');
    try { onChange(await api<OrderOut>(`/api/orders/${encodeURIComponent(order.id)}/cancel`, { method: 'POST' })); }
    catch (e) {
      if (requiresSignIn(e)) { if (onSignInRequired) onSignInRequired(); else router.replace('/signin?next=%2Forders'); return; }
      setError(e instanceof Error ? e.message : 'Couldn’t cancel. Refresh the order status.');
    }
    finally { locked.current = false; setBusy(false); }
  }
  const orderLabel = `Order #${order.id.slice(0, 6)}`;
  return <article className={`order-card ${styles.card}`} aria-label={orderLabel}>
    <div className="section-line"><Link href={`/orders/${encodeURIComponent(order.id)}`} title={order.id}>{orderLabel}</Link>{!expanded && <strong className="status-badge">{statusLabel(order.status)}</strong>}</div>
    <h3>{orderHeading[order.status]}</h3><p className="muted">Estimated arrival {order.eta_minutes} min</p>
    {expanded ? <><p className="muted">Placed <time dateTime={order.placed_at}>{new Date(order.placed_at).toLocaleString('en-IN')}</time></p><OrderProgress order={order} />{active && <p className="fine-print">Tracking runs faster than real time in this preview.</p>}</> : <ol className="timeline">{order.timeline.map(step => <li key={step.status}><span className="timeline-dot" /><span>{statusLabel(step.status)}</span><time dateTime={step.at}>{new Date(step.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</time></li>)}</ol>}
    <ul className="plain-list">{order.items.map(item => <li key={item.dish_id}><span>{item.quantity} × {item.name}</span><strong>{rupees(item.line_total)}</strong></li>)}</ul>
    <p className="total-line"><span>Total</span><strong>{rupees(order.total)}</strong></p><p className="address-line">To: {order.address}</p>
    <p role="status">{connection}</p><ErrorNotice message={error} />
    {order.can_cancel && <button className="button secondary" disabled={disabled || busy} onClick={cancel}>{busy ? 'Cancelling…' : 'Cancel order'}</button>}
  </article>;
}
