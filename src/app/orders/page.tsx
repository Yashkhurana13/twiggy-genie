import { orderCatalogue } from '@/components/order-card.catalogue';
import Orders from '@/components/orders';
export const metadata = { title: 'Your orders · Twiggy' };
export default function OrdersPage() { return <Orders catalogue={orderCatalogue} />; }
