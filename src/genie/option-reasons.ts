import type { SavedDish } from './conversation';
import type { ReplyLanguage } from './prompt';
import { words } from './food-names';

export function repeatsCard(reason: string, row: SavedDish): boolean {
  const known = new Set(words(`${row.dish.name} ${row.restaurant.name} ${row.restaurant.city} ${row.dish.price}
    from at in the and for with of by a an to is this it served offered available costs priced price cost only just per plate rupees rs
    ka ki ke aur se mein hai wala wali yeh milta milti keemat है का की के और से में यह मिलता मिलती कीमत रुपये`));
  return words(reason).every(word => known.has(word));
}

export function factualReasons(row: SavedDish, language: ReplyLanguage): string[] {
  const heat = row.dish.spice_level;
  const spice = {
    english: ['No chilli heat', 'Very mild', 'Mildly spiced', 'Spicy', 'Very spicy', 'Extra spicy'],
    hinglish: ['Teekha nahi', 'Bahut halka teekha', 'Halka teekha', 'Teekha', 'Kaafi teekha', 'Bahut teekha'],
    hindi: ['बिना तीखेपन के', 'बहुत कम तीखा', 'हल्का तीखा', 'तीखा', 'काफ़ी तीखा', 'बहुत तीखा'],
  }[language][heat];
  return [spice,
    { english: `About ${row.eta_minutes} minutes`, hinglish: `Kareeb ${row.eta_minutes} minute mein`, hindi: `करीब ${row.eta_minutes} मिनट में` }[language],
    { english: `Rated ${row.dish.rating} out of 5`, hinglish: `${row.dish.rating} ki rating, 5 mein se`, hindi: `5 में से ${row.dish.rating} रेटिंग` }[language],
    { english: `₹${row.dish.price} per plate`, hinglish: `₹${row.dish.price} ki plate`, hindi: `₹${row.dish.price} की प्लेट` }[language],
  ];
}
