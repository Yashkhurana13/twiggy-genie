'use client';
import { Suspense, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useStore, useGenieSession } from './store';
import Chat from './chat';
import styles from './shell.module.css';
import { CITIES } from '@/core/types';
import { Icon } from './icons';
import { ToastHost } from './ui';

function DeliveryLocation() {
  const { user } = useStore();
  const params = useSearchParams();
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const city = CITIES.find(city => city === params.get('city')) ?? CITIES[0];
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus();
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);
  if (user) return <Link className={styles.location} href="/account" aria-label={`Deliver to ${user.addressText}, ${user.city}`}><Icon name="pin" /><span><small>Deliver to</small><strong>{user.addressText || user.city}</strong></span><Icon name="chevron-down" size={16} /></Link>;
  return <div className={styles.locationPicker} ref={container} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); setOpen(false); trigger.current?.focus(); }
  }}>
    <button ref={trigger} type="button" className={styles.location} aria-label={`Change city, ${city}`} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(value => !value)} onKeyDown={event => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); }
    }}><Icon name="pin" /><span><small>Your city</small><strong>{city}</strong></span><Icon name="chevron-down" size={16} /></button>
    {open && <div ref={menu} id={id} className={styles.cityMenu} role="menu" aria-label="Choose your city" onKeyDown={event => {
      const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'ArrowDown' ? (index + 1) % items.length : event.key === 'ArrowUp' ? (index - 1 + items.length) % items.length : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : -1;
      if (next >= 0) { event.preventDefault(); items[next]?.focus(); }
    }}>{CITIES.map(option => <button key={option} type="button" role="menuitemradio" aria-checked={city === option} tabIndex={city === option ? 0 : -1} onClick={() => {
      const next = new URLSearchParams(params.toString());
      next.set('city', option);
      setOpen(false); trigger.current?.focus(); router.push(`/?${next}`);
    }}>{option}{city === option && <Icon name="check" size={16} />}</button>)}</div>}
  </div>;
}

function CartBadge({ count }: { count: number }) {
  return count > 0 ? <span key={count} className={styles.cartBadge} aria-label={`${count} items`}>{count}</span> : null;
}

function HeaderSearch() {
  const params = useSearchParams();
  const router = useRouter();
  const q = params.get('q') ?? '';
  return <form className={styles.search} role="search" onSubmit={event => {
    event.preventDefault();
    const next = new URLSearchParams(params.toString());
    for (const key of ['genie', 'mock', 'signin', 'from']) next.delete(key);
    const search = String(new FormData(event.currentTarget).get('q') ?? '').trim();
    if (search) next.set('q', search); else next.delete('q');
    const query = [...next].map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
    router.push(query ? `/?${query}` : '/');
  }}><label className="sr-only" htmlFor="site-search">Search food or restaurants</label><input key={q} id="site-search" name="q" type="search" defaultValue={q} placeholder="Search for a dish or restaurant" maxLength={100} /><button className="text-button" type="submit" aria-label="Search"><Icon name="search" /></button></form>;
}

function QueryActions() {
  const params = useSearchParams();
  const { openGenie } = useStore();
  const { setMock } = useGenieSession();
  useEffect(() => {
    if (process.env.NODE_ENV === 'development' && params.get('mock') === '1') setMock(true);
    if (params.get('genie') === '1') openGenie();
  }, [params, openGenie, setMock]);
  return null;
}
export default function Shell({ children }: { children: ReactNode }) {
  const { user, ready, cart, genieOpen, openGenie, signInPath } = useStore();
  const { epoch, mock } = useGenieSession();
  const frame = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLElement>(null);
  const pathname = usePathname();
  const restaurantPage = pathname.startsWith('/restaurants/');
  useEffect(() => {
    const element = header.current;
    if (!element) return;
    const measure = () => {
      const phone = window.matchMedia?.('(max-width: 760px)').matches;
      const height = phone ? restaurantPage ? 0 : element.querySelector('form')?.getBoundingClientRect().height : element.getBoundingClientRect().height;
      if (height !== undefined) frame.current?.style.setProperty('--browse-sticky-top', `${Math.ceil(height)}px`);
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    const search = element.querySelector('form');
    if (search) observer?.observe(search);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [genieOpen, restaurantPage]);
  const current = (path: string) => pathname === path || (path !== '/' && pathname.startsWith(`${path}/`)) ? 'page' as const : undefined;
  const count = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  const account = user ? '/account' : signInPath();
  return <div ref={frame} className={`${styles.frame} ${genieOpen ? styles.withGenie : ''} ${restaurantPage ? styles.restaurantPage : ''}`}>
    <Suspense><QueryActions /></Suspense>
    <div className={styles.page}>
      <a className="skip-link" href="#main">Skip to content</a>
      <header ref={header} className={styles.header}>
        <div className={styles.headerIdentity}><Link href="/" className={styles.wordmark} aria-label="Twiggy home">twiggy</Link>
        <Suspense><DeliveryLocation /></Suspense></div>
        <Suspense><HeaderSearch /></Suspense>
        <button className={`button genie-button ${styles.askGenie}`} aria-label="Ask Genie" onClick={() => openGenie()}><Icon name="spark" /><span className={styles.askLabel}>Ask Genie</span></button>
        <nav className={styles.desktopNav} aria-label="Main navigation"><Link href="/orders" aria-current={current('/orders')}><Icon name="receipt" />Orders</Link><Link href="/cart" aria-current={current('/cart')}><Icon name="bag" />Cart<CartBadge count={count} /></Link><Link className={styles.accountLink} href={account} aria-current={current(user ? '/account' : '/signin')}><Icon name="user" />{ready && user ? 'Account' : 'Sign in'}</Link></nav>
      </header>
      <div className={styles.content}>{children}</div>
      <footer className={styles.footer}><span className={styles.wordmark}>twiggy</span><nav aria-label="Footer navigation"><Link href="/">Home</Link><Link href="/orders">Orders</Link><Link href="/credits">Photo credits</Link></nav><p>Photos show the kind of food, not the exact plate.</p><p>Preview release. Payments and deliveries are simulated.</p></footer>
      <nav className={styles.bottomBar} aria-label="Mobile navigation">
        <Link className={styles.mobileItem} href="/" aria-current={current('/')}><Icon name="home" /><span>Home</span></Link>
        <Link className={styles.mobileItem} href="/orders" aria-current={current('/orders')}><Icon name="receipt" /><span>Orders</span></Link>
        <button className={`${styles.mobileItem} ${styles.mobileGenie}`} onClick={() => openGenie()} aria-expanded={genieOpen}><Icon name="spark" /><span>Genie</span></button>
        <Link className={styles.mobileItem} href="/cart" aria-label={count > 0 ? `Cart (${count})` : 'Cart'} aria-current={current('/cart')}><Icon name="bag" /><span>Cart</span><span className={styles.mobileBadge} aria-hidden="true"><CartBadge count={count} /></span></Link>
        <Link className={styles.mobileItem} href={account} aria-current={current(user ? '/account' : '/signin')}><Icon name="user" /><span>Account</span></Link>
      </nav>
    </div>
    <ToastHost />
    <Chat key={`${epoch}-${mock}`} mock={mock} />
  </div>;
}
export { ErrorNotice } from './ui';
