import { randomUUID } from 'node:crypto';
import { dynamicTool, jsonSchema, type ToolSet } from 'ai';
import { z } from 'zod';
import { MenuOut, SearchOut } from '@/core/catalogue';
import { AppError } from '@/core/errors';
import { checkDish } from '@/core/guardrails';
import { CartOut, OrderOut, PreviewOut } from '@/core/schemas';
import type { Profile } from '@/core/types';
import { addMessage, mergeToolRules, type Conversation, type SavedDish } from './conversation';
import type { GenieEvent } from './events';
import { modelSchema, type McpConnection } from './mcp-client';
import { checkSentence, type KnownFacts } from './reply-check';

const showSchema = z.strictObject({ message: z.string().min(1).max(500), options: z.array(z.strictObject({ dish_id: z.string(), reason: z.string().min(1).max(240) })).min(1).max(3) });
const askSchema = z.strictObject({ question: z.string().min(1).max(500), choices: z.array(z.string().min(1).max(80)).max(4) });
const copy = {
  english: { picks: 'Here are safe options. Choose one.', question: 'What would you like to eat?', fallback: 'Tell me a dish, cuisine or budget to find food.', confirm: 'Ready to confirm?', empty: 'Your cart is empty. Choose a dish first.', reason: 'Matches your saved food rules.' },
  hinglish: { picks: 'Yeh options aapke rules se match karte hain. Ek chunein.', question: 'Kya khana chahiye?', fallback: 'Dish, cuisine ya budget batayein.', confirm: 'Confirm karein?', empty: 'Cart khali hai. Pehle dish chunein.', reason: 'Aapke food rules se match karta hai.' },
  hindi: { picks: 'ये विकल्प आपके नियमों के अनुसार हैं। एक चुनें।', question: 'क्या खाना चाहेंगे?', fallback: 'डिश, पकवान या बजट बताइए।', confirm: 'पुष्टि करें?', empty: 'कार्ट खाली है। पहले डिश चुनें।', reason: 'आपके खाने के नियमों के अनुसार।' },
};
const writes = new Set(['add_to_cart', 'update_cart_item']);
const ruleTools = new Set(['search_restaurants', ...writes, 'preview_order']);

type Settings = {
  profile: Profile; state: Conversation; cart: CartOut; mcp: McpConnection;
  emit: (event: GenieEvent) => void; guard: () => Promise<void>; text: string;
};

/** One serial tool lane per turn, shared by the model, Basic mode and confirmation code. */
export class TurnTools {
  cart: CartOut;
  cartChanged = false;
  mutationAttempted = false;
  previewFresh = false;
  ended = false;
  output = false;
  modelOutput = false;
  asked = false;
  searchFailures = 0;
  lastSearch: SavedDish[] = [];
  additionalFacts: Omit<SavedDish, 'eta_minutes'>[] = [];
  private searches = new Set<string>();
  private lane: Promise<unknown> = Promise.resolve();
  private modelLane: Promise<unknown> = Promise.resolve();
  constructor(readonly settings: Settings) { this.cart = settings.cart; }
  get state() { return this.settings.state; }
  get lines() { return copy[this.state.language]; }

