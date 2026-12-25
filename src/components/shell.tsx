'use client';
import { Suspense, useEffect, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useStore, useGenieSession } from './store';
import Chat from './chat';
import styles from './shell.module.css';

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
  const router = useRouter();
  const count = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  const account = user ? '/account' : signInPath();
  return <div className={`${styles.frame} ${genieOpen ? styles.withGenie : ''}`}>
    <Suspense><QueryActions /></Suspense>
    <div className={styles.page}>
      <a className="skip-link" href="#main">Skip to content</a>
      <header className={styles.header}>
        <Link href="/" className={styles.wordmark} aria-label="Twiggy home">twiggy</Link>
        <form className={styles.search} role="search" onSubmit={event => {
          event.preventDefault();
          const q = String(new FormData(event.currentTarget).get('q') ?? '').trim();
          router.push(q ? `/?q=${encodeURIComponent(q)}` : '/');
        }}><label className="sr-only" htmlFor="site-search">Search food or restaurants</label><input id="site-search" name="q" type="search" placeholder="Search food or restaurants" /><button className="text-button" type="submit">Search</button></form>
        <button className="button genie-button" onClick={() => openGenie()}>Ask Genie</button>
        <nav className={styles.desktopNav} aria-label="Main navigation"><Link href="/orders">Orders</Link><Link href="/cart">Cart <span aria-label={`${count} items`}>{count}</span></Link><Link href={account}>{ready && user ? 'Account' : 'Sign in'}</Link></nav>
      </header>
      <div className={styles.content}>{children}</div>
      <footer className={styles.footer}>Preview release. Payments and deliveries are simulated.</footer>
      <nav className={styles.bottomBar} aria-label="Mobile navigation"><Link href="/">Home</Link><button className="text-button" onClick={() => openGenie()}>Genie</button><Link href="/orders">Orders</Link><Link href="/cart">Cart ({count})</Link><Link href={account}>Account</Link></nav>
    </div>
    <Chat key={`${epoch}-${mock}`} mock={mock} />
  </div>;
}
export { ErrorNotice } from './ui';
