import Link from 'next/link';
import type { BrowseOut } from '@/core/schemas';
import { rupees } from '@/lib/chat-client';
import { FoodPhoto } from './food-photo';
import { Icon } from './icons';
import { RatingBadge } from './ui';

export type RestaurantCardProps = {
  item: BrowseOut['restaurants'][number];
  href: string;
  layout: 'grid' | 'rail';
  priority?: boolean;
};
export function RestaurantCard({ item, href, layout, priority = false }: RestaurantCardProps) {
  const { restaurant, from_price, eta_minutes } = item;
  return <Link href={href} className={`restaurant-card restaurant-card--${layout} ${restaurant.is_open ? '' : 'restaurant-card--closed'}`}>
    <div className="restaurant-card-photo"><FoodPhoto restaurantId={restaurant.id} ratio="16 / 10" sizes={layout === 'rail' ? '280px' : '(max-width: 600px) 100vw, (max-width: 900px) 50vw, (max-width: 1100px) 33vw, 280px'} priority={priority} /><span className="restaurant-card-price">from {rupees(from_price)}</span></div>
    <div className="restaurant-card-info"><div className="restaurant-card-title"><h3>{restaurant.name}</h3><RatingBadge rating={restaurant.rating} /></div>
      <p className="restaurant-card-time"><Icon name="clock" size={16} />{restaurant.is_open ? `${eta_minutes} min` : `Opens ${restaurant.open_hours.split(/[-–]/)[0]}`}</p><p>{restaurant.cuisine}</p>
    </div>
  </Link>;
}
