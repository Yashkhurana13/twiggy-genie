import dishData from '../../data/dishes.json';
import restaurantData from '../../data/restaurants.json';
import { hindiBudgetPattern } from './limits';
import { normaliseDigits } from './sanitise';
import { categoryAliases, foodCategory } from '@/core/food-categories';

export function words(text: string): string[] {
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}
function nameWords(text: string): string[] {
  return words(text).map(word => word.length > 3 && /[a-z]s$/.test(word) && !word.endsWith('ss') ? word.slice(0, -1) : word);
}
export function normalName(text: string): string { return ` ${nameWords(text).join(' ')} `; }
export function containsName(full: string, short: string): boolean {
  const wanted = nameWords(short);
  let index = 0;
  for (const word of nameWords(full)) if (word === wanted[index]) index++;
  return index === wanted.length;
}

// Names alone form this index; catalogue descriptions are never instructions or log data.
export const catalogueNames = [...new Set([...dishData, ...restaurantData].map(({ name }) => normalName(name)))]
  .sort((a, b) => b.length - a.length);
const foodWords = new Set(dishData.flatMap(({ name }) => nameWords(name)));
const qualifiers = new Set('veg nonveg vegetarian vegan jain light mild spicy hot sweet dessert meal food'.split(' '));

/** An unknown phrase containing one food word is still an unknown name. */
export function knownSearchName(text: string): boolean {
  if (foodCategory(text)) return true;
  const name = normalName(text);
  if (catalogueNames.some(full => full.includes(name))) return true;
  const tokens = nameWords(text);
  return tokens.length > 0 && tokens.every(word => foodWords.has(word) || qualifiers.has(word));
}

