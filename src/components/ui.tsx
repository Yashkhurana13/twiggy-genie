import type { ReactNode } from 'react';
import { rupees } from '@/lib/chat-client';

export function VegMark({ type = 'veg' }: { type?: 'veg' | 'egg' | 'nonveg' }) {
  const label = { veg: 'Vegetarian', egg: 'Contains egg', nonveg: 'Non-vegetarian' }[type];
  return <span className={`veg-mark ${type}`} role="img" aria-label={label}><i aria-hidden="true" /></span>;
}
export function Price({ value }: { value: number }) { return <strong className="price">{rupees(value)}</strong>; }
export function QuantityStepper({ quantity, onChange, disabled = false, label = 'Quantity' }: { quantity: number; onChange(quantity: number): void; disabled?: boolean; label?: string }) {
  return <div className="quantity-stepper" role="group" aria-label={label}><button type="button" className="text-button" aria-label={`Decrease ${label}`} disabled={disabled || quantity <= 0} onClick={() => onChange(quantity - 1)}>−</button><output aria-live="polite">{quantity}</output><button type="button" className="text-button" aria-label={`Increase ${label}`} disabled={disabled || quantity >= 20} onClick={() => onChange(quantity + 1)}>+</button></div>;
}
export function Skeleton({ label = 'Loading' }: { label?: string }) { return <div className="skeleton" role="status"><span className="sr-only">{label}</span></div>; }
export function Notice({ children }: { children: ReactNode }) { return <div className="notice" role="status">{children}</div>; }

export function ErrorNotice({ message }: { message: string }) {
  return message ? <p className="error-notice" role="alert">{message}</p> : null;
}
