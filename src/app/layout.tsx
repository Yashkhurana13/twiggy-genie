import type { ReactNode } from 'react';
import { Bricolage_Grotesque, Figtree } from 'next/font/google';
import { StoreProvider } from '@/components/store';
import Shell from '@/components/shell';
import '@/components/twiggy.css';

const heading = Bricolage_Grotesque({ subsets: ['latin'], variable: '--font-heading', display: 'swap' });
const body = Figtree({ subsets: ['latin'], variable: '--font-body', display: 'swap' });

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" className={`${heading.variable} ${body.variable}`}><body><StoreProvider><Shell>{children}</Shell></StoreProvider></body></html>;
}
