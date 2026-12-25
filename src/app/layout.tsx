import type { ReactNode } from 'react';
import type { Metadata, Viewport } from 'next';
import { Bricolage_Grotesque, Figtree } from 'next/font/google';
import { StoreProvider } from '@/components/store';
import Shell from '@/components/shell';
import '@/components/twiggy.css';

const description = 'Order food online from restaurants in your city, with Genie to help you choose.';

export const metadata: Metadata = {
  description,
  openGraph: { title: 'Order food online · Twiggy', description },
};

export const viewport: Viewport = { themeColor: '#4A2052' };

const heading = Bricolage_Grotesque({ subsets: ['latin'], variable: '--font-heading', display: 'swap' });
const body = Figtree({ subsets: ['latin'], variable: '--font-body', display: 'swap' });

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" className={`${heading.variable} ${body.variable}`}><body><StoreProvider><Shell>{children}</Shell></StoreProvider></body></html>;
}