  facts(): KnownFacts {
    return {
      dishes: [...this.state.dishes, ...this.additionalFacts].map(({ dish }) => dish), restaurants: [...this.state.dishes, ...this.additionalFacts].map(({ restaurant }) => restaurant),
      cart: this.cart, latestOrder: this.state.latestOrder,
      etas: [...this.state.dishes.map(d => d.eta_minutes).filter(n => n >= 0), this.cart.eta_minutes, ...(this.state.latestOrder ? [this.state.latestOrder.eta_minutes] : [])],
      userWords: this.state.messages.filter(m => m.role === 'user').map(m => m.text),
    };
  }
  factualLine(): string {
    if (!this.cart.items.length) return this.lines.fallback;
    const total = this.cart.total;
    return this.state.language === 'hindi' ? `कार्ट का कुल ₹${total} है।` : this.state.language === 'hinglish' ? `Cart ka total ₹${total} hai.` : `Your cart total is ₹${total}.`;
  }
  checked(text: string, fallback: string): string {
    const check = checkSentence(text, this.facts());
    if (check.ok) return text;
    console.warn({ reason: check.reason });
    return fallback;
  }
  say(text: string): void {
    const safe = this.checked(text, this.factualLine());
    this.settings.emit({ type: 'text', text: safe }); this.output = true;
    addMessage(this.state, { role: 'assistant', text: safe });
  }
  private remember(rows: SavedDish[]): void {
    const saved = new Map(this.state.dishes.map(row => [row.dish.id, row]));
    for (const row of rows) saved.set(row.dish.id, row);
    this.state.dishes = [...saved.values()];
  }
  private safe(row: SavedDish): boolean {
    return checkDish(this.settings.profile, this.state.rules, row.dish, row.restaurant).length === 0
      && (this.state.rules.maxTotal === null || row.dish.price <= this.state.rules.maxTotal);
  }
  private checkCart(): void {
    for (const { dish } of this.cart.items) {
      if (!this.cart.restaurant) throw new AppError('CART_EMPTY');
      const violations = checkDish(this.settings.profile, this.state.rules, dish, this.cart.restaurant);
      if (violations.length) throw new AppError(violations[0].code, `${dish.name}: ${violations[0].message}`, 'Remove this item or choose another dish.');
    }
    const max = this.state.rules.maxTotal;
    if (max !== null && this.cart.total > max) throw new AppError('OVER_MAX_TOTAL', 'Your cart exceeds the saved budget.', 'Remove an item or tell me a new budget.');
  }
  private async persistDiets(args: Record<string, unknown>): Promise<void> {
    if (!this.cart.items.length) return;
    // MCP accepts one additional diet per call; core stores their intersection on the cart.
    for (const diet of this.state.rules.diets) {
      if (this.cart.rules.diets.includes(diet)) continue;
      const raw = await this.settings.mcp.call('preview_order', { ...args, diet });
      this.cart = CartOut.parse(raw);
      this.checkCart();
    }
  }
  private startLabel(name: string, args: Record<string, unknown>): string {
    if (name === 'search_restaurants') {
      const spice = Number(args.min_spice) >= 3 ? 'spicy ' : '';
      const diet = this.state.rules.diets.includes('veg') || this.settings.profile.diet === 'veg' ? 'veg ' : '';
      return `Looking for ${spice}${diet}dishes${args.max_total !== undefined ? ` under ₹${args.max_total}` : ''}`;
    }
    return ({ get_menu: 'Reading the menu', add_to_cart: 'Adding your choice', update_cart_item: 'Updating your cart', view_cart: 'Checking your cart', preview_order: 'Checking your order preview', place_order: 'Confirming your order', track_order: 'Checking your order status', cancel_order: 'Cancelling your order' } as Record<string, string>)[name] ?? 'Checking that for you';
  }

  call(name: string, args: Record<string, unknown>): Promise<unknown> {
    const work = this.lane.then(() => this.execute(name, args));
    this.lane = work.catch(() => {});
    return work;
  }
  async settled(): Promise<void> { await this.modelLane; await this.lane; }
  private modelAction(signal: AbortSignal, action: () => Promise<unknown>): Promise<unknown> {
    const work = this.modelLane.then(async () => {
      signal.throwIfAborted();
      if (this.ended) throw new Error('The turn has ended.');
      this.modelOutput = true;
      return action();
    });
    this.modelLane = work.catch(() => {});
    return work;
  }

