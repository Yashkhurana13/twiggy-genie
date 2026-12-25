import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { foodName, variantName, foodSlug, foodPhoto, restaurantPhoto, groupFoods, recommendedFoods } from '@/lib/food';
import { dish } from '../components/fixtures';
import restaurants from '../../data/restaurants.json';
import dishes from '../../data/dishes.json';
import photos from '@/lib/restaurant-photos.json';
import credits from '@/lib/food-credits.json';

it('groups all sizes once, preserving distinct foods and each variant', () => {
  const dishes = [{ ...dish, id: 'small', name: 'Masala Dosa (Regular)' }, { ...dish, id: 'large', name: 'Masala Dosa (Large)' }, { ...dish, id: 'idli', name: 'Idli Sambar' }];
  expect(groupFoods(dishes).map(group => [group.name, group.dishes.map(dish => dish.id)])).toEqual([
    ['Masala Dosa', ['small', 'large']], ['Idli Sambar', ['idli']],
  ]);
});

it('keeps a descriptive food name when grouping its regular and special sizes', () => {
  const dishes = ['Veg Thali (Coastal)', 'Veg Thali (Coastal) (Regular)', 'Veg Thali (Coastal) (Special)'].map((name, i) => ({ ...dish, id: String(i), name }));
  expect(foodName(dishes[0].name)).toBe('Veg Thali (Coastal)');
  expect(variantName(dishes[0].name)).toBeNull();
  expect(groupFoods(dishes)).toEqual([{ name: 'Veg Thali (Coastal)', dishes }]);
  expect(recommendedFoods(dishes)).toHaveLength(1);
  expect(foodPhoto(dishes[0].name)).toEqual(foodPhoto(dishes[1].name));
  expect(foodPhoto(dishes[0].name).src).toBe('/food/veg-thali-800.webp');
});

it('recommends the best rated variant of at most six different foods', () => {
  const dishes = Array.from({ length: 8 }, (_, i) => ({ ...dish, id: String(i), name: `Food ${i}`, rating: 4 - i / 10 }));
  dishes.push({ ...dish, id: 'best', name: 'Food 0 (Large)', rating: 4.9 });
  expect(recommendedFoods(dishes).map(dish => dish.id)).toEqual(['best', '1', '2', '3', '4', '5']);
  expect(recommendedFoods([])).toEqual([]);
});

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

it('never uses a peanut food photo when a restaurant sells another food', () => {
  const peanutFoods = new Set(dishes.filter(dish => dish.allergens.includes('peanut')).map(dish => foodSlug(dish.name)));
  for (const restaurant of restaurants) {
    const slug = photos[restaurant.id as keyof typeof photos];
    const menu = dishes.filter(dish => dish.restaurant_id === restaurant.id);
    if (menu.some(dish => !peanutFoods.has(foodSlug(dish.name)))) {
      expect(peanutFoods.has(slug), `${restaurant.id}: ${slug}`).toBe(false);
    }
  }
});

it('is deterministic and never leaves an avoidable city photo collision', () => {
  const original = readFileSync('src/lib/restaurant-photos.json', 'utf8');
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/restaurant-photos.mts']);
  expect(readFileSync('src/lib/restaurant-photos.json', 'utf8')).toBe(original);
  const peanutFoods = new Set(dishes.filter(dish => dish.allergens.includes('peanut')).map(dish => foodSlug(dish.name)));
  for (const restaurant of restaurants) {
    const counts = new Map<string, number>();
    for (const other of restaurants.filter(other => other.city === restaurant.city)) {
      const slug = photos[other.id as keyof typeof photos];
      counts.set(slug, (counts.get(slug) ?? 0) + 1);
    }
    const menu = dishes.filter(dish => dish.restaurant_id === restaurant.id);
    // Peanut foods cannot be used to avoid a collision when an alternative exists.
    const withoutPeanuts = menu.filter(dish => !peanutFoods.has(foodSlug(dish.name)));
    const eligible = withoutPeanuts.length ? withoutPeanuts : menu;
    const veg = eligible.filter(dish => dish.veg_type === 'veg');
    const candidates = new Set((veg.length ? veg : eligible).map(dish => foodSlug(dish.name)));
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

it.each([
  'Veg Thali (Coastal)',
  'Veg Thali (Coastal) (Regular)',
  'Veg [Coastal] Thali (Special)',
])('drops every bracketed part only from the photo slug: %s', name => {
  expect(foodSlug(name)).toBe('veg-thali');
  expect(foodPhoto(name)).toEqual({ src: '/food/veg-thali-800.webp', srcSet: '/food/veg-thali-320.webp 320w, /food/veg-thali-800.webp 800w' });
});

it('has both local photos and attribution for every distinct data dish and restaurant photo', () => {
  const names = new Set<string>();
  for (const file of readdirSync('data').filter(file => file.endsWith('.json'))) {
    const rows = JSON.parse(readFileSync(`data/${file}`, 'utf8')) as { name?: string; restaurant_id?: string }[];
    for (const row of rows) if (row.restaurant_id && row.name) names.add(row.name);
  }
  expect(names.size).toBeGreaterThan(0);
  const credited = new Set(credits.map(credit => credit.slug));
  for (const name of names) {
    const photo = foodPhoto(name);
    expect(existsSync(`public${photo.src}`), name).toBe(true);
    for (const src of photo.srcSet.split(', ').map(candidate => candidate.split(' ')[0])) {
      expect(existsSync(`public${src}`), name).toBe(true);
    }
    expect(credited.has(foodSlug(name)), name).toBe(true);
  }
  for (const slug of new Set(Object.values(photos))) {
    for (const size of [320, 800]) expect(existsSync(`public/food/${slug}-${size}.webp`), slug).toBe(true);
    expect(credited.has(slug), slug).toBe(true);
  }
});
