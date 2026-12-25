import type { ReactNode } from 'react';
import type { Metadata, Viewport } from 'next';
import { heading, body } from '@/lib/fonts';
import { StoreProvider } from '@/components/store';
import Shell from '@/components/shell';
import '@/components/twiggy.css';

const description = 'Order food online from restaurants in your city, with Genie to help you choose.';

// Nonces are assigned per request, including otherwise static pages and the 404.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  description,
  openGraph: { title: 'Order food online · Twiggy', description },
};

export const viewport: Viewport = { themeColor: '#4A2052' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" className={`${heading.variable} ${body.variable}`}><body><StoreProvider><Shell>{children}</Shell></StoreProvider></body></html>;
}
