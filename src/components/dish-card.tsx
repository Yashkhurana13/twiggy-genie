import type { DishOut, RestaurantOut } from '@/core/schemas';
import type { Allergen } from '@/core/types';
import { DishAction } from './dish-action';
import { FoodPhoto } from './food-photo';
import { Icon } from './icons';
import { Price, RatingBadge, VegMark } from './ui';

const allergenNames: Record<Allergen, string> = { peanut: 'peanuts', tree_nut: 'tree nuts', dairy: 'dairy', gluten: 'gluten', soy: 'soy', egg: 'egg', shellfish: 'shellfish', fish: 'fish' };
export type DishCardProps = {
  dish: DishOut & { eta_minutes?: number };
  restaurant: RestaurantOut;
  layout: 'row' | 'tile';
  signInNext: string;
  headingId?: string;
};
export function DishCard({ dish, restaurant, layout, signInNext, headingId }: DishCardProps) {
  return <article className={`dish-card dish-card--${layout}`}>
    <div className="dish-card-info"><div className="dish-card-name"><VegMark type={dish.veg_type} /><h3 id={headingId} tabIndex={headingId ? -1 : undefined}>{dish.name}</h3></div><Price value={dish.price} />
      <div className="dish-card-meta"><RatingBadge rating={dish.rating} /><span><Icon name="clock" size={16} />{dish.eta_minutes ?? dish.prep_minutes} min</span>{dish.spice_level >= 3 && <span><Icon name="flame" size={16} />{dish.spice_level === 3 ? 'Spicy' : dish.spice_level === 4 ? 'Very spicy' : 'Extra hot'}</span>}</div>
      {dish.allergens.length > 0 && <p className="dish-card-allergens">Contains {dish.allergens.map(allergen => allergenNames[allergen]).join(', ')}</p>}
    </div>
    <div className="dish-card-photo"><FoodPhoto food={dish.name} ratio="1 / 1" sizes={layout === 'row' ? '(max-width: 760px) 120px, 144px' : '(max-width: 760px) 50vw, 280px'} /><div className="dish-card-action"><DishAction dish={dish} isOpen={restaurant.is_open} deliverable={restaurant.deliverable} signInNext={signInNext} /></div></div>
  </article>;
}
