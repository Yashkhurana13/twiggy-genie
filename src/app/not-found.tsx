import Link from 'next/link';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Page not found · Twiggy' };

export default function NotFound() {
  return <main id="main" className="page-content empty-state">
    <h1>Page not found</h1>
    <p>This page may have moved, or the link may be incorrect.</p>
    <Link className="button primary" href="/">Home</Link>
  </main>;
}
