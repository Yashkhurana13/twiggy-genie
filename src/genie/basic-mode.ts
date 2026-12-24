import { readAnswer } from './confirm';
import { emptySearchReply } from './search-reply';
import { basicParse } from './basic-parse';
import type { SavedDish } from './conversation';
import type { TurnTools } from './local-tools';
import { smallTalk } from './small-talk';

const words = {
  english: { best: 'Best rated', cheap: 'Cheapest', fast: 'Fastest', other: 'Another safe match', none: 'No safe match with these filters. Try a different dish, budget or delivery time.', choose: 'Choose one of these options.', changed: 'Cart updated.', missing: 'Choose a dish first, then tell me the quantity.', tracked: 'Here is your order status.', cancelled: 'Your order is cancelled.' },
  hinglish: { best: 'Sabse achhi rating', cheap: 'Sabse sasta', fast: 'Sabse jaldi', other: 'Ek aur safe option', none: 'In filters mein safe match nahi mila. Dish, budget ya delivery time badal kar dekhein.', choose: 'Inmein se ek chunein.', changed: 'Cart update ho gaya.', missing: 'Pehle dish chunein, phir quantity batayein.', tracked: 'Yeh aapke order ka status hai.', cancelled: 'Aapka order cancel ho gaya.' },
  hindi: { best: 'सबसे अच्छी रेटिंग', cheap: 'सबसे सस्ता', fast: 'सबसे जल्दी', other: 'एक और सुरक्षित विकल्प', none: 'इन शर्तों पर सुरक्षित विकल्प नहीं मिला। डिश, बजट या समय बदलकर देखें।', choose: 'इनमें से एक चुनें।', changed: 'कार्ट बदल दिया।', missing: 'पहले डिश चुनें, फिर मात्रा बताएँ।', tracked: 'यह आपके ऑर्डर की स्थिति है।', cancelled: 'आपका ऑर्डर रद्द हो गया।' },
};

async function search(tools: TurnTools, filters: Record<string, unknown>): Promise<SavedDish[]> {
  await tools.call('search_restaurants', { limit: 20, ...filters }, 'basic');
  return tools.lastSearch;
}
async function choose(tools: TurnTools, row: SavedDish, quantity: number): Promise<void> {
  await tools.call('add_to_cart', { dish_id: row.dish.id, quantity });
  if (tools.ended) return;
  await tools.preview(); tools.confirm();
}
export async function showSearchOptions(tools: TurnTools, rows: SavedDish[]): Promise<void> {
  const text = words[tools.state.language];
  if (!rows.length) {
    tools.say(emptySearchReply(tools.state.searchFeedback, tools.settings.profile.city, tools.state.language) ?? text.none);
    rows = tools.lastAlternatives;
    if (!rows.length) return;
  }
  const rated = [...rows].sort((a, b) => b.dish.rating - a.dish.rating || a.dish.id.localeCompare(b.dish.id));
  const cheap = [...rows].sort((a, b) => a.dish.price - b.dish.price);
  const fast = [...rows].sort((a, b) => a.eta_minutes - b.eta_minutes);
  const candidates = [
    { dish_id: rated[0].dish.id, reason: text.best },
    { dish_id: cheap[0].dish.id, reason: text.cheap },
    { dish_id: fast[0].dish.id, reason: text.fast },
    ...rated.map(row => ({ dish_id: row.dish.id, reason: text.other })),
  ];
  const options: typeof candidates = [];
  for (const candidate of candidates) {
    if (!options.some(row => row.dish_id === candidate.dish_id)) options.push(candidate);
    if (options.length === 3) break;
  }
  await tools.showOptions({ message: text.choose, options });
}

