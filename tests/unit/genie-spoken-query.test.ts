import { expect, it } from 'vitest';
import { basicParse } from '@/genie/basic-parse';
import { requestedFood } from '@/genie/search-evidence';
import { requestedSearchName } from '@/genie/search-reply';
import dishes from '../../data/dishes.json';
import restaurants from '../../data/restaurants.json';

const unnamed = [
  'Mujhe kuch teekha khana hai, 300 rupaye ke andar.', 'Mujhe kuch teekha khana hai',
  'Mujhe bhook lagi hai kuch accha dikhao', 'Mujhe aaj kuch halka khane ka mann hai',
  'Mujhe dinner ke liye kuch batao', 'Mujhe family ke liye order karna hai',
  'I want something spicy to eat',
  'I want to eat something light tonight', 'I want to order dinner',
  'show me something good for lunch', 'find me something cheap', 'get me some food',
  'show me the best places', 'mujhe jaldi se kuch chahiye',
  'मुझे कुछ तीखा खाना है', 'मुझे भूख लगी है',
  'what do you recommend', 'Bhai kuch garam garam khila do',
  'koi option batao', 'bachche ke liye kuch batao',
  'mujhe non veg khana hai', 'mujhe non-veg khana hai',
  'mujhe nonveg khana hai', 'mujhe non vegetarian khana hai',
];

// Additional everyday voice requests, separate from the supplied examples.
const extra: [string, string | null][] = [
  ['Could you show me something tasty for dinner?', null],
  ['mujhe chai ke saath kuch khana hai', 'chai'],
  ['I want sushi please', 'sushi'],
  ['Please find me a quick snack', 'snack'],
  ['mujhe breakfast karna hai', 'breakfast'],
  ['I am hungry and want something good', null],
  ["I'd like something light for supper", null],
  ['Can you suggest some food for breakfast?', null],
  ['We would like to eat something cheap today', null],
  ['Please get me lunch', null],
  ['I need a meal for my family', null],
  ['Show us the best restaurants nearby', null],
  ['I feel like eating something spicy', null],
  ['Could you get me some sushi for dinner?', 'sushi'],
  ['Please show me pizza for lunch', 'pizza'],
  ["I'd like tacos tonight please", 'tacos'],
  ['Can you find me ramen today?', 'ramen'],
  ['I would like to eat falafel', 'falafel'],
  ['Can I have something to eat please', null],
  ["I'm in the mood for something spicy", null],
  ["I'd love something yummy for dinner", null],
  ['Please show me a few good options', null],
  ['Can I have shawarma please', 'shawarma'],
  ['Aaj mujhe kuch accha khila do', null],
  ['Bhai kuch sasta khana dikhao', null],
  ['Mujhe raat ke khane ke liye kuch chahiye', null],
  ['Abhi kuch halka sa khana chahiye', null],
  ['Humko lunch ke liye kuch batao', null],
  ['Mera nashta order kar do', 'nashta'],
  ['Mujhe shaam ka nashtha chahiye', null],
  ['Kuch badhiya khane ka man kar raha hai', null],
  ['Mujhe jaldi kuch khilao please', null],
  ['Koi acchi jagah batao', null],
  ['Mujhe aaj paneer khana hai', 'paneer'],
  ['Bhai mujhe pizza khila do', 'pizza'],
  ['Mujhe pasta khane ka mann hai', 'pasta'],
  ['Aaj sushi khilao please', 'sushi'],
  ['Mujhe momos chahiye', 'momos'],
  ['Mujhe khane mein kuch accha chahiye', null],
  ['Mujhko aaj kuch khaana hai', null],
  ['Mujhe kuch aisa khana chahiye jo accha ho', null],
  ['Main bahut bhookha hoon kuch khilao', null],
  ['Mujhko sushi khaana hai', 'sushi'],
  ['आज मुझे कुछ अच्छा खाना है', null],
  ['भाई कुछ सस्ता खाना दिखाओ', null],
  ['मुझे रात के खाने के लिए कुछ चाहिए', null],
  ['अभी कुछ हल्का सा खाना चाहिए', null],
  ['मुझे नाश्ता करना है', 'नाश्ता'],
  ['दोपहर के खाने के लिए कुछ बताओ', null],
  ['मुझे जल्दी कुछ खिला दो', null],
  ['मेरा कुछ खाने का मन कर रहा है', null],
  ['परिवार के लिए खाना ऑर्डर करना है', null],
  ['कोई अच्छी जगह बताइए', null],
  ['मुझे आज पनीर खाना है', 'पनीर'],
  ['मुझे पिज़्ज़ा खिला दो', 'पिज़्ज़ा'],
  ['आज पास्ता खाने का मन है', 'पास्ता'],
  ['मुझे सुशी चाहिए', 'सुशी'],
  ['मुझे मोमोज़ खाना है', 'मोमोज़'],
  ['मुझे खाने में कुछ अच्छा चाहिए', null],
  ['मैं बहुत भूखा हूँ कुछ खिला दो', null],
  ['क्या आप कुछ खाने को दे सकते हैं', null],
  ['मुझे कुछ ऐसा खाना चाहिए जो अच्छा हो', null],
  ['क्या मुझे रेमन मिल सकता है', 'रेमन'],
];

