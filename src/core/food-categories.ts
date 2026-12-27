// Names from the catalogue, shared by search and Genie's card verification.
const categories = {
  desserts: { aliases: ['dessert', 'desserts', 'sweet', 'sweets', 'meetha', 'mithai', 'मीठा', 'मिठाई', 'डेज़र्ट'], names: /rasmalai|gulab jamun|fruit custard|chocolate brownie|peanut chikki/i },
  snacks: { aliases: ['snack', 'snacks'], names: /vada|pav|samosa|dabeli|pani puri|bhel puri|sprouts chaat/i },
  chaat: { aliases: ['chaat', 'चाट'], names: /pani puri|bhel puri|sprouts chaat/i },
  rolls: { aliases: ['roll', 'rolls', 'रोल'], names: /kathi roll/i },
  biryani: { aliases: ['biryani', 'biriyani', 'बिरयानी'], names: /biryani/i },
  thali: { aliases: ['thali', 'thalis', 'थाली'], names: /thali/i },
  noodles: { aliases: ['noodle', 'noodles', 'नूडल्स'], names: /noodles/i },
  rice: { aliases: ['rice', 'चावल'], names: /rice/i },
  salad: { aliases: ['salad', 'salads', 'सलाद'], names: /salad/i },
  starters: { aliases: ['starter', 'starters', 'स्टार्टर'], names: /manchurian|chilli paneer|medu vada|fish fry/i },
  breakfast: { aliases: ['breakfast', 'nashta', 'नाश्ता', 'नाश्ते'], names: /dosa|idli|upma|medu vada|aloo paratha/i },
  drinks: { aliases: ['drink', 'drinks', 'beverage', 'beverages', 'पेय'], names: /lassi|juice|chai|coffee|tea|shake|lemonade/i },
};
export type FoodCategory = keyof typeof categories;
export const categoryAliases = Object.values(categories).flatMap(category => category.aliases);
export function foodCategory(text: string): FoodCategory | undefined {
  const query = text.normalize('NFKC').toLowerCase().trim();
  return (Object.keys(categories) as FoodCategory[]).find(key => categories[key].aliases.includes(query));
}
export function matchesCategory(name: string, category: FoodCategory): boolean { return categories[category].names.test(name); }