export async function basicMode(tools: TurnTools, text: string): Promise<void> {
  if (smallTalk(tools, text)) return;
  let parsedText = text.replace(/\bvegan\b/gi, 'veg');
  if (/^(?:best(?: rated)?(?: one)?|top rated)[.!]?$/i.test(text)) parsedText = 'first one';
  if (/^(?:cancel(?: it)?|रद्द करो)[.!]?$/iu.test(text)) parsedText = 'cancel order';
  if (/^(?:track(?: it)?|where(?:'s| is) my food|मेरा ऑर्डर कहाँ है)[.!?]?$/iu.test(text)) parsedText = 'track order';
  if (/^cart[.!?]?$/i.test(text)) parsedText = 'view cart';
  const edit = /^(.*?)\b(?:but|lekin)\b(.*)$/iu.exec(parsedText);
  if (edit && readAnswer(edit[1]) === 'yes' && basicParse(edit[2].trim()).intent === 'change_cart') parsedText = edit[2].trim();
  if (readAnswer(parsedText) === 'yes') {
    if (tools.state.options.length && !tools.cart.items.length) { await tools.showOptions({ message: words[tools.state.language].choose, options: tools.state.options.map(row => ({ dish_id: row.dish.id, reason: row.reason })) }); return; }
    parsedText = tools.cart.items.length ? 'view cart' : '';
  }
  const request = basicParse(parsedText);
  const swap = /^swap (?:the )?(.+?) for (.+?)[.!]?$/i.exec(text);
  if (swap && !request.replace_query) {
    request.intent = 'change_cart'; request.replace_query = swap[1]; request.query = swap[2];
  }
  const copy = words[tools.state.language];
  if (request.intent === 'track' || request.intent === 'cancel') {
    const id = tools.state.latestOrder?.id;
    if (request.intent === 'cancel' && !id) { tools.say(copy.missing); return; }
    await tools.call(request.intent === 'track' ? 'track_order' : 'cancel_order', id ? { order_id: id } : {});
    if (tools.ended) return;
    tools.say(request.intent === 'track' ? copy.tracked : copy.cancelled); return;
  }
  if (request.intent === 'view_cart') {
    await tools.call('view_cart', {}); tools.say(tools.factualLine());
    if (tools.cart.items.length) await tools.preview();
    return;
  }
  if (request.intent === 'choose' || (request.choice === 'any' && tools.state.options.length)) {
    const options = tools.state.options;
    const row = request.choice === 'cheapest' ? [...options].sort((a, b) => a.dish.price - b.dish.price)[0]
      : request.choice === 'fastest' ? [...options].sort((a, b) => a.eta_minutes - b.eta_minutes)[0]
        : options[typeof request.choice === 'number' ? request.choice - 1 : 0];
    if (!row) { tools.say(copy.missing); return; }
    await choose(tools, row, request.quantity ?? 1); return;
  }
  if (request.intent === 'change_cart') {
    const query = (request.replace_query ?? request.query)?.toLowerCase();
    const item = query ? tools.cart.items.find(item => item.dish.name.toLowerCase().includes(query)) : tools.cart.items.at(-1);
    if (!item) {
      if (!tools.state.clarifyStreak) tools.askUser({ question: tools.lines.question, choices: [] });
      else await showSearchOptions(tools, await search(tools, {}));
      return;
    }
    if (request.replace_query) {
      const rows = await search(tools, { ...(request.query ? { query: request.query } : {}), ...(request.max_spice !== undefined ? { max_spice: request.max_spice } : {}) });
      const replacement = rows.find(row => row.dish.id !== item.dish.id && row.restaurant.id === tools.cart.restaurant?.id)
        ?? rows.find(row => row.dish.id !== item.dish.id);
      if (!replacement) { await showSearchOptions(tools, []); return; }
      if (replacement.restaurant.id !== tools.cart.restaurant?.id) { await choose(tools, replacement, item.quantity); return; }
      await tools.call('update_cart_item', { dish_id: item.dish.id, quantity: 0 });
      await choose(tools, replacement, item.quantity); return;
    }
    const quantity = request.quantity ?? item.quantity + (request.quantity_delta ?? 0);
    await tools.call('update_cart_item', { dish_id: item.dish.id, quantity });
    tools.say(copy.changed); if (tools.cart.items.length) await tools.preview(); return;
  }
  if (['chat', 'clarify'].includes(request.intent) && !tools.state.clarifyStreak) {
    tools.askUser({ question: tools.lines.question, choices: [] }); return;
  }
  const { query, cuisine, min_spice, max_spice, max_price, max_eta_minutes } = request;
  const filters = Object.fromEntries(Object.entries({ query, cuisine, min_spice, max_spice, max_price, max_eta_minutes }).filter(([, value]) => value !== undefined));
  const rows = await search(tools, filters);
  if (rows.length && (request.choice === 'any' || rows.length === 1)) { await choose(tools, rows[0], request.quantity ?? 1); return; }
  await showSearchOptions(tools, rows);
}