it.each(unnamed)('does not search for sentence or meal words: %s', text => {
  expect(requestedFood(text)).toBeNull();
  expect(basicParse(text).query).toBeUndefined();
  expect(requestedSearchName(text)).toBeNull();
});

it.each(extra)('extracts only a named food from everyday speech: %s', (text, name) => {
  expect(requestedFood(text)?.name.toLowerCase() ?? null).toBe(name);
  expect(basicParse(text).query?.toLowerCase() ?? null).toBe(name);
  expect(requestedSearchName(text)?.toLowerCase() ?? null).toBe(name);
});

it.each(['do you have momos', 'momos milenge kya'])('keeps the momos query in %s', text => {
  expect(basicParse(text).query).toBe('momos');
});

it.each([
  ['mujhe paneer khana hai', 'paneer'], ['mujhe pizza khana hai', 'pizza'],
  ['I want a pizza', 'pizza'], ['mujhe pasta khilao', 'pasta'],
  ['I want sushi please', 'sushi'], ['मुझे पिज़्ज़ा चाहिए', 'पिज़्ज़ा'],
  ['mujhe biryani chahiye 300 ke andar', 'biryani'],
  ['Mujhe kuch meetha khana tha', 'desserts'],
  ['I want to eat masala dosa tonight', 'masala dosa'],
  ['search for sushi', 'sushi'],
  ['Can you suggest falafel for lunch?', 'falafel'],
  ['I need tacos please', 'tacos'],
  ['get me two rasmalais from Dosa Junction 7', 'rasmalais'],
])('keeps the requested food in %s', (text, name) => {
  expect(requestedFood(text)?.name.toLowerCase()).toBe(name);
});

it('keeps the current plural dish and restaurant request', () => {
  expect(requestedFood('get me two rasmalais from Dosa Junction 7')).toEqual({
    name: 'rasmalais', query: 'rasmalais from Dosa Junction 7', dish: 'rasmalais',
    restaurant: 'Dosa Junction 7', cuisine: undefined,
  });
});

it.each(['teekha', 'teekhi', 'teekhe', 'tikha', 'तीखा'])('keeps the spicy preference for %s', spice => {
  expect(basicParse(`Mujhe kuch ${spice} khana hai, 300 rupaye ke andar, in 25 minutes`)).toEqual({
    intent: 'search', min_spice: 3, max_price: 300, max_eta_minutes: 25,
  });
});

it.each(['light', 'halka', 'हल्का'])('drops %s without inventing a spice limit', word => {
  const parsed = basicParse(`Mujhe kuch ${word} khana hai`);
  expect(parsed.query).toBeUndefined();
  expect(parsed.min_spice).toBeUndefined();
  expect(parsed.max_spice).toBeUndefined();
});

it('keeps cuisine, price and time when sentence words disappear', () => {
  expect(basicParse('I want something spicy for dinner, Chinese under 300 in 25 minutes')).toEqual({
    intent: 'search', cuisine: 'Chinese', min_spice: 3, max_price: 300, max_eta_minutes: 25,
  });
});

it.each([...new Set([...dishes, ...restaurants].map(row => row.name))])('preserves every word of the complete catalogue name %s', name => {
  expect(basicParse(`I want ${name} for dinner`).query).toBe(name.toLowerCase());
});

it.each([...new Set(restaurants.map(row => row.cuisine))])('preserves the complete cuisine %s', cuisine => {
  expect(requestedFood(`I want ${cuisine} for dinner`)?.name).toBe(cuisine);
  expect(basicParse(`I want ${cuisine} for dinner`).cuisine).toBe(cuisine);
});