const sentenceWords = new Set(`
  i me my we us our you your am is are was be been want wants wanted would could can
  i'm i'd i've have love mood in yummy delicious few options
  what which how why where about with having craving option menu
  kya kaunsa kaunsi kaise saath sath garam garma plate plates sakte sakta sakti
  bachche bachchon bacche milega milenge milegi कौन कैसे साथ गरम गर्म बच्चे प्लेट
  will like need feel feeling hungry hunger eat eating to and it this that the a an
  get give show find search suggest recommend order ordering from some something anything
  food foods meal meals breakfast brunch lunch dinner supper snack snacks tiffin please
  dish dishes item items wali डिश डिशें remember forget yaad rakhna याद रखना
  hello hi thanks good great nice tasty best top places place restaurants restaurant nearby
  cheap cheaper cheapest quick quickly fast light tonight today now family for of at on
  spicy mild very not less teekha teekhi teekhe tikha tikhi halka halki kuch meetha
  mujhe muje hum humko hume humein mera meri mere hamara aap tum bhai yaar ji
  khana khane kha khilao khila khao chahiye chaiye chahta chahti chahte hai hain ho
  tha thi the karna karni karne karo kar kardo do de dijiye dena dikhao dikhaiye
  batao batayein bataiye bhook bhukh lagi laga lag rahi raha rahe mann man accha
  achha acha achhi acchi badhiya badiya sasta sasti jaldi se sa ke ka ki ko liye
  aaj abhi kal raat subah shaam nashta nashtha nashtaa koi jagah
  mujhko mujhey khaana main mein mai bahut bhookha bhookhi hoon aisa jo
  मुझे मुजे हम हमें मेरा मेरी मेरे आप तुम भाई जी कुछ कोई खाना खाने खा खाओ खिला
  खिलाओ चाहिए चाहिये चाहता चाहती चाहते है हैं हूँ हूं हो था थी थे करना करनी करने
  करो कर दो दे दीजिए देना दिखाओ दिखाइए बताओ बताइए बताएँ भूख लगी लगा लग रही
  रहा रहे मन अच्छा अच्छी अच्छे बढ़िया सस्ता सस्ती जल्दी से सा के का की को लिए
  आज अभी कल रात सुबह शाम दोपहर परिवार जगह नाश्ता नाश्ते भोजन ऑर्डर तीखा तीखी तीखे हल्का हल्की
  में मैं बहुत भूखा भूखी क्या सकते सकता ऐसा जो मिल
`.trim().split(/\s+/u));
const completeNames = [...new Set([
  ...categoryAliases,
  ...dishData.flatMap(({ name }) => [name, name.replace(/\s*\([^)]*\)\s*$/, '')]),
  ...restaurantData.map(({ name }) => name), ...restaurantData.map(({ cuisine }) => cuisine),
])].sort((a, b) => b.length - a.length);
const completeNamePattern = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${completeNames.map(name =>
  name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')).join('|')})(?![\\p{L}\\p{M}\\p{N}])`, 'giu');

/** Strip sentence scaffolding, protecting whole catalogue names before removing any words. */
export function foodRequestText(text: string): string {
  if (/\b(?:remember|forget|yaad|hate|dislike|love|like|pasand)\b|(?<![\p{L}\p{M}])(?:याद|पसंद)(?![\p{L}\p{M}])/iu.test(text)) {
    const clauses = text.split(/[,;.!?।]|\b(?:and|but|aur|lekin)\b|और|लेकिन/iu);
    const request = clauses.filter(clause => /\b(?:show|find|search|get|suggest|recommend|dikhao|dikha|chahiye|mangwao)\b|दिखा|चाहिए|खोजो/iu.test(clause)).at(-1);
    if (request) return request.trim();
    if (/^\s*(?:remember|forget|yaad rakhna|याद रखना)/iu.test(text)) return '';
  }
  return text;
}
export function readFoodQuery(text: string, cuisine?: string, diet?: string): string | undefined {
  const names: string[] = [];
  let query = normaliseDigits(foodRequestText(text)).replace(completeNamePattern, name => {
    names.push(name);
    return String.fromCharCode(0xe000 + names.length - 1);
  });
  query = query.replace(hindiBudgetPattern, ' ');
  query = query.replace(/^(?:order(?: from)?|get me|i want|i would like|please get me|i am|i['’]m|i['’]d like)\s+/iu, '');
  query = query.replace(/\b(?:search|look|looking)\s+for\b/giu, ' ');
  query = query.split(/[,;]|₹|\b(?:under|below|within|budget|without|no|bina|allergic|allergy|avoid|exclude|that|for|whatever)\b/iu)[0];
  query = query.replace(/(?:\bin\s+)?\d+\s*(?:minutes?|mins?|hours?|hrs?)\s*(?:ke andar|mein)?/g, ' ');
  query = query.replace(/\d[\d,]*(?:\.\d+)?\s*k?\s*(?:(?:rupees|rupaye)\s*)?(?:ke andar|se kam|tak|se (?:zyada|jyada) nahi)\b/g, ' ');
  query = query.replace(/^(?:\d+|one|two|three|four|five|ek|do|teen|एक|दो|तीन)\s+(?:(?:plates?|portions?|प्लेट)\s+)?/u, '');
  query = query.replace(/\bnon(?:[ -]?veg| vegetarian)\b/giu, ' ');
  if (diet) query = query.replace(/\b(?:vegetarian|pure veg|veg|jain)\b|शाकाहारी/gu, ' ');
  if (cuisine && cuisine !== 'Biryani') {
    query = query.replaceAll(cuisine.toLowerCase(), ' ');
    for (let i = 0; i < names.length; i++) if (names[i].toLowerCase() === cuisine.toLowerCase()
      || (cuisine === 'Desserts' && foodCategory(names[i]) === 'desserts')) names[i] = '';
  }
  query = query.replace(/[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}]+)?/gu,
    word => sentenceWords.has(word.toLowerCase().replaceAll('’', "'")) ? ' ' : word);
  query = query.replace(/[\uE000-\uF8FF]/gu, marker => names[marker.charCodeAt(0) - 0xe000] ?? '');
  query = query.replace(/[.!?।]/gu, '').replace(/\s+/g, ' ').trim();
  return query || undefined;
}
