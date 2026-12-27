import { randomUUID } from 'node:crypto';
import { dynamicTool, jsonSchema, type ToolSet } from 'ai';
import { z } from 'zod';
import { MenuOut } from '@/core/catalogue';
import { AppError } from '@/core/errors';
import { log } from '@/lib/log';
import { checkDish, mergeRules } from '@/core/guardrails';
import { CartOut, OrderOut, PreviewOut } from '@/core/schemas';
import type { Profile } from '@/core/types';
import { addMessage, recentTextMessages, mergeToolRules, trimDishes, userSaidNumber, type Conversation, type SavedDish } from './conversation';
import type { GenieEvent } from './events';
import { modelSchema, type McpConnection } from './mcp-client';
import { basicParse } from './basic-parse';
import { showSearchOptions } from './basic-mode';
import { cancellationQuestion, keptDecision, repeatQuestion, replacementQuestion, sameDecision, type PendingQuestion } from './questions';
import { checkSentence, recallsRemoval, type KnownFacts } from './reply-check';
import { searchWithAlternatives } from './search';
import { isConfirmation, isEmptyCartText, plainReply, replySentences } from './reply-text';
import { dropInventedFilters, inventedLimit, matchesRequestedFood, requestedFood } from './search-evidence';
import { asksForPrivateDetails, claimsCartChange, claimReasons, falseClaim, liveOrder } from './reply-claims';
import { alternativeSearchReply, alreadySaidUnavailable, partialSearchReply, requestedSearchName, saysUnavailable, safeSearchFeedback, unmatchedCardsReply, withoutSearchEcho } from './search-reply';
import { containsName, foodRequestText, knownSearchName, normalName, readFoodQuery, words } from './food-names';
import { factualReasons, repeatsCard } from './option-reasons';
import { normaliseDigits, sanitiseMessage } from './sanitise';
import { hindiBudgetPattern } from './limits';
import { filterDislikes, forgetMemory, forgetRequested, forgetsProfile } from './memory';
import { asksForFood } from './small-talk';

const showSchema = z.strictObject({ message: z.string().min(1).max(500), options: z.array(z.strictObject({ dish_id: z.string(), reason: z.string().min(1).max(240) })).min(1).max(3) });
const askSchema = z.strictObject({ question: z.string().min(1).max(500), choices: z.array(z.string().min(1).max(80)).max(4) });
const copy = {
  english: { picks: 'Choose one of these options.', question: 'What would you like to eat?', fallback: 'Tell me a dish, cuisine or budget to find food.', confirm: 'Ready to confirm?', empty: 'Your cart is empty. Choose a dish first.', reason: 'Fits what you can eat, with your allergies checked.' },
  hinglish: { picks: 'Inmein se ek chunein.', question: 'Kya khana chahiye?', fallback: 'Dish, cuisine ya budget batayein.', confirm: 'Confirm karein?', empty: 'Cart khali hai. Pehle dish chunein.', reason: 'Aapke khane aur allergy ka dhyaan rakha hai.' },
  hindi: { picks: 'इनमें से एक चुनें।', question: 'क्या खाना चाहेंगे?', fallback: 'डिश, पकवान या बजट बताइए।', confirm: 'पुष्टि करें?', empty: 'कार्ट खाली है। पहले डिश चुनें।', reason: 'आपके खानपान और एलर्जी का ध्यान रखा है।' },
};
const writes = new Set(['add_to_cart', 'update_cart_item']);
const ruleTools = new Set(['search_restaurants', ...writes, 'preview_order']);
const numericFields = ['quantity', 'max_total', 'max_price', 'min_spice', 'max_spice', 'min_rating', 'max_eta_minutes', 'limit'];

type Settings = {
  profile: Profile; state: Conversation; cart: CartOut; mcp: McpConnection;
  emit: (event: GenieEvent) => void; guard: () => Promise<void>; text: string; owner?: string;
};

