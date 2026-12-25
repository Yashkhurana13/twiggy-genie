import { readFile, writeFile } from 'node:fs/promises';
import { foodSlug } from '../src/lib/food.ts';

type Restaurant = { id: string; city: string };
type Dish = { restaurant_id: string; name: string; veg_type: string; allergens: string[] };
const root = new URL('../', import.meta.url);
const restaurants: Restaurant[] = JSON.parse(await readFile(new URL('data/restaurants.json', root), 'utf8'));
const dishes: Dish[] = JSON.parse(await readFile(new URL('data/dishes.json', root), 'utf8'));
// One shared photo represents all variants of a food across the catalogue.
const peanutFoods = new Set(dishes.filter(dish => dish.allergens.includes('peanut')).map(dish => foodSlug(dish.name)));
const choices = new Map(restaurants.map(restaurant => {
  const menu = dishes.filter(dish => dish.restaurant_id === restaurant.id);
  const withoutPeanuts = menu.filter(dish => !peanutFoods.has(foodSlug(dish.name)));
  const eligible = withoutPeanuts.length ? withoutPeanuts : menu;
  const veg = eligible.filter(dish => dish.veg_type === 'veg');
  const slugs = [...new Set((veg.length ? veg : eligible).map(dish => foodSlug(dish.name)))].sort();
  if (!slugs.length) throw new Error(`No food for ${restaurant.id}`);
  return [restaurant.id, slugs] as const;
}));
const result: Record<string, string> = {};
for (const city of [...new Set(restaurants.map(restaurant => restaurant.city))].sort()) {
  const owners = new Map<string, Set<string>>();
  for (const restaurant of restaurants.filter(restaurant => restaurant.city === city).sort((a, b) => a.id.localeCompare(b.id))) {
    // Follow alternate assignments too: a flexible neighbour can move to free a
    // rare photo. Lowest final load minimises repeated photos within the city.
    const queue = [restaurant.id];
    const visited = new Set(queue);
    const parent = new Map<string, string>();
    for (let index = 0; index < queue.length; index++) {
      const id = queue[index];
      for (const slug of choices.get(id)!) {
        if (parent.has(slug)) continue;
        parent.set(slug, id);
        for (const owner of owners.get(slug) ?? []) {
          if (!visited.has(owner)) { visited.add(owner); queue.push(owner); }
        }
      }
    }
    let next: string | undefined = [...parent.keys()].sort((a, b) =>
      (owners.get(a)?.size ?? 0) - (owners.get(b)?.size ?? 0) || a.localeCompare(b))[0];
    while (next !== undefined) {
      const id = parent.get(next)!;
      const previous = result[id];
      if (previous) owners.get(previous)!.delete(id);
      result[id] = next;
      if (!owners.has(next)) owners.set(next, new Set());
      owners.get(next)!.add(id);
      next = previous;
    }
  }
}
const sorted = Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
await writeFile(new URL('src/lib/restaurant-photos.json', root), `${JSON.stringify(sorted, null, 2)}\n`);
console.log(`Mapped ${Object.keys(sorted).length} restaurants to food photos.`);