  private async execute(name: string, original: Record<string, unknown>): Promise<unknown> {
    await this.settings.guard();
    const args = { ...original };
    if (ruleTools.has(name)) Object.assign(args, mergeToolRules(this.state, {
      diet: typeof args.diet === 'string' ? args.diet : undefined,
      exclude_allergens: Array.isArray(args.exclude_allergens) ? z.array(z.string()).parse(args.exclude_allergens) : undefined,
      max_total: typeof args.max_total === 'number' ? args.max_total : undefined,
    }));
    if (name === 'search_restaurants' && this.searchFailures >= 2) throw new AppError('INVALID_INPUT', 'We have already tried those searches.', 'Choose an option or change your filters.');
    if (name === 'add_to_cart') {
      const known = this.state.dishes.find(row => row.dish.id === args.dish_id);
      if (!known || !this.safe(known)) throw new AppError('DIET_BLOCKED', 'That choice is not in your safe results.', 'Choose one of the shown dishes.');
      if (args.replace_cart && !/\b(replace|swap|instead|discard|start over)\b/i.test(this.settings.text)) {
        throw new AppError('INVALID_INPUT', 'Your cart has not been replaced.', 'Say whether to replace the existing items.');
      }
    }
    if (name === 'preview_order') this.checkCart();
    if (name === 'cancel_order' && !/\b(cancel|nahi chahiye|mat bhejo)\b|रद्द/u.test(this.settings.text.toLowerCase())) {
      throw new AppError('INVALID_INPUT', 'Cancellation needs your request.', 'Tell me if you want to cancel your order.');
    }
    const id = randomUUID();
    this.settings.emit({ type: 'tool_start', id, label: this.startLabel(name, args) });
    try {
      const rules = mergeToolRules(this.state, {});
      const increasing = name === 'update_cart_item' && Number(args.quantity) >= (this.cart.items.find(item => item.dish.id === args.dish_id)?.quantity ?? 0);
      if (name === 'add_to_cart' || name === 'preview_order' || increasing) await this.persistDiets(rules);
      if (writes.has(name)) this.mutationAttempted = true;
      const raw = await this.settings.mcp.call(name, args);
      let result: unknown;
      let detail: Record<string, unknown> = {};
      let label = 'Checked';
      if (name === 'search_restaurants' || name === 'get_menu') {
        let rows: SavedDish[];
        if (name === 'search_restaurants') {
          const search = SearchOut.parse(raw);
          rows = search.restaurants.flatMap(({ restaurant, dishes }) => dishes.map(dish => ({ dish, restaurant, eta_minutes: dish.eta_minutes })));
        } else {
          const menu = MenuOut.parse(raw);
          rows = menu.dishes.map(dish => ({ dish, restaurant: menu.restaurant, eta_minutes: this.state.dishes.find(row => row.dish.id === dish.id)?.eta_minutes ?? -1 }));
        }
        rows = rows.filter(row => this.safe(row)); this.remember(rows);
        if (name === 'search_restaurants') {
          this.lastSearch = rows;
          const signature = JSON.stringify(rows.map(row => row.dish.id).sort());
          if (!rows.length || this.searches.has(signature)) this.searchFailures++;
          this.searches.add(signature);
        }
        result = { dishes: rows.slice(0, 12).map(compactDish) };
        detail = { count: rows.length }; label = name === 'get_menu' ? `Found ${rows.length} dishes` : `Found ${new Set(rows.map(row => row.restaurant.id)).size} places`;
      } else if (['view_cart', ...writes, 'preview_order'].includes(name)) {
        let cart = CartOut.parse(raw); this.cart = cart;
        if (writes.has(name)) {
          this.cartChanged = true; this.previewFresh = false; this.state.pending = null;
          await this.persistDiets(rules); cart = this.cart;
        }
        this.settings.emit({ type: 'cart', cart });
        if (name === 'preview_order') {
          const preview = PreviewOut.parse(raw);
          this.checkCart();
          this.state.pending = { preview, stage: 'first' }; this.previewFresh = true; this.output = true;
          this.settings.emit({ type: 'preview', preview, stage: 'first' });
        }
        result = compactCart(cart); detail = { items: cart.items.length, total: cart.total };
        label = name === 'preview_order' ? 'Your preview is ready' : name === 'view_cart' ? 'Checked your cart' : 'Updated your cart';
      } else {
        const order = OrderOut.parse(raw); this.state.latestOrder = order;
        result = order;
        if (name !== 'place_order') this.settings.emit({ type: 'order', order });
        detail = { status: order.status, total: order.total }; label = name === 'cancel_order' ? 'Order cancelled' : 'Checked your order';
      }
      this.settings.emit({ type: 'tool_end', id, label, ok: true, detail });
      addMessage(this.state, { role: 'tool', name, text: `${label}. ${JSON.stringify(detail)}` });
      return result;
    } catch (error) {
      this.settings.emit({ type: 'tool_end', id, label: 'Couldn’t finish that. Please try another choice.', ok: false, detail: { code: error instanceof AppError ? error.code : 'UNAVAILABLE' } });
      throw error;
    }
  }

