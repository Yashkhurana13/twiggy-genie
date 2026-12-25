'use client';
import { useEffect, useState } from 'react';
import type { GenieEvent } from '@/genie/events';
import { rupees, statusLabel, type Turn } from '@/lib/chat-client';
import { ConfirmationActions, ConfirmationNotice } from './confirmation';

export type Message = { id: number; turn: number; user?: string; event?: GenieEvent };
type Props = { message: Message; disabled: boolean; previous?: boolean; offeredDishIds?: string[]; onSend: (input: Turn) => void };

const statuses = new Set(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']);
const toolErrors = new Map([
  ['RESTAURANT_CLOSED', 'This restaurant is closed.'],
  ['DIET_BLOCKED', 'This dish doesn’t fit your diet.'],
  ['ALLERGEN_BLOCKED', 'This dish contains an allergen you avoid.'],
  ['OUT_OF_DELIVERY_AREA', 'This restaurant can’t deliver to you.'],
  ['CART_EMPTY', 'Your cart is empty.'],
  ['CART_HAS_OTHER_RESTAURANT', 'Choose whether to replace your cart.'],
  ['CART_ITEMS_CONFLICT', 'Some items no longer fit your food rules.'],
  ['OVER_MAX_TOTAL', 'Your cart is above your budget.'],
  ['QUANTITY_LIMIT', 'Choose between 1 and 20 of each dish.'],
  ['CONFIRMATION_EXPIRED', 'Ask for a fresh preview.'],
  ['CONFIRMATION_INVALID', 'Ask for a fresh preview.'],
  ['CART_CHANGED', 'Check a fresh preview before confirming.'],
  ['CANNOT_CANCEL', 'This order can’t be cancelled now.'],
  ['UNAVAILABLE', 'Please try another choice.'],
]);
const wholeNumber = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function toolDetails(detail: unknown): string {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return '';
  const words: string[] = [];
  if ('count' in detail && wholeNumber(detail.count)) words.push(`${detail.count} ${detail.count === 1 ? 'dish' : 'dishes'}`);
  if ('items' in detail && wholeNumber(detail.items)) words.push(`${detail.items} ${detail.items === 1 ? 'item' : 'items'}`);
  if ('total' in detail && wholeNumber(detail.total)) words.push(rupees(detail.total));
  if ('status' in detail && typeof detail.status === 'string' && statuses.has(detail.status)) words.push(statusLabel(detail.status));
  if ('code' in detail && typeof detail.code === 'string') {
    const explanation = toolErrors.get(detail.code);
    if (explanation) words.push(explanation);
  }
  return words.join(', ');
}

export default function ChatMessage({ message, disabled, previous = false, offeredDishIds, onSend }: Props) {
  if (message.user) {
    return <div className="message user-message"><span className="sr-only">You: </span>{message.user}</div>;
  }
  const event = message.event;
  if (!event) return null;
  const detail = event.type === 'tool_end' ? toolDetails(event.detail) : '';
  const toolLabel = (event.type === 'tool_start' || event.type === 'tool_end') && <><span className="tool-indicator" aria-hidden="true">{event.type === 'tool_start' ? '◌' : event.ok ? '✓' : '!'}</span>{event.label}</>;
  return <div className="message genie-message">
    {event.type === 'text' && <p><span className="sr-only">Genie: </span>{event.text}</p>}
    {toolLabel && (detail ? <details className="tool-line"><summary>{toolLabel}</summary><p className="tool-detail">{detail}</p></details>
      : <div className="tool-line"><p className="tool-label">{toolLabel}</p></div>)}
    {event.type === 'options' && <div className={`option-list${previous ? ' previous-options' : ''}`} aria-label={previous ? 'Earlier food options' : 'Food options'}>
      {event.options.map(({ dish, restaurant, eta_minutes, reason }) => <button
        key={dish.id} className="food-option" disabled={disabled || (offeredDishIds !== undefined && !offeredDishIds.includes(dish.id))}
        aria-label={`Choose ${dish.name} from ${restaurant.name}, ${rupees(dish.price)}, ${eta_minutes} minutes`}
        onClick={() => onSend({ choose_dish_id: dish.id, via: 'typed' })}
      >
        <div className="option-top">
          <span className={`food-type ${dish.veg_type === 'veg' ? 'veg' : 'nonveg'}`}>
            {dish.jain_friendly ? 'JAIN' : dish.veg_type === 'veg' ? 'VEG' : dish.veg_type === 'egg' ? 'EGG' : 'NON-VEG'}
          </span>
          <span>{dish.rating} ★</span>
        </div>
        <h3>{dish.name}</h3>
        <p className="restaurant-name">{restaurant.name}</p>
        <p className="option-reason">{reason}</p>
        <p className="option-allergens">{dish.allergens.length ? `Contains ${dish.allergens.map(a => a.replace('_', ' ')).join(', ')}` : 'No listed allergens'}</p>
        <div className="option-bottom"><strong>{rupees(dish.price)}</strong><span>{eta_minutes} min</span><span className="option-choose">Choose</span></div>
      </button>)}
    </div>}
    {event.type === 'question' && <div className="question">
      <p>{event.question}</p>
      <div className="choice-list">{event.choices.map((choice, index) => <button
        className="button secondary" disabled={disabled || previous} key={`${choice}-${index}`}
        onClick={() => onSend({ text: choice, via: 'typed' })}
      >{choice}</button>)}</div>
    </div>}
    {event.type === 'preview' && <Preview event={event} disabled={disabled || previous} onAction={(action, bill) => onSend({ action, bill, via: 'typed' })} />}
  </div>;
}

function Preview({ event, disabled, onAction }: {
  event: Extract<GenieEvent, { type: 'preview' }>;
  disabled: boolean;
  onAction: (action: 'confirm' | 'reject', bill: string) => void;
}) {
  const { preview, stage } = event;
  const [expired, setExpired] = useState(() => Date.parse(preview.expires_at) <= Date.now());
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, Date.parse(preview.expires_at) - Date.now()));
    return () => clearTimeout(timer);
  }, [preview.expires_at]);
  return <section className={`preview-card ${stage === 'second' ? 'preview-second' : ''}`} aria-label="Check your order">
    <span className="eyebrow">{stage === 'second' ? 'ONE MORE CHECK' : 'READY WHEN YOU ARE'}</span>
    <h3>{stage === 'second' ? `One more yes for ${rupees(preview.total)}` : 'Shall we make it happen?'}</h3>
    <ul className="plain-list">{preview.items.map(item => <li key={item.dish.id}><span>{item.quantity} × {item.dish.name}</span><strong>{rupees(item.line_total)}</strong></li>)}</ul>
    <p className="total-line"><span>Total · {preview.eta_minutes} min</span><strong>{rupees(preview.total)}</strong></p>
    <p className="fine-print">No delivery fees or taxes.</p>
    <p className="address-line">To: {preview.address}</p>
    <ConfirmationNotice event={event} />
    {expired && <p role="status">This preview has expired. Confirm to get a fresh preview and check it again.</p>}
    <ConfirmationActions event={event} disabled={disabled} onAction={onAction} />
    <p className="fine-print">Demo only. No real food is delivered.</p>
  </section>;
}
