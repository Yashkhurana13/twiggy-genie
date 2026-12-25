'use client';
import { Suspense, useEffect, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useStore, useGenieSession } from './store';
import Chat from './chat';
import styles from './shell.module.css';
import navStyles from './shell-navigation.module.css';

function NavIcon({ name }: { name: 'home' | 'genie' | 'orders' | 'cart' | 'account' }) {
  const paths = {
    home: 'm3 10 9-7 9 7M5 9v12h5v-7h4v7h5V9',
    genie: 'm12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z',
    orders: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3Zm3 5h6m-6 4h6',
    cart: 'M3 4h2l2 12h11l3-9H6M9 20h.1M17 20h.1',
    account: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a8 6 0 0 1 16 0v2',
  };
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

function HeaderSearch() {
  const params = useSearchParams();
  const router = useRouter();
  const q = params.get('q') ?? '';
  return <form className={styles.search} role="search" onSubmit={event => {
    event.preventDefault();
    const next = new URLSearchParams();
    for (const key of ['city', 'cuisine', 'veg_only', 'min_rating', 'max_eta_minutes']) {
      const value = params.get(key);
      if (value) next.set(key, value);
    }
    const search = String(new FormData(event.currentTarget).get('q') ?? '').trim();
    if (search) next.set('q', search);
    const query = [...next].map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
    router.push(query ? `/?${query}` : '/');
  }}><label className="sr-only" htmlFor="site-search">Search food or restaurants</label><input key={q} id="site-search" name="q" type="search" defaultValue={q} placeholder="Search for a dish or restaurant" maxLength={100} /><button className="text-button" type="submit">Search</button></form>;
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
  const pathname = usePathname();
  const current = (path: string) => pathname === path || (path !== '/' && pathname.startsWith(`${path}/`)) ? 'page' as const : undefined;
  const count = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  const account = user ? '/account' : signInPath();
  return <div className={`${styles.frame} ${navStyles.navigation} ${genieOpen ? styles.withGenie : ''}`}>
    <Suspense><QueryActions /></Suspense>
    <div className={styles.page}>
      <a className="skip-link" href="#main">Skip to content</a>
      <header className={styles.header}>
        <Link href="/" className={styles.wordmark} aria-label="Twiggy home">twiggy</Link>
        <Suspense><HeaderSearch /></Suspense>
        <button className={`button genie-button ${styles.askGenie}`} onClick={() => openGenie()}><NavIcon name="genie" />Ask Genie</button>
        <nav className={styles.desktopNav} aria-label="Main navigation"><Link href="/" aria-current={current('/')}>Home</Link><Link href="/orders" aria-current={current('/orders')}>Orders</Link><Link href="/cart" aria-current={current('/cart')}>Cart{count > 0 && <span aria-label={`${count} items`}>{count}</span>}</Link><Link href={account} aria-current={current(user ? '/account' : '/signin')}>{ready && user ? 'Account' : 'Sign in'}</Link></nav>
      </header>
      <div className={styles.content}>{children}</div>
      <footer className={styles.footer}>Preview release. Payments and deliveries are simulated.</footer>
      <nav className={styles.bottomBar} aria-label="Mobile navigation"><Link className={navStyles.mobileItem} href="/" aria-current={current('/')}><NavIcon name="home" /><span>Home</span></Link><button className={`text-button ${navStyles.mobileItem}`} onClick={() => openGenie()} aria-pressed={genieOpen}><NavIcon name="genie" /><span>Genie</span></button><Link className={navStyles.mobileItem} href="/orders" aria-current={current('/orders')}><NavIcon name="orders" /><span>Orders</span></Link><Link className={navStyles.mobileItem} href="/cart" aria-current={current('/cart')}><NavIcon name="cart" /><span>Cart{count > 0 ? ` (${count})` : ''}</span></Link><Link className={navStyles.mobileItem} href={account} aria-current={current(user ? '/account' : '/signin')}><NavIcon name="account" /><span>Account</span></Link></nav>
    </div>
    <Chat key={`${epoch}-${mock}`} mock={mock} />
  </div>;
}
export { ErrorNotice } from './ui';
