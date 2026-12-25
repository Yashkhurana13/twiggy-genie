import { showSearchOptions } from './basic-mode';
import type { TurnTools } from './local-tools';

const vague = new Set([
  'something nice', 'something good', 'im hungry', 'i am hungry', 'food please', 'order something',
  'kuch accha', 'kuch achha', 'kuch acha', 'kuch accha sa', 'kuch achha sa', 'kuch acha sa',
  'kuch bhi accha sa', 'kuch bhi achha sa', 'kuch bhi acha sa', 'bhook lagi hai', 'khana mangwana hai',
  'कुछ अच्छा', 'कुछ अच्छा सा', 'भूख लगी है', 'खाना मंगवाना है',
]);
const more = new Set(['one more', 'add one more', 'ek aur', 'एक और']);
const edits = new Set(['remove', 'remove it', 'remove that', 'change', 'change it', 'change that', 'isko hata do', 'hata do', 'badal do', 'इसे हटा दो', 'इसको हटा दो', 'हटा दो', 'बदल दो']);
const count = '(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|ek|do|teen|char|chaar|paanch|panch|एक|दो|तीन|चार|पाँच)';
const quantity = new RegExp(`^(?:${count}|(?:make it|make that|set it to) ${count}|${count} (?:kar do|कर दो|कर दें))$`, 'u');
const copy = {
  english: { vague: 'What sounds good: spicy, light or quick?', quantity: 'That many of which dish? Tell me a dish or a mood.', more: 'What would you like more of? Tell me a dish or a mood.', edit: 'What would you like to change? Tell me a dish or a mood.', choices: ['Something spicy', 'Something light', 'Quick bite'] },
  hinglish: { vague: 'Kya mann hai: teekha, halka ya jaldi milne wala?', quantity: 'Kis dish ke liye? Dish ya khane ka mann batayein.', more: 'Kya aur chahiye? Dish ya khane ka mann batayein.', edit: 'Kya badalna hai? Dish ya khane ka mann batayein.', choices: ['Kuch teekha', 'Kuch halka', 'Jaldi milne wala'] },
  hindi: { vague: 'क्या खाने का मन है: तीखा, हल्का या जल्दी मिलने वाला?', quantity: 'किस डिश की इतनी प्लेटें चाहिए? डिश या खाने का मन बताइए।', more: 'क्या और चाहिए? डिश या खाने का मन बताइए।', edit: 'क्या बदलना है? डिश या खाने का मन बताइए।', choices: ['कुछ तीखा', 'कुछ हल्का', 'जल्दी मिलने वाला'] },
};

/** Only complete, signal-free messages qualify. Never guess a referent for an edit. */
export async function clarify(tools: TurnTools, text: string, hadQuestion: boolean): Promise<boolean> {
  const phrase = text.normalize('NFKC').toLowerCase().replace(/[०-९]/gu, digit => String(digit.charCodeAt(0) - 0x0966))
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
  const kind = vague.has(phrase) ? 'vague' : more.has(phrase) ? 'more' : edits.has(phrase) ? 'edit' : quantity.test(phrase) ? 'quantity' : null;
  if (!kind || (kind !== 'vague' && (tools.cart.items.length || tools.state.options.length || hadQuestion))) return false;
  if (tools.state.clarifyStreak) {
    await tools.call('search_restaurants', { limit: 20 }, 'basic');
    await showSearchOptions(tools, tools.lastSearch);
  } else {
    const lines = copy[tools.state.language];
    tools.askUser({ question: lines[kind], choices: kind === 'vague' ? lines.choices : [] });
  }
  return true;
}
