'use client';

import Link from 'next/link';

export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return <main id="main" className="page-content empty-state">
    <h1>We couldn’t load this page</h1>
    <p>Please try again in a moment.</p>
    <button type="button" className="button primary" onClick={retry}>Try again</button>
    <Link className="button secondary" href="/">Home</Link>
  </main>;
}
