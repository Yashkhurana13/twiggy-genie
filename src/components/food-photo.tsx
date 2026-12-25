'use client';
import { useState, type CSSProperties } from 'react';
import { foodName, foodPhoto, restaurantPhoto } from '@/lib/food';

export type FoodPhotoProps = {
  food?: string;
  restaurantId?: string;
  ratio: CSSProperties['aspectRatio'];
  sizes: string;
  priority?: boolean;
  className?: string;
};

export function FoodPhoto({ food, restaurantId, ratio, sizes, priority = false, className = '' }: FoodPhotoProps) {
  const photo = food ? foodPhoto(food) : restaurantId ? restaurantPhoto(restaurantId) : null;
  const [failed, setFailed] = useState<string | null>(null);
  const missing = !photo || failed === photo.src;
  const letter = foodName(food || photo?.src.split('/').pop()?.replace(/-800.webp$/, '') || 'Twiggy').charAt(0).toUpperCase() || 'T';
  return <span className={`food-photo ${missing ? 'food-photo--fallback' : ''} ${className}`} style={{ aspectRatio: ratio }} aria-hidden="true">
    {missing ? <span className="food-photo-letter">{letter}</span> :
      // Plain responsive images are intentional: photos arrive separately and need an error fallback.
      // eslint-disable-next-line @next/next/no-img-element
      <img key={photo.src} ref={image => { if (image?.complete && image.naturalWidth === 0) setFailed(photo.src); }} {...photo} sizes={sizes} alt="" loading={priority ? 'eager' : 'lazy'} fetchPriority={priority ? 'high' : 'auto'} decoding="async" onError={() => setFailed(photo.src)} />}
  </span>;
}
