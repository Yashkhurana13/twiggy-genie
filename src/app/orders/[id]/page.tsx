import { orderCatalogue } from '@/components/order-card.catalogue';
import OrderDetail from '@/components/order-detail';
export const metadata = { title: 'Your order · Twiggy' };
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <OrderDetail key={id} id={id} catalogue={orderCatalogue} />; }
