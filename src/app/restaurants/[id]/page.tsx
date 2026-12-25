import { Suspense } from 'react';
import RestaurantMenu from '@/components/restaurant-menu';
import { Skeleton } from '@/components/ui';

export const metadata = { title: 'Restaurant menu · Twiggy' };

export default async function RestaurantPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Suspense fallback={<main id="main" className="page-content"><Skeleton label="Loading restaurant" variant="restaurant-header" />{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} label="Loading menu" variant="dish-card" />)}</main>}><RestaurantMenu key={id} id={id} /></Suspense>;
}
