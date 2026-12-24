'use client';
import { useEffect, useState } from 'react';
import type { GenieEvent } from '@/genie/events';
import { rupees, type Turn } from '@/lib/chat-client';

export type Message = { id: number; turn: number; user?: string; event?: GenieEvent };
type Props = { message: Message; disabled: boolean; onSend: (input: Turn) => void };

export default function ChatMessage({ message, disabled, onSend }: Props) {
  if (message.user) {
    return <div className="message user-message"><span className="sr-only">You: </span>{message.user}</div>;
  }
  const event = message.event;
  if (!event) return null;
  return <div className="message genie-message">
    {event.type === 'text' && <p><span className="sr-only">Genie: </span>{event.text}</p>}
    {(event.type === 'tool_start' || event.type === 'tool_end') && <details className="tool-line">
      <summary><span className="tool-indicator" aria-hidden="true">{event.type === 'tool_start' ? '◌' : event.ok ? '✓' : '!'}</span>{event.label}</summary>
      <pre>{event.type === 'tool_start' ? 'Working on it…' : JSON.stringify(event.detail, null, 2)}</pre>
    </details>}
    {event.type === 'options' && <div className="option-list" aria-label="Food options">
      {event.options.map(({ dish, restaurant, eta_minutes, reason }) => <button
        key={dish.id} className="food-option" disabled={disabled}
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
        <div className="option-bottom"><strong>{rupees(dish.price)}</strong><span>{eta_minutes} min</span><span className="option-arrow" aria-hidden="true">↗</span></div>
      </button>)}
    </div>}
    {event.type === 'question' && <div className="question">
      <p>{event.question}</p>
      <div className="choice-list">{event.choices.map((choice, index) => <button
        className="button secondary" disabled={disabled} key={`${choice}-${index}`}
        onClick={() => onSend({ text: choice, via: 'typed' })}
      >{choice}</button>)}</div>
    </div>}
    {event.type === 'preview' && <Preview event={event} disabled={disabled} onAction={action => onSend({ action, via: 'typed' })} />}
  </div>;
}

function Preview({ event, disabled, onAction }: {
  event: Extract<GenieEvent, { type: 'preview' }>;
  disabled: boolean;
  onAction: (action: 'confirm' | 'reject') => void;
}) {
  const { preview, stage } = event;
  const [expired, setExpired] = useState(() => Date.parse(preview.expires_at) <= Date.now());
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, Date.parse(preview.expires_at) - Date.now()));
    return () => clearTimeout(timer);
  }, [preview.expires_at]);
  return <section className="preview-card" aria-label="Check your order">
    <span className="eyebrow">{stage === 'second' ? 'ONE MORE CHECK' : 'READY WHEN YOU ARE'}</span>
    <h3>{stage === 'second' ? `Confirm the total: ${rupees(preview.total)}` : 'Shall we make it happen?'}</h3>
    <ul className="plain-list">{preview.items.map(item => <li key={item.dish.id}><span>{item.quantity} × {item.dish.name}</span><strong>{rupees(item.line_total)}</strong></li>)}</ul>
    <p className="total-line"><span>Total · {preview.eta_minutes} min</span><strong>{rupees(preview.total)}</strong></p>
    <p className="fine-print">No delivery fees or taxes.</p>
    <p className="address-line">To: {preview.address}</p>
    {preview.needs_acknowledgement && <p className="preview-warning">
      {preview.reasons.includes('ABOVE_2000') ? 'This order is above ₹2,000.' : 'This order is above your usual budget.'}{' '}
      {stage === 'second' ? 'Tap to confirm this exact total.' : 'We’ll ask you to confirm the total once more.'}
    </p>}
    {expired && <p role="status">This preview has expired. Confirm to get a fresh preview and check it again.</p>}
    <div className="preview-actions">
      <button className="button primary" disabled={disabled} onClick={() => onAction('confirm')}>{stage === 'second' ? `Confirm ${rupees(preview.total)}` : 'Confirm order'}</button>
      <button className="button secondary" disabled={disabled} aria-label="Cancel preview" onClick={() => onAction('reject')}>Cancel</button>
    </div>
    <p className="fine-print">Demo only. No real food is delivered.</p>
  </section>;
}