/** One serial tool lane per turn, shared by the model, Basic mode and confirmation code. */
export class TurnTools {
  cart: CartOut;
  cartChanged = false;
  mutationAttempted = false;
  previewFresh = false;
  confirmationSpoken = false;
  ended = false;
  output = false;
  spoken = false;
  modelOutput = false;
  asked = false;
  searchFailures = 0;
  lastSearch: SavedDish[] = [];
  lastAlternatives: SavedDish[] = [];
  replies: string[] = [];
  nothingFound: boolean;
  additionalFacts: Omit<SavedDish, 'eta_minutes'>[] = [];
  private orderRestaurants: OrderOut['restaurant'][] = [];
  private approvedReplacement: string | null = null;
  private approvedCancellation: string | null = null;
  private readonly previousQuestion: PendingQuestion | null;
  private keptQuestion: PendingQuestion | null = null;
  private blockedReply: 'profile' | 'order' | 'address' | 'cart' | 'ingredient' | null = null;
  private readonly initialItems: string;
  private searchedNames = new Map<string, SavedDish[]>();
  private blockedOrderClaim = false;
  private orderClaimCorrected = false;
  private optionsShown = false;
  private orderShown = false;
  private memoryDeleted = false;
  private quantity: number;
  private explicitQuantity: number | undefined;
  private searches = new Set<string>();
  private basicSearches = new Set<string>();
  private basicSearchFailures = 0;
  private turnDishIds = new Set<string>();
  private userMessages: Conversation['messages'];
  private request: ReturnType<typeof requestedFood>;
  private requestFeedback: Conversation['searchFeedback'] | undefined;
  private turnSearchFeedback: Conversation['searchFeedback'] | undefined;
  private lane: Promise<unknown> = Promise.resolve();
  private modelLane: Promise<unknown> = Promise.resolve();
  constructor(readonly settings: Settings) {
    settings.text = sanitiseMessage(settings.text);
    this.cart = settings.cart;
    if (settings.state.latestOrder?.restaurant) this.orderRestaurants.push(settings.state.latestOrder.restaurant);
    this.initialItems = this.itemSignature();
    this.previousQuestion = settings.state.pendingQuestion;
    this.userMessages = recentTextMessages(settings.state).filter(message => message.role === 'user').map(message => ({ ...message, text: normaliseDigits(message.text) }));
    this.request = requestedFood(settings.text);
    trimDishes(settings.state, this.cart);
    this.nothingFound = settings.state.nothingFound;
    settings.state.nothingFound = false;
    const request = basicParse(settings.text);
    this.explicitQuantity = request.quantity;
    const selecting = !settings.text || request.intent === 'choose' || this.state.options.some(row =>
      containsName(settings.text, row.dish.name) || (request.query && containsName(row.dish.name, request.query)));
    const foodRequest = request.cuisine || request.min_spice !== undefined || request.max_spice !== undefined
      || words(request.query ?? '').some(word => knownSearchName(word));
    this.quantity = request.quantity ?? (selecting || !foodRequest ? this.state.options[0]?.quantity : undefined) ?? 1;
    if (request.quantity !== undefined || (!selecting && foodRequest)) this.state.options = this.state.options.map(row => ({ ...row, quantity: this.quantity }));
  }
  get recallQuestion() {
    const text = this.settings.text.trim();
    // Remove only a historical question's verb before checking for a new food action.
    const actions = text.replace(/^(?:what (?:did|have) (?:i|you) (?:just )?)(?:show|add|remove|order|change)\b/iu, '');
    if (asksForFood(actions)) return false;
    return /^(?:(?:please|genie)[,\s]+)*(?:what (?:is|are) my (?:name|saved preferences|preferences)|what (?:did|have|was) (?:i|my|you)\b|who am i ordering for|(?:do|can) you (?:remember|recall)\b|what do you (?:remember|recall)\b|mera naam kya hai|kya yaad\b|pehle kya\b|(?:maine )?kya hataya\b)|^(?:मेरा नाम क्या|क्या याद|मैंने.*क्या.*(?:हटाया|कहा|पूछा|माँगा|मांगा|जोड़ा))/iu.test(text);
  }
  private recallsRemoval(text: string): boolean { return this.recallQuestion && this.state.lastCartChange?.action === 'removed' && recallsRemoval(text, this.state.lastCartChange.name, this.state.lastCartChange.quantity); }
  get state() { return this.settings.state; }
  get lines() { return copy[this.state.language]; }
  get turnDishes() { return this.state.dishes.filter(row => this.turnDishIds.has(row.dish.id)); }
  explainProfileChange(): boolean {
    const text = this.settings.text;
    const allergy = this.settings.profile.allergens.length > 0 && /\b(?:not|no longer)\s+allergic\b|\b(?:no|have no|don't have|do not have)\s+(?:any\s+)?allerg\w*|\ballerg\w*\b.*\b(?:nahi|nahin)\b|एलर्जी.*नहीं/iu.test(text);
    const diet = this.settings.profile.diet !== 'nonveg' && /\b(?:not|no longer)\s+(?:a\s+)?(?:vegetarian|veg|vegan|jain|eggetarian)\b|\b(?:vegetarian|veg|vegan|jain|eggetarian)\b.*\b(?:nahi|nahin)\b|(?:शाकाहारी|जैन|वीगन).*नहीं/iu.test(text);
    const forgetSafety = forgetsProfile(text);
    if (forgetSafety) { this.blockedReply = 'profile'; this.say(this.recoveryLine()); this.ended = true; return true; }
    if (!allergy && !diet) return false;
    this.say({ english: 'Your saved allergies and diet stay on for safety. You can change them in Account.', hinglish: 'Safety ke liye saved allergies aur diet follow hoti rahengi. Inhe Account mein badal sakte hain.', hindi: 'सुरक्षा के लिए आपकी एलर्जी और खानपान के नियम लागू रहेंगे। बदलाव के लिए Account देखें।' }[this.state.language]);
    this.ended = true;
    return true;
  }

  private itemSignature(): string {
    return JSON.stringify(this.cart.items.map(item => [item.dish.id, item.quantity]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  }
  get itemsChanged(): boolean { return this.itemSignature() !== this.initialItems; }
  private searchResults(name: string): SavedDish[] | undefined {
    return [...this.searchedNames].find(([query]) => containsName(query, name))?.[1];
  }
  async recoverUnavailable(text: string): Promise<boolean> {
    if (this.recallQuestion || !saysUnavailable(text)) return false;
    const name = requestedSearchName(this.settings.text);
    if (!name) return false;
    const found = this.searchResults(name);
    if (found !== undefined && !found.length) return false;
    if (found === undefined) await this.call('search_restaurants', { query: name }, 'basic');
    await showSearchOptions(this, found ?? this.lastSearch);
    this.ended = true;
    return true;
  }
  async showRequestedOptions(): Promise<void> {
    if (!this.recallQuestion && this.request && !this.ended && !this.itemsChanged && !this.asked && !this.state.pending && this.turnDishes.length) {
      await showSearchOptions(this, this.lastAlternatives.length ? [] : this.turnDishes.filter(row => this.safe(row)));
    }
  }
  rejectBlock(text: string, checkCart = true): boolean {
    text = normaliseDigits(text);
    const reason = falseClaim(text, this.state.latestOrder);
    if ([claimReasons.order, claimReasons.status, claimReasons.cancelled].some(value => value === reason)
      || asksForPrivateDetails(text) || (checkCart && !reason && !this.itemsChanged && claimsCartChange(text) && !this.recallsRemoval(text))) {
      this.checked(text, '');
      if (reason === claimReasons.order || reason === claimReasons.status || reason === claimReasons.cancelled) { this.blockedOrderClaim = true; this.blockedReply = 'order'; }
      else this.blockedReply = asksForPrivateDetails(text) ? 'address' : 'cart';
      return true;
    }
    return false;
  }
  facts(): KnownFacts {
    return {
      cartUnchanged: !this.itemsChanged,
      rules: this.state.rules, profile: this.settings.profile,
      dishes: [...this.state.dishes, ...this.additionalFacts].map(({ dish }) => dish),
      restaurants: [...[...this.state.dishes, ...this.additionalFacts].map(({ restaurant }) => restaurant), ...this.orderRestaurants],
      cart: this.cart, latestOrder: this.state.latestOrder,
      etas: [...this.state.dishes.map(d => d.eta_minutes), this.cart.eta_minutes, ...(this.state.latestOrder ? [this.state.latestOrder.eta_minutes] : [])],
      userWords: this.userMessages.map(message => message.text),
      recalledWords: this.recallQuestion ? [...this.state.messages.filter(m => m.role === 'user').map(m => m.text), ...(this.state.memory?.items.map(i => i.text) ?? []), ...(this.state.memory?.last_chats.map(c => c.text) ?? []), this.state.memory?.older_chats?.text ?? '', this.state.memory?.conversation_summary?.text ?? '', ...(this.state.memory?.pending.flatMap(c => c.messages.filter(m => m.role === 'user').map(m => m.text)) ?? [])] : [],
      lastRemoval: this.recallQuestion && this.state.lastCartChange?.action === 'removed' ? this.state.lastCartChange : undefined,
      memoryDeleted: this.memoryDeleted,
    };
  }
  factualLine(): string {
    if (!this.cart.items.length) return this.lines.fallback;
    const total = this.cart.total;
    return this.state.language === 'hindi' ? `कार्ट का कुल ₹${total} है।` : this.state.language === 'hinglish' ? `Cart ka total ₹${total} hai.` : `Your cart total is ₹${total}.`;
  }
  checked(text: string, fallback: string, block?: string, optionReason = false): string {
    text = plainReply(normaliseDigits(text));
    if (block !== undefined) block = normaliseDigits(block);
    if (inventedLimit(text, this.userMessages, this.settings.profile.defaultBudget)) return fallback;
    const missed = !!(this.requestFeedback?.reason || this.turnSearchFeedback?.reason);
    if ((this.cartChanged || this.previewFresh) && !missed && saysUnavailable(text)) return fallback;
    const feedback = this.turnSearchFeedback ?? (this.cartChanged || this.previewFresh ? null : this.state.searchFeedback);
    text = withoutSearchEcho(text, feedback, this.settings.profile.city, this.state.language, this.request?.cuisine ?? this.settings.text, missed);
    const check = checkSentence(text, { ...this.facts(), replyBlock: block, optionReason });
    if (check.ok) {
      if (!liveOrder(this.state.latestOrder) && /\b(?:enjoy (?:your |the )?(?:meal|food|dinner|lunch)|bon app[ée]tit|khane ka ma[sz]a (?:lo|lein|lijiye))\b|खाने का मज़?ा (?:लें|लो|लीजिए)/iu.test(text)) return fallback;
      return text;
    }
    log('warn', 'model.error');
    if (process.env.NODE_ENV !== 'production' || process.env.GENIE_DEBUG === '1') console.warn(this.state.memory ? { reason: check.reason } : { reason: check.reason, sentence: text });
    if (optionReason) return fallback;
    if (check.reason === 'Unsupported ingredient claim.') this.blockedReply = 'ingredient';
    if (check.reason === claimReasons.privateDetails) this.blockedReply = 'address';
    if (check.reason === claimReasons.cart) this.blockedReply = 'cart';
    if (check.reason === claimReasons.profile) this.blockedReply = 'profile';
    if ([claimReasons.order, claimReasons.status, claimReasons.cancelled].some(reason => reason === check.reason)) {
      this.blockedOrderClaim = true;
      if (this.blockedReply !== 'profile') this.blockedReply = 'order';
    }
    return fallback;
  }
  private orderCorrection(): string {
    if (this.itemsChanged && this.cart.items.length) {
      const items = this.cart.items.map(item => `${item.quantity} × ${item.dish.name}`).join(', ');
      return {
        english: `Your cart has ${items}. It isn’t ordered yet.`,
        hinglish: `Cart mein ${items} hai. Order abhi nahi hua hai.`,
        hindi: `कार्ट में ${items} है। ऑर्डर अभी नहीं हुआ है।`,
      }[this.state.language];
    }
    return this.state.latestOrder
      ? { english: 'No new order has been made.', hinglish: 'Koi naya order nahi kiya hai.', hindi: 'कोई नया ऑर्डर नहीं किया है।' }[this.state.language]
      : { english: 'Nothing has been ordered yet.', hinglish: this.cart.items.length ? 'Abhi order nahi kiya hai.' : 'Abhi order nahi kiya hai. Kya chahiye batayein.', hindi: 'अभी ऑर्डर नहीं किया है।' }[this.state.language];
  }
  private recoveryLine(): string {
    if (this.blockedReply === 'ingredient') return { english: 'I don’t have ingredient lists to check that. Please ask the restaurant.', hinglish: 'Mere paas ingredients ki list nahi hai, isliye check nahi kar sakti. Restaurant se poochhein.', hindi: 'मेरे पास सामग्री की सूची नहीं है, इसलिए जाँच नहीं कर सकती। कृपया रेस्तराँ से पूछें।' }[this.state.language];
    if (this.recallQuestion && !this.blockedReply && !this.modelOutput) return { english: 'I can’t look back through our chat right now. Please ask me again in a minute.', hinglish: 'Abhi main purani chat nahi dekh pa rahi hoon. Ek minute baad phir poochhiye.', hindi: 'अभी मैं पुरानी बातचीत नहीं देख पा रही हूँ। एक मिनट बाद फिर पूछिए।' }[this.state.language];
    if (this.recallQuestion && !this.blockedReply && /\b(?:name|naam)\b|नाम/iu.test(this.settings.text)
      && /^(?:demo customer|eval user)$/iu.test(this.settings.profile.name.trim()) && !this.state.memory?.items.some(item => item.kind === 'name')) {
      return { english: 'I don’t know your name yet.', hinglish: 'Mujhe abhi aapka naam nahi pata.', hindi: 'अभी मुझे आपका नाम नहीं पता।' }[this.state.language];
    }
    if (this.recallQuestion && !this.blockedReply) return { english: 'I don’t have that information in our chat or saved memories.', hinglish: 'Hamari chat ya saved memory mein yeh jaankari nahi hai.', hindi: 'हमारी बातचीत या सहेजी यादों में यह जानकारी नहीं है।' }[this.state.language];
    if (this.blockedReply === 'address') return {
      english: 'The address can be changed in Settings.', hinglish: 'Address Settings mein badal sakte hain.', hindi: 'पता Settings में बदल सकते हैं।',
    }[this.state.language];
    if (this.blockedReply === 'cart') {
      if (!this.cart.items.length) return this.lines.empty;
      const items = this.cart.items.map(item => `${item.quantity} × ${item.dish.name}`).join(', ');
      return this.state.language === 'hindi' ? `कार्ट में अभी भी ${items} है।`
        : this.state.language === 'hinglish' ? `Cart mein abhi bhi ${items} hai.` : `Your cart still has ${items}.`;
    }
    if (this.blockedReply === 'profile') return {
      english: 'Allergies, diet and address can only be changed in Settings. I’ll keep following them.',
      hinglish: 'Allergies, diet aur address sirf Settings mein badal sakte hain. Main unhe follow karta rahunga.',
      hindi: 'एलर्जी, खानपान और पता सिर्फ़ Settings में बदल सकते हैं। मैं उनका ध्यान रखूँगा।',
    }[this.state.language];
    if (this.blockedReply === 'order') {
      if (this.itemsChanged && this.cart.items.length) return this.orderCorrection();
      if (liveOrder(this.state.latestOrder)) return { english: 'Your current order status is shown below.', hinglish: 'Aapke order ka asli status neeche hai.', hindi: 'आपके ऑर्डर की असली स्थिति नीचे है।' }[this.state.language];
      return this.orderCorrection();
    }
    return this.factualLine();
  }
  async finishReply(): Promise<void> {
    if (!this.recallQuestion && !this.optionsShown && !this.asked && !this.state.pendingQuestion && !this.previewFresh && !this.state.pending && !this.cartChanged && !this.orderShown) {
      const rows = this.turnDishes.filter(row => this.safe(row));
      if (rows.length) { this.ended = false; await showSearchOptions(this, rows); }
    }
    if (this.blockedReply === 'address' || this.blockedReply === 'cart') {
      if (!this.spoken) this.say(this.recoveryLine());
      this.confirmationSpoken = true;
      if (this.cart.items.length && !this.previewFresh) await this.preview();
    }
    if (this.blockedOrderClaim && !this.orderClaimCorrected) {
      this.orderClaimCorrected = true; this.confirmationSpoken = true;
      if (!this.spoken && this.blockedReply === 'profile') this.say(this.recoveryLine());
      this.say(this.orderCorrection());
      if (liveOrder(this.state.latestOrder)) this.settings.emit({ type: 'order', order: this.state.latestOrder! });
      if (this.cart.items.length) await this.preview();
    }
    if (this.spoken) return;
    if (this.blockedReply === 'order') {
      if (liveOrder(this.state.latestOrder)) this.settings.emit({ type: 'order', order: this.state.latestOrder! });
      if (this.cart.items.length && !this.previewFresh) await this.preview();
    }
    if (this.blockedReply || !this.previewFresh) this.say(this.recoveryLine());
  }
  private displayCopy(text: string, fallback: string, optionReason = false): string {
    const filtered = this.previewFresh ? replySentences(text).filter(line => !isConfirmation(line)).join(' ') : text;
    return this.checked(filtered || fallback, fallback, undefined, optionReason);
  }
  say(text: string, block?: string): void {
    if (this.spoken && !this.cart.items.length && isEmptyCartText(text)) return;
    const safe = this.checked(text, '', block) || this.recoveryLine();
    this.settings.emit({ type: 'text', text: safe }); this.output = true; this.spoken = true;
    addMessage(this.state, { role: 'assistant', text: safe });
    this.replies.push(safe);
  }
  confirm(): void {
    if (this.confirmationSpoken) return;
    this.confirmationSpoken = true;
    const variants = {
      english: ['Ready to confirm?', 'Check the bill, then confirm.', 'Shall we confirm this?'],
      hinglish: ['Confirm karein?', 'Bill theek lage toh confirm karein.', 'Yeh total dekhkar confirm karein.'],
      hindi: ['पुष्टि करें?', 'बिल देखकर पुष्टि करें।', 'यह कुल रकम देखकर पुष्टि करें।'],
    };
    const previous = this.state.messages.filter(message => message.role === 'assistant').at(-1)?.text;
    this.say(variants[this.state.language].find(line => line !== previous)!);
  }
  private remember(rows: SavedDish[]): void {
    for (const row of rows) this.turnDishIds.add(row.dish.id);
    const saved = new Map(this.state.dishes.map(row => [row.dish.id, row]));
    for (const row of rows) { saved.delete(row.dish.id); saved.set(row.dish.id, row); }
    this.state.dishes = [...saved.values()];
    trimDishes(this.state, this.cart);
  }
  private safe(row: SavedDish, diet?: string): boolean {
    const rules = diet ? mergeRules(this.state.rules, { diet }) : this.state.rules;
    return checkDish(this.settings.profile, rules, row.dish, row.restaurant).length === 0
      && (this.state.rules.maxTotal === null || row.dish.price <= this.state.rules.maxTotal);
  }
  private checkCart(): void {
    for (const { dish } of this.cart.items) {
      if (!this.cart.restaurant) throw new AppError('CART_EMPTY');
      const violations = checkDish(this.settings.profile, this.state.rules, dish, this.cart.restaurant);
      if (violations.length) throw new AppError(violations[0].code, `${dish.name}: ${violations[0].message}`, 'Remove this item or choose another dish.');
    }
    const max = this.state.rules.maxTotal;
    if (max !== null && this.cart.total > max) throw new AppError('OVER_MAX_TOTAL', 'The total is more than your budget.', 'Remove an item or tell me a new budget.');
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
    return ({ get_menu: 'Reading the menu', add_to_cart: 'Adding your choice', update_cart_item: 'Updating your cart', view_cart: 'Checking your cart', preview_order: 'Checking your bill', place_order: 'Confirming your order', track_order: 'Checking your order status', cancel_order: 'Cancelling your order' } as Record<string, string>)[name] ?? 'Checking that for you';
  }

  call(name: string, args: Record<string, unknown>, source: 'model' | 'basic' = 'model'): Promise<unknown> {
    const work = this.lane.then(() => this.execute(name, args, source));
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

  private async execute(name: string, original: Record<string, unknown>, source: 'model' | 'basic'): Promise<unknown> {
    await this.settings.guard();
    if (name === 'add_to_cart' && this.lastAlternatives.length) {
      await showSearchOptions(this, []);
      return { shown: this.state.options.length };
    }
    const args = { ...original };
    for (const field of numericFields) {
      if (typeof args[field] !== 'string') continue;
      const value = normaliseDigits(args[field]).trim();
      if (!/^[+-]?\d+(?:\.\d+)?$/u.test(value) || !Number.isFinite(Number(value))) throw new AppError('INVALID_INPUT', 'Use a number for numeric tool fields.');
      args[field] = Number(value);
    }
    if (name === 'search_restaurants' && typeof args.query === 'string') {
      const normalised = normaliseDigits(args.query);
      const sentence = foodRequestText(normalised) !== normalised || normalised.search(hindiBudgetPattern) >= 0
        || /\b(?:dishes|items|khana|wali dish)\b|डिश|^(?:show|find|search|get me|i want)\b/iu.test(normalised);
      const query = sentence ? readFoodQuery(normalised) : normalised;
      if (query) args.query = query;
      else delete args.query;
    }
    let reducedQuantity = false;
    if (ruleTools.has(name)) {
      const rules = mergeToolRules(this.state, {
        diet: typeof args.diet === 'string' ? args.diet : undefined,
        exclude_allergens: Array.isArray(args.exclude_allergens) ? z.array(z.string()).parse(args.exclude_allergens) : undefined,
        max_total: typeof args.max_total === 'number' ? args.max_total : undefined,
      });
      delete args.diet; delete args.max_total;
      Object.assign(args, rules);
      if (name === 'search_restaurants') {
        if (!rules.diet && typeof original.diet === 'string') args.diet = original.diet;
        if (typeof args.max_price === 'number' && !userSaidNumber(this.state, args.max_price)) delete args.max_price;
        if (source === 'model') dropInventedFilters(args, this.userMessages);
      }
    }
    if (name === 'search_restaurants' && (source === 'basic' ? this.basicSearchFailures : this.searchFailures) >= 2) throw new AppError('INVALID_INPUT', 'We have already looked for those dishes.', 'Choose one of these or tell me what you’d like to change.');
    if (name === 'add_to_cart') {
      const known = this.state.dishes.find(row => row.dish.id === args.dish_id);
      if (!known || !this.safe(known)) throw new AppError('DIET_BLOCKED', 'That dish isn’t one of the choices I can offer you.', 'Choose one of the shown dishes.');
      args.quantity = this.explicitQuantity ?? (this.quantity !== 1 ? this.quantity : args.quantity ?? 1);
      if (!Number.isInteger(args.quantity) || Number(args.quantity) < 1 || Number(args.quantity) > 20) {
        throw new AppError('QUANTITY_LIMIT', 'Choose between 1 and 20 portions.', 'Tell me the quantity again.');
      }
      const different = this.cart.restaurant && this.cart.restaurant.id !== known.restaurant.id;
      if (different && this.approvedReplacement !== known.dish.id) return this.decision(replacementQuestion(known, Number(args.quantity ?? 1), this.cart, this.state.language));
      args.replace_cart = Boolean(different && this.approvedReplacement === known.dish.id);
      const budget = this.budget();
      const base = args.replace_cart ? 0 : this.cart.total;
      if (budget !== null && Number(args.quantity) > 1 && base + known.dish.price * Number(args.quantity) > budget && base + known.dish.price <= budget) {
        args.quantity = 1; reducedQuantity = true;
      }
    }
    if (name === 'preview_order') this.checkCart();
    if (name === 'cancel_order' && this.approvedCancellation !== args.order_id && basicParse(this.settings.text).intent !== 'cancel') {
      const order = OrderOut.parse(await this.settings.mcp.call('track_order', { order_id: args.order_id }));
      if (order.restaurant) this.orderRestaurants.push(order.restaurant);
      this.state.latestOrder = order; this.settings.emit({ type: 'order', order });
      return this.decision(cancellationQuestion(order.id, this.state.language));
    }
    const id = randomUUID();
    this.settings.emit({ type: 'tool_start', id, label: this.startLabel(name, args) });
    try {
      const rules = mergeToolRules(this.state, {});
      const increasing = name === 'update_cart_item' && Number(args.quantity) >= (this.cart.items.find(item => item.dish.id === args.dish_id)?.quantity ?? 0);
      if ((name === 'add_to_cart' && !args.replace_cart) || name === 'preview_order' || increasing) await this.persistDiets(rules);
      if (writes.has(name)) this.mutationAttempted = true;
      const found = name === 'search_restaurants' ? await searchWithAlternatives(
        filters => this.settings.mcp.call(name, filters), args, row => this.safe(row, typeof original.diet === 'string' ? original.diet : undefined),
        this.requestFeedback === undefined ? this.request : undefined,
      ) : undefined;
      if (found?.requestFeedback) this.requestFeedback = found.requestFeedback;
      const raw = found ? found.result : await this.settings.mcp.call(name, args);
      let result: unknown;
      let detail: Record<string, unknown> = {};
      let label = 'Checked';
      if (name === 'search_restaurants' || name === 'get_menu') {
        let rows: SavedDish[];
        if (found) {
          const search = found.result;
          this.state.searchFeedback = { reason: search.reason, relax_filter: search.relax_filter };
          this.turnSearchFeedback = this.state.searchFeedback;
          rows = found.dishes;
          if (found.dishes.length) this.lastAlternatives = [];
          else if (found.alternatives.length) this.lastAlternatives = filterDislikes(found.alternatives, this.state.memory, this.settings.text, this.state.messages.filter(m => m.role === 'user').map(m => m.text));
          else this.lastAlternatives = this.lastAlternatives.filter(row => this.safe(row));
          this.remember(this.lastAlternatives);
        } else {
          const menu = MenuOut.parse(raw);
          rows = menu.dishes.map(dish => ({ dish, restaurant: menu.restaurant, eta_minutes: dish.eta_minutes }));
        }
        rows = filterDislikes(rows.filter(row => this.safe(row)), this.state.memory, this.settings.text, this.state.messages.filter(m => m.role === 'user').map(m => m.text));
        this.remember([...rows.slice(12), ...rows.slice(0, 12)]);
        if (name === 'search_restaurants') {
          this.lastSearch = rows;
          if (typeof args.query === 'string') this.searchedNames.set(normalName(args.query), rows);
          if (!rows.length) { this.nothingFound = true; this.state.nothingFound = true; }
          const signature = JSON.stringify(rows.map(row => row.dish.id).sort());
          const searches = source === 'basic' ? this.basicSearches : this.searches;
          if (!rows.length || searches.has(signature)) {
            if (source === 'basic') this.basicSearchFailures++; else this.searchFailures++;
          }
          searches.add(signature);
        }
        result = { dishes: rows.slice(0, 12).map(compactDish), ...(name === 'search_restaurants' ? { ...safeSearchFeedback(this.state.searchFeedback, this.settings.profile.city), alternatives: this.lastAlternatives.map(compactDish) } : {}) };
        detail = { count: rows.length }; label = name === 'get_menu' ? `Found ${rows.length} dishes` : `Found ${new Set(rows.map(row => row.restaurant.id)).size} places`;
        if (found?.alternatives.length) label = `Found ${found.alternatives.length} alternatives`;
      } else if (['view_cart', ...writes, 'preview_order'].includes(name)) {
        const previous = this.cart;
        let cart = CartOut.parse(raw); this.cart = cart;
        if (writes.has(name)) {
          const old = previous.items.find(item => item.dish.id === args.dish_id);
          const current = cart.items.find(item => item.dish.id === args.dish_id);
          if (old && (!current || current.quantity < old.quantity)) this.state.lastCartChange = { action: 'removed', name: old.dish.name, quantity: old.quantity - (current?.quantity ?? 0) };
          else if (current) this.state.lastCartChange = { action: old ? 'changed' : 'added', name: current.dish.name, quantity: current.quantity };
        }
        if (writes.has(name)) {
          this.cartChanged = true; this.previewFresh = false; this.state.pending = null;
          await this.persistDiets(rules); cart = this.cart;
          if (reducedQuantity) this.say(this.oneFits());
        }
        this.settings.emit({ type: 'cart', cart });
        if (name === 'preview_order') {
          const preview = PreviewOut.parse(raw);
          this.checkCart();
          this.state.pending = { preview, stage: 'first', bill: randomUUID() }; this.previewFresh = true; this.output = true;
          this.settings.emit({ type: 'preview', ...this.state.pending });
        }
        result = compactCart(cart); detail = { items: cart.items.length, total: cart.total };
        label = name === 'preview_order' ? 'Your bill is ready' : name === 'view_cart' ? 'Checked your cart' : 'Updated your cart';
      } else {
        const order = OrderOut.parse(raw); this.state.latestOrder = order;
        if (order.restaurant) this.orderRestaurants.push(order.restaurant);
        result = order;
        this.orderShown = true;
        if (name !== 'place_order') this.settings.emit({ type: 'order', order });
        detail = { status: order.status, total: order.total }; label = name === 'cancel_order' ? 'Order cancelled' : 'Checked your order';
      }
      this.settings.emit({ type: 'tool_end', id, label, ok: true, detail });
      addMessage(this.state, { role: 'tool', name, text: `${label}. ${JSON.stringify(detail)}`,
        ...(name === 'place_order' ? { placed_dishes: this.state.latestOrder!.items.map(item => item.name) } : {}) });
      if (found?.dishes.length && this.state.searchFeedback?.reason) {
        await showSearchOptions(this, this.lastSearch);
      }
      return result;
    } catch (error) {
      if (name === 'add_to_cart' && error instanceof AppError && error.code === 'CART_HAS_OTHER_RESTAURANT') {
        this.cart = CartOut.parse(await this.settings.mcp.call('view_cart', {}));
        const known = this.state.dishes.find(row => row.dish.id === args.dish_id)!;
        const result = this.decision(replacementQuestion(known, Number(args.quantity ?? 1), this.cart, this.state.language));
        this.settings.emit({ type: 'tool_end', id, label: result.question_pending ? 'Waiting for your choice' : 'Kept your cart', ok: true, detail: result });
        return result;
      }
      this.settings.emit({ type: 'tool_end', id, label: 'Couldn’t finish that. Please try another choice.', ok: false, detail: { code: error instanceof AppError ? error.code : 'UNAVAILABLE' } });
      if (name === 'get_menu' && error instanceof AppError && error.code === 'NOT_FOUND') {
        throw new AppError('NOT_FOUND', "That menu id was not found. Use search_restaurants with the restaurant's name.");
      }
      throw error;
    }
  }

  keepDecision(question: PendingQuestion): void {
    this.state.pendingQuestion = null;
    if (!this.keptQuestion || !sameDecision(this.keptQuestion, question)) this.say(keptDecision(question, this.state.language));
    this.keptQuestion = question;
  }
  decision(question: PendingQuestion): { question_pending: boolean } {
    const previous = this.previousQuestion;
    if (previous && sameDecision(previous, question) && (previous.reasked || (this.keptQuestion && sameDecision(this.keptQuestion, question)))) {
      this.keepDecision(question); this.ended = true;
      return { question_pending: false };
    }
    if (previous && (sameDecision(previous, question) || previous.question === question.question)) {
      const changed = previous.kind === 'replace-cart' && question.kind === 'replace-cart' && previous.cartSignature !== question.cartSignature;
      question = repeatQuestion(question, this.state.language, changed);
    }
    this.state.pendingQuestion = question; this.state.pending = null;
    if (question.kind === 'replace-cart') this.remember([question.dish]);
    this.settings.emit({ type: 'question', question: question.question, choices: question.choices });
    addMessage(this.state, { role: 'assistant', text: question.question });
    this.output = true; this.spoken = true; this.ended = true;
    return { question_pending: true };
  }
  async replaceCart(dishId: string, quantity: number): Promise<void> {
    this.approvedReplacement = dishId;
    try { await this.call('add_to_cart', { dish_id: dishId, quantity }); }
    finally { this.approvedReplacement = null; }
  }
  async cancelConfirmed(orderId: string): Promise<void> {
    this.approvedCancellation = orderId;
    try { await this.call('cancel_order', { order_id: orderId }); }
    finally { this.approvedCancellation = null; }
  }
  async preview(): Promise<void> {
    if (!this.cart.items.length) { this.say(this.lines.empty); return; }
    await this.call('preview_order', {});
  }
  private budget(): number | null {
    const caps = [this.state.rules.maxTotal, this.cart.rules.max_total].filter((value): value is number => value !== null);
    return caps.length ? Math.min(...caps) : null;
  }
  private oneFits(): string {
    return { english: 'That many would go over your budget, so I added just one.', hinglish: 'Utni plates budget se zyada hoti, isliye ek hi li hai.', hindi: 'उतनी प्लेटें बजट से ज़्यादा होतीं, इसलिए एक ही ली है।' }[this.state.language];
  }
  async showOptions(input: z.infer<typeof showSchema>): Promise<unknown> {
    if (this.recallQuestion) return { shown: 0 };
    const parsed = showSchema.parse(input);
    if (this.request?.category && !this.lastSearch.some(row => matchesRequestedFood(row, this.request!))) {
      await this.call('search_restaurants', { query: this.request.query }, 'basic');
      if (this.ended) return { shown: this.state.options.length };
    }
    const message = this.displayCopy(parsed.message, this.lines.picks);
    if (await this.recoverUnavailable(message)) return { shown: this.state.options.length };
    let picks = [...new Map(parsed.options.map(option => [option.dish_id, option])).values()];
    const request = this.request;
    if (request?.dish || request?.category) {
      const matching = new Set([...this.state.dishes, ...this.lastAlternatives].filter(row => matchesRequestedFood(row, request)).map(row => row.dish.id));
      if (picks.some(pick => matching.has(pick.dish_id))) {
        picks.sort((a, b) => Number(matching.has(b.dish_id)) - Number(matching.has(a.dish_id)));
      } else {
        const name = normalName(request.dish ?? request.query);
        const searchOrder = new Map(this.lastSearch.map((row, i) => [row.dish.id, i]));
        const requested = this.turnDishes.filter(row => this.safe(row) && matchesRequestedFood(row, request)).sort((a, b) =>
          Number(normalName(b.dish.name) === name) - Number(normalName(a.dish.name) === name)
          || (searchOrder.get(a.dish.id) ?? this.lastSearch.length) - (searchOrder.get(b.dish.id) ?? this.lastSearch.length));
        picks = [...requested.map(row => ({ dish_id: row.dish.id, reason: factualReasons(row, this.state.language)[0] })), ...picks].slice(0, 3);
      }
      if (request.category && picks.some(pick => matching.has(pick.dish_id))) picks = picks.filter(pick => matching.has(pick.dish_id));
    }
    const used = new Set<string>();
    let rows = picks.map(pick => {
      const row = this.state.dishes.find(row => row.dish.id === pick.dish_id) ?? this.lastAlternatives.find(row => row.dish.id === pick.dish_id);
      if (!row || !this.safe(row)) throw new AppError('INVALID_INPUT', 'That dish isn’t one of the choices I can offer you.', 'Choose from the shown dishes.');
      const facts = factualReasons(row, this.state.language);
      const fallback = facts.find(reason => !used.has(words(reason).join(' ')))!;
      let reason = this.displayCopy(pick.reason, fallback, true);
      if ((repeatsCard(reason, row) && !facts.includes(reason)) || used.has(words(reason).join(' '))) reason = fallback;
      used.add(words(reason).join(' '));
      return { ...row, reason, quantity: this.quantity };
    });
    const budget = this.budget();
    if (budget !== null) {
      const fits = rows.filter(row => {
        const base = this.cart.restaurant && this.cart.restaurant.id !== row.restaurant.id ? 0 : this.cart.total;
        return base + row.dish.price * row.quantity <= budget;
      });
      if (fits.length) rows = fits;
    }
    rows = filterDislikes(rows, this.state.memory, this.settings.text, this.state.messages.filter(m => m.role === 'user').map(m => m.text));
    this.state.options = rows;
    trimDishes(this.state, this.cart);
    const feedback = this.requestFeedback ?? this.turnSearchFeedback ?? null;
    const missing = request && !rows.some(row => matchesRequestedFood(row, request)) && !alreadySaidUnavailable(feedback, this.replies);
    this.say((missing ? partialSearchReply(feedback, this.settings.profile.city, this.state.language)
      ?? alternativeSearchReply(feedback, this.settings.profile.city, this.state.language, request.name)
      ?? unmatchedCardsReply(request.name, this.settings.profile.city, this.state.language) : null)
      ?? (!request && this.lastSearch.length ? partialSearchReply(this.state.searchFeedback, this.settings.profile.city, this.state.language) : null)
      ?? (!request && (this.lastSearch.length || this.lastAlternatives.length) && !alreadySaidUnavailable(this.state.searchFeedback, this.replies)
        ? alternativeSearchReply(this.state.searchFeedback, this.settings.profile.city, this.state.language, this.settings.text) : null)
      ?? message);
    this.settings.emit({ type: 'options', options: rows }); this.optionsShown = true; this.output = true; this.spoken = true; this.ended = true;
    return { shown: rows.length };
  }
  askUser(input: z.infer<typeof askSchema>): unknown {
    if (this.lastAlternatives.length) throw new AppError('INVALID_INPUT', 'I found some other dishes you can eat.', 'Take a look at those dishes first.');
    if (this.state.clarifyStreak > 0 || this.asked) throw new AppError('INVALID_INPUT', 'I have enough to try a search.', 'Choose from the food options.');
    const parsed = askSchema.parse(input);
    if (this.rejectBlock([parsed.question, ...parsed.choices].join(' '))) {
      this.ended = true; return { asked: false };
    }
    if (this.previewFresh && isConfirmation(parsed.question)) { this.confirm(); this.ended = true; return { asked: false }; }
    const question = this.checked(parsed.question, this.lines.question);
    const choices = parsed.choices.map(choice => this.checked(choice, this.lines.reason));
    this.settings.emit({ type: 'question', question, choices });
    addMessage(this.state, { role: 'assistant', text: question });
    this.output = true; this.spoken = true; this.ended = true; this.asked = true;
    return { asked: true };
  }
  async recoverDisplay(name: string, input: unknown, signal: AbortSignal): Promise<void> {
    if (this.ended || !['show_options', 'ask_user'].includes(name)) return;
    const parsed = name === 'show_options' ? showSchema.safeParse(input) : askSchema.safeParse(input);
    if (!parsed.success) return;
    // Reuse the same lane, schemas, dish checks and question limit as actual tools.
    await this.modelAction(signal, async () => {
      if (name === 'show_options') return this.showOptions(showSchema.parse(parsed.data));
      const question = askSchema.parse(parsed.data);
      if (!await this.recoverUnavailable(question.question)) return this.askUser(question);
    }).catch(error => { if (signal.aborted || !(error instanceof AppError)) throw error; });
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
        return ['track_order', 'cancel_order'].includes(definition.name) && !this.ended ? compactOrder(OrderOut.parse(result)) : result;
      }) });
    }
    if (names.includes('show_options')) output.show_options = dynamicTool({ description: 'Show one to three previously returned dishes; ends this turn. Put the above-card line in message.', inputSchema: showSchema, execute: input => this.modelAction(signal, () => this.showOptions(showSchema.parse(input))) });
    if (names.includes('ask_user')) output.ask_user = dynamicTool({ description: 'Ask one short question only if food signals are missing; ends this turn.', inputSchema: askSchema, execute: input => this.modelAction(signal, async () => {
      const question = askSchema.parse(input);
      if (!await this.recoverUnavailable(question.question)) return this.askUser(question);
      return { asked: false };
    }) });
    if (forgetRequested(this.settings.text)) output.forget_memory = dynamicTool({ description: 'Delete a saved memory by id or all memories. Confirm only after this succeeds.', inputSchema: z.union([z.strictObject({ id: z.uuid() }), z.strictObject({ all: z.literal(true) })]), execute: input => this.modelAction(signal, async () => {
      if (!forgetRequested(this.settings.text) || !this.settings.owner) throw new AppError('FORBIDDEN', 'Ask explicitly to delete a saved memory.', 'Tell me what to forget.');
      await this.settings.guard();
      await forgetMemory(this.settings.profile.userId, z.union([z.strictObject({ id: z.uuid() }), z.strictObject({ all: z.literal(true) })]).parse(input), { state: this.state, owner: this.settings.owner });
      this.memoryDeleted = true;
      this.say({ english: 'I’ve forgotten that memory.', hinglish: 'Maine woh memory mita di hai.', hindi: 'मैंने वह याद मिटा दी है।' }[this.state.language]);
      this.ended = true;
      return { ok: true };
    }) });
    return output;
  }
}
function compactDish(row: SavedDish) {
  return { id: row.dish.id, name: row.dish.name, price: row.dish.price, spice: row.dish.spice_level, rating: row.dish.rating,
    eta: row.eta_minutes, restaurant: { id: row.restaurant.id, name: row.restaurant.name } };
}
export function compactCart(cart: CartOut) {
  return { restaurant: cart.restaurant ? { id: cart.restaurant.id, name: cart.restaurant.name } : null, items: cart.items.map(({ dish, quantity, line_total }) => ({ id: dish.id, name: dish.name, price: dish.price, quantity, line_total })), total: cart.total, eta: cart.eta_minutes };
}

export function compactOrder(order: OrderOut) {
  return { id: order.id, restaurant: order.restaurant, status: order.status, total: order.total, eta: order.eta_minutes, items: order.items };
}
