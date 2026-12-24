'use client';
import { useEffect, useState } from 'react';
import { OrderOut } from '@/core/schemas';
import { api, rupees, statusLabel } from '@/lib/chat-client';
import { ErrorNotice } from './shell';

export function useOrderTracking(orderId: string | undefined, onOrder: (order: OrderOut) => void, enabled = true) {
  const [connection, setConnection] = useState('');
  useEffect(() => {
    if (!orderId || !enabled) return;
    const source = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/events`);
    let stopped = false;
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
        else update(await api<OrderOut>(`/api/orders/${encodeURIComponent(orderId!)}`));
      } catch { if (!stopped) setConnection('Checking the latest status…'); }
    }
    source.onmessage = receive;
    source.addEventListener('status', event => { if (event instanceof MessageEvent) void receive(event); });
    source.onerror = () => { if (!stopped) setConnection('Reconnecting to order updates…'); };
    return () => { stopped = true; source.close(); };
  }, [orderId, onOrder, enabled]);
  return connection;
}
export default function OrderCard({ order, onChange, disabled = false, track = true }: { order: OrderOut; onChange: (order: OrderOut) => void; disabled?: boolean; track?: boolean }) {
  const active = order.status !== 'DELIVERED' && order.status !== 'CANCELLED';
  const connection = useOrderTracking(order.id, onChange, active && track);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function cancel() {
    setBusy(true); setError('');
    try { onChange(await api<OrderOut>(`/api/orders/${encodeURIComponent(order.id)}/cancel`, { method: 'POST' })); }
    catch (e) { setError(e instanceof Error ? e.message : 'Couldn’t cancel. Refresh the order status.'); }
    finally { setBusy(false); }
  }
  return <article className="order-card" aria-label={`Order ${order.id}`}>
    <div className="section-line"><span className="eyebrow">Order {order.id}</span><strong className="status-badge">{statusLabel(order.status)}</strong></div>
    <h3>Your food’s journey</h3><p className="muted">Sped-up demo · Realistic ETA {order.eta_minutes} min</p>
    <ol className="timeline">{order.timeline.map(step => <li key={step.status}><span className="timeline-dot" /><span>{statusLabel(step.status)}</span><time dateTime={step.at}>{new Date(step.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</time></li>)}</ol>
    <ul className="plain-list">{order.items.map(item => <li key={item.dish_id}><span>{item.quantity} × {item.name}</span><strong>{rupees(item.line_total)}</strong></li>)}</ul>
    <p className="total-line"><span>Total</span><strong>{rupees(order.total)}</strong></p><p className="address-line">To: {order.address}</p>
    <p role="status">{connection}</p><ErrorNotice message={error} />
    {order.can_cancel && <button className="button secondary" disabled={disabled || busy} onClick={cancel}>{busy ? 'Cancelling…' : 'Cancel order'}</button>}
  </article>;
}