  async preview(): Promise<void> {
    if (!this.cart.items.length) { this.say(this.lines.empty); return; }
    await this.call('preview_order', {});
  }
  async showOptions(input: z.infer<typeof showSchema>): Promise<unknown> {
    const parsed = showSchema.parse(input);
    const picks = [...new Map(parsed.options.map(option => [option.dish_id, option])).values()];
    const rows = picks.map(pick => {
      const row = this.state.dishes.find(row => row.dish.id === pick.dish_id);
      if (!row || !this.safe(row)) throw new AppError('INVALID_INPUT', 'That dish was not returned in your safe results.', 'Choose from the shown dishes.');
      return { ...row, reason: this.checked(pick.reason, this.lines.reason) };
    });
    // Menus omit delivery estimates. Resolve them from search rather than inventing an ETA.
    for (const row of rows) if (row.eta_minutes < 0) {
      await this.call('search_restaurants', { query: `${row.dish.name} ${row.restaurant.name}` });
      row.eta_minutes = this.state.dishes.find(saved => saved.dish.id === row.dish.id)?.eta_minutes ?? -1;
      if (row.eta_minutes < 0) throw new AppError('NOT_FOUND', 'This option is unavailable right now.', 'Try another dish.');
    }
    this.state.options = rows;
    this.say(this.checked(parsed.message, this.lines.picks));
    this.settings.emit({ type: 'options', options: rows }); this.output = true; this.ended = true;
    return { shown: rows.length };
  }
  askUser(input: z.infer<typeof askSchema>): unknown {
    if (this.state.clarifyStreak > 0 || this.asked) throw new AppError('INVALID_INPUT', 'I have enough to try a search.', 'Choose from the food options.');
    const parsed = askSchema.parse(input);
    const question = this.checked(parsed.question, this.lines.question);
    const choices = parsed.choices.map(choice => this.checked(choice, this.lines.reason));
    this.settings.emit({ type: 'question', question, choices });
    addMessage(this.state, { role: 'assistant', text: question });
    this.output = true; this.ended = true; this.asked = true;
    return { asked: true };
  }
  modelTools(names: string[], signal: AbortSignal): ToolSet {
    const output: ToolSet = {};
    for (const definition of this.settings.mcp.definitions) {
      if (!names.includes(definition.name) || definition.name === 'place_order') continue;
      const schema = modelSchema(definition.name, definition.inputSchema);
      output[definition.name] = dynamicTool({ description: definition.description, inputSchema: jsonSchema(schema), execute: value => this.modelAction(signal, async () => {
        const args = z.record(z.string(), z.unknown()).parse(value);
        if (Object.keys(args).some(key => !Object.hasOwn(schema.properties ?? {}, key))) throw new Error('Use only the offered tool fields.');
        const result = await this.call(definition.name, args);
        return ['track_order', 'cancel_order'].includes(definition.name) ? compactOrder(OrderOut.parse(result)) : result;
      }) });
    }
    if (names.includes('show_options')) output.show_options = dynamicTool({ description: 'Show one to three previously returned dishes; ends this turn. Put the above-card line in message.', inputSchema: showSchema, execute: input => this.modelAction(signal, () => this.showOptions(showSchema.parse(input))) });
    if (names.includes('ask_user')) output.ask_user = dynamicTool({ description: 'Ask one short question only if food signals are missing; ends this turn.', inputSchema: askSchema, execute: input => this.modelAction(signal, async () => this.askUser(askSchema.parse(input))) });
    return output;
  }
}
function compactDish(row: SavedDish) {
  return { id: row.dish.id, name: row.dish.name, price: row.dish.price, spice: row.dish.spice_level, rating: row.dish.rating,
    ...(row.eta_minutes >= 0 ? { eta: row.eta_minutes } : {}), restaurant: { id: row.restaurant.id, name: row.restaurant.name } };
}
export function compactCart(cart: CartOut) {
  return { items: cart.items.slice(0, 12).map(({ dish, quantity, line_total }) => ({ id: dish.id, name: dish.name, price: dish.price, quantity, line_total })), total: cart.total, eta: cart.eta_minutes };
}

export function compactOrder(order: OrderOut) {
  return { id: order.id, status: order.status, total: order.total, eta: order.eta_minutes, items: order.items.slice(0, 12) };
}
