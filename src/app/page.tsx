import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import BrowseHome from '@/components/browse-home';
import { Skeleton } from '@/components/ui';
export const metadata = { title: 'Order food online · Twiggy' };
export default async function Home({ searchParams }: { searchParams: Promise<{ signin?: string }> }) {
  const params = await searchParams;
  if (params.signin === '1') redirect('/signin');
  return <Suspense fallback={<main id="main" className="page-content"><Skeleton label="Loading restaurants" /></main>}><BrowseHome /></Suspense>;
}
