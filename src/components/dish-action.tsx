'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import type { DishOut } from '@/core/schemas';
import { ApiError } from '@/lib/chat-client';
import { useStore } from './store';
import { Button, QuantityStepper } from './ui';
import styles from './dish-action.module.css';

function ReplacementDialog({ restaurantName, onReplace, onKeep }: { restaurantName: string; onReplace(): void; onKeep(): void }) {
  const title = useId();
  const description = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const focusables = () => [...(dialog.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    keep.current?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onKeep(); }
      if (event.key !== 'Tab') return;
      const buttons = focusables();
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    const contain = (event: FocusEvent) => {
      if (event.target instanceof Node && !dialog.current?.contains(event.target)) keep.current?.focus();
    };
    document.addEventListener('keydown', trap);
    document.addEventListener('focusin', contain);
    return () => {
      document.removeEventListener('keydown', trap);
      document.removeEventListener('focusin', contain);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [onKeep]);
  return createPortal(<div className={styles.overlay}><div ref={dialog} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby={title} aria-describedby={description}>
    <h2 id={title}>Start a new cart?</h2><p id={description}>Your cart has food from {restaurantName}. Adding this will remove it.</p>
    <div className={styles.buttons}><button className="button primary" onClick={onReplace}>Start new cart</button><button ref={keep} className="button secondary" onClick={onKeep}>Keep current cart</button></div>
  </div></div>, document.body);
}

function dishError(error: unknown) {
  const code = error instanceof ApiError ? error.code : undefined;
  const messages: Record<string, string> = {
    DIET_BLOCKED: 'This dish does not fit your diet. Choose another dish or check your preferences in Account.',
    ALLERGEN_BLOCKED: 'This dish contains an allergen you avoid. Choose another dish.',
    RESTAURANT_CLOSED: 'This restaurant is closed now. Try another restaurant or check back later.',
    OUT_OF_DELIVERY_AREA: 'This restaurant cannot deliver to your address. Choose another restaurant or check your address in Account.',
    QUANTITY_LIMIT: 'You can order up to 20 of each dish. Reduce the quantity to continue.',
    OVER_MAX_TOTAL: 'This would exceed your cart budget. Remove an item or change your budget in Account.',
    CART_ITEMS_CONFLICT: 'This dish does not fit the preferences for your cart. Review your cart before adding it.',
    NOT_FOUND: 'This dish is no longer available in your cart or menu. Refresh the menu or review your cart.',
    RATE_LIMITED: 'Too many changes at once. Wait a moment, then try again.',
  };
  return (code && messages[code]) || 'Your cart could not be updated. Check your connection and try again.';
}

export function DishAction({ dish, isOpen, deliverable, signInNext }: { dish: Pick<DishOut, 'id' | 'name'>; isOpen: boolean; deliverable: boolean; signInNext: string }) {
  const { user } = useStore();
  if (user && deliverable === false) return null;
  // A profile switch unmounts any pending confirmation or dish error.
  return <DishActionForUser key={JSON.stringify(user)} dish={dish} isOpen={isOpen} signInNext={signInNext} />;
}

function DishActionForUser({ dish, isOpen, signInNext }: { dish: Pick<DishOut, 'id' | 'name'>; isOpen: boolean; signInNext: string }) {
  const { user, ready, cart, setQuantity, signInPath } = useStore();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState('');
  const [replacement, setReplacement] = useState<number | null>(null);
  const errorId = useId();
  const quantity = cart?.items.find(item => item.dish.id === dish.id)?.quantity ?? 0;
  const change = async (next: number, replaceCart = false) => {
    if (!user) { router.push(signInPath(signInNext)); return; }
    if (busy.current) return;
    busy.current = true; setPending(true); setError(''); setReplacement(null);
    try { await setQuantity(dish.id, next, replaceCart ? { replaceCart: true } : undefined); }
    catch (failure) {
      if (failure instanceof ApiError && failure.code === 'CART_HAS_OTHER_RESTAURANT' && !replaceCart) setReplacement(next);
      else if (failure instanceof ApiError && failure.status === 401) router.push(signInPath(signInNext));
      else setError(dishError(failure));
    } finally { busy.current = false; setPending(false); }
  };
  return <div className={styles.action} aria-busy={pending} aria-describedby={error ? errorId : undefined}>
    {!isOpen ? <span className={styles.closed}>Closed now</span> : quantity > 0 && user
      ? <QuantityStepper quantity={quantity} label={dish.name} disabled={!ready} busy={pending} onChange={next => void change(next)} />
      : <Button variant="secondary" size="small" className={styles.add} aria-label={`Add ${dish.name}`} busy={pending} disabled={!ready} onClick={() => void change(1)}>ADD</Button>}
    {error && <p id={errorId} className={styles.error} role="alert">{error}</p>}
    {replacement !== null && <ReplacementDialog restaurantName={cart?.restaurant?.name ?? 'another restaurant'} onReplace={() => void change(replacement, true)} onKeep={() => setReplacement(null)} />}
  </div>;
}
