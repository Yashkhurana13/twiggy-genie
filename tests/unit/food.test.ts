import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { foodName, variantName, foodSlug, foodPhoto, restaurantPhoto } from '@/lib/food';
import restaurants from '../../data/restaurants.json';
import dishes from '../../data/dishes.json';
import photos from '@/lib/restaurant-photos.json';

it('normalises menu variants into one photo without losing the variant label', () => {
  expect(foodName('  Masala Dosa (Large) ')).toBe('Masala Dosa');
  expect(variantName('Masala Dosa (Large)')).toBe('Large');
  expect(variantName('Masala Dosa')).toBeNull();
  expect(foodSlug('Masala Dosa (Large)')).toBe('masala-dosa');
  expect(foodSlug('Chef’s Special & Rice')).toBe('chefs-special-rice');
  expect(foodPhoto('Masala Dosa (Large)')).toEqual({ src: '/food/masala-dosa-800.webp', srcSet: '/food/masala-dosa-320.webp 320w, /food/masala-dosa-800.webp 800w' });
  expect(restaurantPhoto('unknown')).toBeNull();
  expect(restaurantPhoto('__proto__')).toBeNull();
  expect(restaurantPhoto('constructor')).toBeNull();
});

it('maps every restaurant to real food, preferring vegetarian dishes', () => {
  expect(Object.keys(photos)).toHaveLength(restaurants.length);
  for (const restaurant of restaurants) {
    const menu = dishes.filter(dish => dish.restaurant_id === restaurant.id);
    const vegetarian = menu.filter(dish => dish.veg_type === 'veg');
    const candidates = vegetarian.length ? vegetarian : menu;
    const slug = photos[restaurant.id as keyof typeof photos];
    expect(candidates.map(dish => foodSlug(dish.name))).toContain(slug);
    expect(restaurantPhoto(restaurant.id)).toEqual(foodPhoto(slug));
  }
});

it('is deterministic and never leaves an avoidable city photo collision', () => {
  const original = readFileSync('src/lib/restaurant-photos.json', 'utf8');
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/restaurant-photos.mts']);
  expect(readFileSync('src/lib/restaurant-photos.json', 'utf8')).toBe(original);
  for (const restaurant of restaurants) {
    const counts = new Map<string, number>();
    for (const other of restaurants.filter(other => other.city === restaurant.city)) {
      const slug = photos[other.id as keyof typeof photos];
      counts.set(slug, (counts.get(slug) ?? 0) + 1);
    }
    const menu = dishes.filter(dish => dish.restaurant_id === restaurant.id);
    const veg = menu.filter(dish => dish.veg_type === 'veg');
    const candidates = new Set((veg.length ? veg : menu).map(dish => foodSlug(dish.name)));
    const selected = photos[restaurant.id as keyof typeof photos];
    for (const candidate of candidates) {
      if (candidate !== selected) expect(counts.get(selected)! - (counts.get(candidate) ?? 0)).toBeLessThanOrEqual(1);
    }
  }
});

it('keeps raw hex colours inside the token file only', () => {
  for (const path of ['twiggy.css', 'shell.module.css', 'dish-action.module.css']) {
    const source = readFileSync(`src/components/${path}`, 'utf8');
    const css = path === 'twiggy.css' ? source.replace(/:root\s*\{[^}]*\}/g, '') : source;
    expect(css).not.toMatch(/#[\da-f]{3,8}\b/i);
  }
});
