import restaurants from '../../data/restaurants.json';

// Only public catalogue URLs; generating crawler metadata never opens the database.
export const publicPages = ['/', '/credits', ...restaurants.map(({ id }) => `/restaurants/${id}`)];
