'use client';

import '@/components/twiggy.css';
import { heading, body } from '@/lib/fonts';

export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return <html lang="en" className={`${heading.variable} ${body.variable}`}><body>
    <title>Something went wrong · Twiggy</title>
    <main id="main" className="page-content empty-state">
      <h1>Twiggy couldn’t load</h1>
      <p>Please try again in a moment.</p>
      <button type="button" className="button primary" onClick={retry}>Try again</button>
      {/* A full document navigation also recovers from a broken root layout. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a className="button secondary" href="/">Home</a>
    </main>
  </body></html>;
}
