import restaurantPhotos from './restaurant-photos.json';

const variant = /\s*[([](Regular|Large|Combo|Special)[)\]]\s*$/i;
// Preserve the existing restaurant-photo manifest's slug keys.
const photoSuffix = /\s*[([]([^()[\]]+)[)\]]\s*$/;

export function foodName(dishName: string): string {
  return dishName.replace(variant, '').trim();
}

export function variantName(dishName: string): string | null {
  return dishName.match(variant)?.[1].trim() || null;
}

export function groupFoods<T extends { name: string }>(dishes: T[]): { name: string; dishes: T[] }[] {
  const groups = new Map<string, { name: string; dishes: T[] }>();
  for (const dish of dishes) {
    const name = foodName(dish.name);
    const key = name.toLocaleLowerCase();
    const group = groups.get(key);
    if (group) group.dishes.push(dish);
    else groups.set(key, { name, dishes: [dish] });
  }
  return [...groups.values()];
}

export function recommendedFoods<T extends { name: string; rating: number }>(dishes: T[]): T[] {
  return groupFoods([...dishes].sort((a, b) => b.rating - a.rating)).slice(0, 6).map(group => group.dishes[0]);
}

function slugText(name: string): string {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function foodSlug(dishName: string): string {
  return slugText(dishName.replace(photoSuffix, '').trim());
}

export function foodPhoto(dishName: string): { src: string; srcSet: string } {
  const slug = slugText(foodName(dishName));
  return { src: `/food/${slug}-800.webp`, srcSet: `/food/${slug}-320.webp 320w, /food/${slug}-800.webp 800w` };
}

export function restaurantPhoto(restaurantId: string): ReturnType<typeof foodPhoto> | null {
  const slug = Object.hasOwn(restaurantPhotos, restaurantId) ? (restaurantPhotos as Record<string, string>)[restaurantId] : null;
  return slug ? foodPhoto(slug) : null;
}
