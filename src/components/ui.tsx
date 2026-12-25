'use client';
import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode, type RefObject } from 'react';
import { rupees } from '@/lib/chat-client';
import { FoodPhoto } from './food-photo';
import { Icon } from './icons';

export function VegMark({ type = 'veg' }: { type?: 'veg' | 'egg' | 'nonveg' }) {
  const label = { veg: 'Vegetarian', egg: 'Contains egg', nonveg: 'Non-vegetarian' }[type];
  return <span className={`veg-mark ${type}`} role="img" aria-label={label}><i aria-hidden="true" /></span>;
}
export function Price({ value }: { value: number }) { return <strong className="price">{rupees(value)}</strong>; }

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'text' | 'genie';
  size?: 'default' | 'small';
  busy?: boolean;
};
export function Button({ variant = 'primary', size = 'default', busy = false, disabled, className = '', children, type = 'button', ...props }: ButtonProps) {
  return <button type={type} {...props} className={`button ${variant === 'genie' ? 'genie-button' : variant} ${size === 'small' ? 'button--small' : ''} ${className}`} disabled={disabled || busy} aria-busy={busy || undefined}>
    <span className={busy ? 'button-content button-content--busy' : 'button-content'}>{children}</span>
    {busy && <span className="spinner" aria-hidden="true" />}
  </button>;
}

export function RailArrows({ rail, label }: { rail: RefObject<HTMLDivElement | null>; label: string }) {
  const scroll = (direction: number) => rail.current?.scrollBy({
    left: direction * rail.current.clientWidth,
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
  });
  return <div className="browse-rail-arrows">
    <Button variant="secondary" aria-label={`Previous ${label}`} onClick={() => scroll(-1)}><Icon name="chevron-right" style={{ transform: 'scaleX(-1)' }} /></Button>
    <Button variant="secondary" aria-label={`Next ${label}`} onClick={() => scroll(1)}><Icon name="chevron-right" /></Button>
  </div>;
}

export function RatingBadge({ rating }: { rating: number }) {
  return <span className={`rating-badge ${rating < 3.5 ? 'rating-badge--low' : ''}`} aria-label={`${rating.toFixed(1)} out of 5`}><Icon name="star" size={12} /><span>{rating.toFixed(1)}</span></span>;
}

export type ChipProps = ButtonHTMLAttributes<HTMLButtonElement> & { selected?: boolean };
export function Chip({ selected = false, children, className = '', ...props }: ChipProps) {
  return <button type="button" {...props} className={`chip ${selected ? 'chip--selected' : ''} ${className}`} aria-pressed={selected}>{children}{selected && <Icon name="close" size={12} />}</button>;
}

export type QuantityStepperProps = { quantity: number; onChange(quantity: number): void; disabled?: boolean; busy?: boolean; label?: string };
export function QuantityStepper({ quantity, onChange, disabled = false, busy = false, label = 'Quantity' }: QuantityStepperProps) {
  return <div className="quantity-stepper" role="group" aria-label={label} aria-busy={busy || undefined}>
    <button type="button" aria-label={`Decrease ${label}`} disabled={disabled || busy || quantity <= 0} onClick={() => onChange(quantity - 1)}><Icon name="minus" size={16} /></button>
    <output aria-live="polite">{quantity}</output>
    <button type="button" aria-label={`Increase ${label}`} disabled={disabled || busy || quantity >= 20} onClick={() => onChange(quantity + 1)}><Icon name="plus" size={16} /></button>
  </div>;
}

export type SkeletonProps = { label?: string; variant?: 'restaurant-card' | 'restaurant-header' | 'dish-card' | 'text' };
export function Skeleton({ label = 'Loading', variant = 'text' }: SkeletonProps) {
  return <div className={`skeleton skeleton--${variant}`} role="status"><span className="sr-only">{label}</span>{variant !== 'text' && <><span className="skeleton-photo" /><span className="skeleton-lines"><i /><i /><i /></span></>}</div>;
}

export function EmptyState({ food = 'Masala Dosa', title, action }: { food?: string; title: string; action?: ReactNode }) {
  return <div className="empty-state"><FoodPhoto food={food} ratio="1 / 1" sizes="144px" /><p>{title}</p>{action}</div>;
}

export function Toast({ message, onDismiss }: { message: string; onDismiss?(): void }) {
  return <div className="toast" role="status"><span>{message}</span>{onDismiss && <button type="button" className="text-button" aria-label="Dismiss notification" onClick={onDismiss}><Icon name="close" /></button>}</div>;
}
export function toast(message: string) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('twiggy:toast', { detail: message }));
}
export function ToastHost() {
  const [message, setMessage] = useState('');
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;
    const show = (event: Event) => {
      const value: unknown = (event as CustomEvent).detail;
      if (typeof value !== 'string') return;
      clearTimeout(timeout); setMessage(value);
      timeout = setTimeout(() => setMessage(''), 4000);
    };
    window.addEventListener('twiggy:toast', show);
    return () => { clearTimeout(timeout); window.removeEventListener('twiggy:toast', show); };
  }, []);
  return message ? <Toast message={message} onDismiss={() => setMessage('')} /> : null;
}

export function Notice({ children }: { children: ReactNode }) { return <div className="notice" role="status">{children}</div>; }
export function ErrorNotice({ message }: { message: string }) {
  return message ? <p className="error-notice" role="alert">{message}</p> : null;
}
