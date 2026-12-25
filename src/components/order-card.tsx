'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { OrderOut } from '@/core/schemas';
import { api, ApiError, requiresSignIn, rupees, statusLabel } from '@/lib/chat-client';
import { useConfirmDialog } from './confirm-dialog';
import { Button, ErrorNotice } from './ui';
import { FoodPhoto } from './food-photo';
import { Icon } from './icons';
import styles from './order-card.module.css';
import OrderProgress, { orderHeading } from './order-progress';
import { announceOrderChange, useStore } from './store';
import type { OrderCatalogue } from './order-card.catalogue';

export function useOrderTracking(orderId: string | undefined, onOrder: (order: OrderOut) => void, enabled = true, onSignInRequired?: () => void) {
  const router = useRouter();
  const [connection, setConnection] = useState('');
  useEffect(() => {
    if (!orderId || !enabled) return;
    const source = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/events`);
    let stopped = false;
    let revision = 0;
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
      const request = ++revision;
      try {
        const data = JSON.parse(event.data);
        const parsed = OrderOut.safeParse(data.order ?? data);
        const value = parsed.success ? parsed.data : OrderOut.parse(await api<OrderOut>(`/api/orders/${encodeURIComponent(orderId!)}`, { signal: abort.signal }));
        if (request === revision) update(value);
      } catch (e) {
        if (stopped || request !== revision) return;
        if (requiresSignIn(e)) { signIn(); return; }
        setConnection('Checking the latest status…');
      }
    }
    source.onmessage = receive;
    source.addEventListener('status', event => { if (event instanceof MessageEvent) void receive(event); });
    source.onerror = async () => {
      if (stopped) return;
      const request = ++revision;
      setConnection('Reconnecting to order updates…');
      try {
        const value = OrderOut.parse(await api<OrderOut>(`/api/orders/${encodeURIComponent(orderId)}`, { signal: abort.signal }));
        if (stopped || request !== revision) return;
        update(value);
        if (!stopped) setConnection('Reconnecting to order updates…');
      }
      catch (e) { if (!stopped && request === revision && requiresSignIn(e)) signIn(); }
    };
    return () => { stopped = true; abort.abort(); source.close(); };
  }, [orderId, onOrder, enabled, onSignInRequired, router]);
  return connection;
}
export function orderDate(value: string) {
  const date = new Date(value);
  return `${date.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })}, ${date.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase()}`;
}
export function useOrderAgain(order: OrderOut | null, signIn: () => void) {
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  const { setQuantity, readCart } = useStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const locked = useRef(false);
  async function again(opener: HTMLElement) {
    if (!order || locked.current) return;
    locked.current = true; setBusy(true); setError('');
    const skipped: string[] = [];
    let added = false;
    let replacementApproved = false;
    try {
      for (const item of order.items) {
        const cart = await readCart();
        const existing = cart.items.find(current => current.dish.id === item.dish_id)?.quantity ?? 0;
        if (existing >= item.quantity) { added = true; continue; }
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
  return { again, busy, error, dialog };
}

let catalogueRequest: Promise<OrderCatalogue> | undefined;
function useOrderCatalogue(provided?: OrderCatalogue) {
  const [loaded, setLoaded] = useState<OrderCatalogue>();
  useEffect(() => {
    if (provided) return;
    let active = true;
    catalogueRequest ??= import('./order-card.catalogue').then(module => module.orderCatalogue);
    void catalogueRequest.then(value => { if (active) setLoaded(value); }).catch(() => { catalogueRequest = undefined; });
    return () => { active = false; };
  }, [provided]);
  return provided ?? loaded;
}

function restaurantForOrder(order: OrderOut, catalogue?: OrderCatalogue) {
  if (!catalogue || !order.items.length) return null;
  const id = catalogue.dishRestaurants[order.items[0].dish_id];
  if (!id || !order.items.every(item => catalogue.dishRestaurants[item.dish_id] === id)) return null;
  return catalogue.restaurants[id] ?? null;
}

export function PastOrderCard({ order, catalogue, onSignInRequired }: { order: OrderOut; catalogue?: OrderCatalogue; onSignInRequired: () => void }) {
  const { again, busy, error, dialog } = useOrderAgain(order, onSignInRequired);
  const resolvedCatalogue = useOrderCatalogue(catalogue);
  const restaurant = restaurantForOrder(order, resolvedCatalogue);
  return <article className={styles.pastCard} aria-label={`Order ${order.id.slice(0, 6)}`}>
    <Link className={styles.pastLink} href={`/orders/${encodeURIComponent(order.id)}`}>
      <span className={styles.photoStack}>{order.items.slice(0, 3).map(item => <FoodPhoto key={item.dish_id} food={item.name} ratio="1 / 1" sizes="64px" />)}</span>
      <span className={styles.pastInfo}><strong>{restaurant?.name ?? 'Your meal'}</strong><span>{order.items.map(item => `${item.quantity} × ${item.name}`).join(', ')}</span><time dateTime={order.placed_at}>{orderDate(order.placed_at)}</time></span>
      <span className={styles.pastTotal}><strong>{rupees(order.total)}</strong><span className={`${styles.status} ${order.status === 'CANCELLED' ? styles.cancelled : ''}`}>{statusLabel(order.status)}</span></span>
    </Link>
    <div className={styles.pastActions}><Link className="text-button" href={`/orders/${encodeURIComponent(order.id)}`}>View order<Icon name="chevron-right" size={16} /></Link><Button variant="secondary" disabled={!order.items.length} busy={busy} onClick={event => void again(event.currentTarget)}>Order again</Button></div>
    <ErrorNotice message={error} />{dialog}
  </article>;
}

export default function OrderCard({ order, catalogue, onChange, disabled = false, track = true, expanded = false, detail = false, actions, onSignInRequired }: { order: OrderOut; catalogue?: OrderCatalogue; onChange: (order: OrderOut) => void; disabled?: boolean; track?: boolean; expanded?: boolean; detail?: boolean; actions?: ReactNode; onSignInRequired?: () => void }) {
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  const active = order.status !== 'DELIVERED' && order.status !== 'CANCELLED';
  const connection = useOrderTracking(order.id, onChange, active && track, onSignInRequired);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [error, setError] = useState('');
  async function cancel(opener: HTMLElement) {
    if (locked.current) return;
    locked.current = true;
    try {
      if (!await ask({ heading: 'Cancel order?', message: 'This will cancel your order.', action: 'Cancel order', safe: 'Keep order', opener })) return;
      setBusy(true); setError('');
      onChange(await api<OrderOut>(`/api/orders/${encodeURIComponent(order.id)}/cancel`, { method: 'POST' }));
      announceOrderChange(); }
    catch (e) {
      if (requiresSignIn(e)) { if (onSignInRequired) onSignInRequired(); else router.replace('/signin?next=%2Forders'); return; }
      setError(e instanceof Error ? e.message : 'Couldn’t cancel. Refresh the order status.');
    }
    finally { locked.current = false; setBusy(false); }
  }
  const resolvedCatalogue = useOrderCatalogue(catalogue);
  const restaurant = restaurantForOrder(order, resolvedCatalogue);
  const orderLabel = `Order ${order.id.slice(0, 6)}`;
  const Heading = detail ? 'h1' : 'h3';
  return <article className={`order-card ${styles.card} ${detail ? styles.detail : ''}`} aria-label={orderLabel}>
    <header className={styles.tracking}>
      <div className={styles.statusLine}><span className={`${styles.status} ${order.status === 'CANCELLED' ? styles.cancelled : ''}`}>{statusLabel(order.status)}</span><span className={styles.orderId}>{detail ? orderLabel : <Link href={`/orders/${encodeURIComponent(order.id)}`} title={order.id}>{orderLabel}</Link>}</span></div>
      <Heading className="order-status">{orderHeading[order.status]}</Heading>
      {active && <p className={styles.arrival}><Icon name="clock" />Arriving in about <strong>{order.eta_minutes} min</strong></p>}
      <p className={styles.date}><time dateTime={order.placed_at}>{orderDate(order.placed_at)}</time></p>
      {(expanded || active) && <OrderProgress order={order} />}
      {connection && <p role="status" className={styles.connection}>{connection}</p>}
    </header>
    <div className={styles.contents}>
      <section className={styles.meal} aria-label="Ordered items">
        <div className={styles.mealTitle}>{restaurant ? <FoodPhoto restaurantId={restaurant.id} ratio="1 / 1" sizes="48px" className={styles.restaurantPhoto} /> : <Icon name="bag" />}<h2>{restaurant ? <Link href={`/restaurants/${encodeURIComponent(restaurant.id)}`}>{restaurant.name}</Link> : 'Your meal'}</h2></div>
        <ul className={styles.items}>{order.items.map(item => <li key={item.dish_id}>
          <FoodPhoto food={item.name} ratio="1 / 1" sizes="56px" /><div><h3>{item.name}</h3><p>{item.quantity} × {rupees(item.unit_price)}</p></div><strong>{rupees(item.line_total)}</strong>
        </li>)}</ul>
      </section>
      <div className={styles.details}>
        <section className={styles.bill} aria-label="Bill details"><h2>Bill details</h2><dl><div><dt>Item total</dt><dd>{rupees(order.total)}</dd></div><div className={styles.fees}><dt>Delivery fee and taxes: none in this preview</dt></div><div className={styles.toPay}><dt>To pay</dt><dd>{rupees(order.total)}</dd></div></dl></section>
        <section className={styles.address} aria-label="Delivery address"><Icon name="pin" /><div><h2>Deliver to</h2><p>{order.address}</p></div></section>
      </div>
    </div>
    <ErrorNotice message={error} />
    <div className={styles.actions}>{order.can_cancel && <Button variant="text" className={styles.cancel} disabled={disabled} busy={busy} onClick={event => void cancel(event.currentTarget)}>Cancel order</Button>}{actions}</div>
    {dialog}
  </article>;
}
