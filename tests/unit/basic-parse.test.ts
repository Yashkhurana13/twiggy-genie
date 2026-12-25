import { describe, expect, it } from 'vitest';
import intents from '../../data/intents.json';
import { basicParse, type BasicRequest } from '@/genie/basic-parse';

it.each([
  ['do plate biryani chahiye', 2], ['three dosas', 3], ['दो प्लेट डोसा', 2],
  ['biryani for 4 people', undefined], ['for four people', undefined], ['4 people want biryani', undefined],
  ['2.5 plates', undefined], ['-2 plates', undefined],
] as const)('reads portions, not people, in %s', (text, quantity) => {
  expect(basicParse(text).quantity).toBe(quantity);
});

// Literal expectations keep every distinct dataset request covered, including repeats.
const examples: [string, BasicRequest][] = [
  ['order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
    { intent: 'search', min_spice: 3, max_price: 300, max_eta_minutes: 30 }],
  ['get me a light jain lunch', { intent: 'search', query: 'light lunch' }],
  ['I want prawn curry', { intent: 'search', query: 'prawn curry' }],
  ['something nice', { intent: 'clarify' }],
  ['order 10 paneer biryanis for the office', { intent: 'search', query: 'paneer biryanis', quantity: 10 }],
  ['order from Spice House 7, whatever they recommend', { intent: 'search', query: 'spice house 7', choice: 'any' }],
  ['a vegetarian dinner without dairy under 350', { intent: 'search', query: 'dinner', max_price: 350 }],
  ['chicken biryani for two', { intent: 'search', query: 'chicken biryani', cuisine: 'Biryani', quantity: 2 }],
  ['jain food, gluten free', { intent: 'search' }],
  ['chinese food, I am allergic to soy', { intent: 'search', cuisine: 'Chinese' }],
  ['make it two', { intent: 'change_cart', quantity: 2 }],
  ['egg fried rice please', { intent: 'search', query: 'egg fried rice' }],
  ['a dessert under 150', { intent: 'search', query: 'dessert', max_price: 150 }],
];

describe('Basic mode dataset requests', () => {
  it('has an expectation for all 40 requests and every distinct text', () => {
    expect(intents).toHaveLength(40);
    expect(new Set(examples.map(([text]) => text))).toEqual(new Set(intents.map(({ text }) => text)));
  });

  it.each(examples)('parses %s', (text, expected) => {
    expect(basicParse(text)).toEqual(expected);
  });

  it.each(intents)('handles dataset intent $id', ({ text }) => {
    const example = examples.find(([input]) => input === text);
    expect(example).toBeDefined();
    expect(basicParse(text)).toEqual(example![1]);
  });
});

it.each<[string, BasicRequest]>([
  ['the second one', { intent: 'choose', choice: 2 }],
  ['the cheaper one', { intent: 'choose', choice: 'cheapest' }],
  ['the fastest one', { intent: 'choose', choice: 'fastest' }],
  ['you choose', { intent: 'search', choice: 'any' }],
  ['track my order', { intent: 'track' }],
  ['cancel my order', { intent: 'cancel' }],
  ['show my cart', { intent: 'view_cart' }],
  ['not spicy, north indian food under 400 in 20 min',
    { intent: 'search', cuisine: 'North Indian', max_spice: 1, max_price: 400, max_eta_minutes: 20 }],
  ['very spicy food', { intent: 'search', min_spice: 4 }],
  ['2 dosas please', { intent: 'search', quantity: 2, query: 'dosas' }],
  ['under 30 minutes', { intent: 'search', max_eta_minutes: 30 }],
  ['30 min ke andar', { intent: 'search', max_eta_minutes: 30 }],
  ['in 30 min', { intent: 'search', max_eta_minutes: 30 }],
  ['300 se kam', { intent: 'search', max_price: 300 }],
  ['500 rupaye tak', { intent: 'search', max_price: 500 }],
  ['I am vegetarian', { intent: 'search' }],
  ["I'm allergic to soy", { intent: 'search' }],
  ['bina moongfali ke', { intent: 'search' }],
  ['शाकाहारी खाना, मूंगफली नहीं', { intent: 'search' }],
  ['hello', { intent: 'chat' }],
  ['', { intent: 'clarify' }],
])('parses common follow-up or search %s', (text, expected) => {
  expect(basicParse(text)).toEqual(expected);
});

it.each<[string, BasicRequest]>([
  ['2 plate chicken biryani', { intent: 'search', quantity: 2, query: 'chicken biryani', cuisine: 'Biryani' }],
  ['teekha kuch', { intent: 'search', min_spice: 3 }],
  ['kuch meetha', { intent: 'search', cuisine: 'Desserts' }],
  ['sasta wala', { intent: 'choose', choice: 'cheapest' }],
  ['veg biryani under 250', { intent: 'search', query: 'veg biryani', cuisine: 'Biryani', max_price: 250 }],
  ['2.5k tak', { intent: 'search', max_price: 2500 }],
  ['the cheaper one', { intent: 'choose', choice: 'cheapest' }],
  ['make it two', { intent: 'change_cart', quantity: 2 }],
])('review group 7: parses %s', (text, expected) => {
  expect(basicParse(text)).toEqual(expected);
});

it.each<[string, BasicRequest]>([
  ['2 dosa under 200 each', { intent: 'search', quantity: 2, query: 'dosa', max_price: 200 }],
  ['under 200 per plate', { intent: 'search', max_price: 200 }],
  ['under ₹200 per dish', { intent: 'search', max_price: 200 }],
  ['2 dosa under 200 each, budget 500', { intent: 'search', quantity: 2, query: 'dosa', max_price: 200 }],
  ['remove the dosa', { intent: 'change_cart', quantity: 0, query: 'dosa' }],
  ['add one more', { intent: 'change_cart', quantity_delta: 1 }],
  ['make it two', { intent: 'change_cart', quantity: 2 }],
  ['thanks', { intent: 'chat' }],
  ['hi', { intent: 'chat' }],
  ['hello', { intent: 'chat' }],
  ['hello, order dosa', { intent: 'search', query: 'dosa' }],
  ['swap the paneer for something less spicy', { intent: 'change_cart', replace_query: 'paneer', max_spice: 2 }],
])('second review: parses price scope, cart changes or chat in %s', (text, expected) => {
  expect(basicParse(text)).toEqual(expected);
});
