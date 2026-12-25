import restaurantPhotos from './restaurant-photos.json';

const variant = /\s*[([]([^()[\]]+)[)\]]\s*$/;

export function foodName(dishName: string): string {
  return dishName.replace(variant, '').trim();
}

export function variantName(dishName: string): string | null {
  return dishName.match(variant)?.[1].trim() || null;
}

export function foodSlug(dishName: string): string {
  return foodName(dishName).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function foodPhoto(dishName: string): { src: string; srcSet: string } {
  const slug = foodSlug(dishName);
  return { src: `/food/${slug}-800.webp`, srcSet: `/food/${slug}-320.webp 320w, /food/${slug}-800.webp 800w` };
}

export function restaurantPhoto(restaurantId: string): ReturnType<typeof foodPhoto> | null {
  const slug = Object.hasOwn(restaurantPhotos, restaurantId) ? (restaurantPhotos as Record<string, string>)[restaurantId] : null;
  return slug ? foodPhoto(slug) : null;
}
