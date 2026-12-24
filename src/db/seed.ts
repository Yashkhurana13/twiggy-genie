import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { ALLERGENS, CITIES } from '../core/types';
import { DishOut } from '../core/schemas';
import { db, pool } from './client';
import { dishes, restaurants } from './schema';

const restaurantData = z.object({
  id: z.string(), name: z.string(), city: z.enum(CITIES), cuisine: z.string(), description: z.string(),
  lat: z.number(), lng: z.number(), rating: z.number(), open_hours: z.string(),
  is_open: z.boolean(), price_band: z.number().int(),
});

export async function seed(): Promise<void> {
  try {
    const restaurantRows = z.array(restaurantData).parse(JSON.parse(await readFile(new URL('../../data/restaurants.json', import.meta.url), 'utf8')));
    const dishRows = z.array(DishOut.extend({ allergens: z.array(z.enum(ALLERGENS)) })).parse(JSON.parse(await readFile(new URL('../../data/dishes.json', import.meta.url), 'utf8')));
    await db.transaction(async (tx) => {
      await tx.insert(restaurants).values(restaurantRows.map(({ description, ...row }) => ({ ...row, raw_description: description }))).onConflictDoNothing();
      for (let start = 0; start < dishRows.length; start += 250) {
        await tx.insert(dishes).values(dishRows.slice(start, start + 250).map((row) => ({
          ...row, extra_allergens: row.name.startsWith('Fish Fry') ? ['fish' as const] : [],
        }))).onConflictDoNothing();
      }
    });
  } catch {
    // Drizzle errors include bound parameters, including private descriptions.
    throw new Error('Catalogue seed failed. Check the database connection and source data.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await seed(); console.log('Catalogue seeded.'); }
  catch { console.error('Catalogue seed failed. Check the database connection and source data.'); process.exitCode = 1; }
  finally { await pool.end(); }
}
