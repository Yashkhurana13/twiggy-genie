import type { ReactNode, Ref } from 'react';
import Link from 'next/link';
import './twiggy.css';

export default function Shell({ children, active, mock = false, containerRef }: { children: ReactNode; active: 'welcome' | 'chat' | 'orders' | 'settings'; mock?: boolean; containerRef?: Ref<HTMLDivElement> }) {
  return <div className={`twiggy${active === 'chat' ? ' chat-app' : ''}`} ref={containerRef}>
    <a className="skip-link" href="#main">Skip to content</a>
    <header className="site-header">
      <Link href="/" className="wordmark" aria-label="Twiggy home">twiggy<span className="wordmark-dot">✳</span></Link>
      <span className="header-caption">GOOD FOOD.<br />SORTED.</span>
      <nav aria-label="Main navigation">
        <Link href={mock ? '/chat?mock=1' : '/chat'} aria-current={active === 'chat' ? 'page' : undefined}>Genie</Link>
        <Link href="/orders" aria-current={active === 'orders' ? 'page' : undefined}>Orders</Link>
        <Link href="/settings" aria-current={active === 'settings' ? 'page' : undefined}>Settings</Link>
      </nav>
      <span className="demo-stamp">DEMO KITCHEN</span>
    </header>
    <div className="demo-notice">{active === 'chat' ? 'Demo only. ' : 'A little food-ordering demo. '}<strong>No real food is delivered.</strong></div>
    {children}
    {active !== 'chat' && <footer className="site-footer"><span>Made for cravings. Built with care.</span><span>Twiggy Genie · Demo only</span></footer>}
  </div>;
}

export function ErrorNotice({ message }: { message: string }) {
  return message ? <p className="error-notice" role="alert">{message}</p> : null;
}
