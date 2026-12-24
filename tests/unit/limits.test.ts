import { expect, it } from 'vitest';
import { readLimits, type OrderRulesInput } from '@/genie/limits';

it.each<[string, OrderRulesInput]>([
  ['no peanuts', { exclude_allergens: ['peanut'] }],
  ['without dairy', { exclude_allergens: ['dairy'] }],
  ["I'm allergic to soy", { exclude_allergens: ['soy'] }],
  ['nut free', { exclude_allergens: ['peanut', 'tree_nut'] }],
  ['moongfali nahi', { exclude_allergens: ['peanut'] }],
  ['avoid groundnuts please', { exclude_allergens: ['peanut'] }],
  ['please exclude milk and eggs', { exclude_allergens: ['dairy', 'egg'] }],
  ['no peanuts or tree nuts', { exclude_allergens: ['peanut', 'tree_nut'] }],
  ['no peanuts, milk or eggs', { exclude_allergens: ['peanut', 'dairy', 'egg'] }],
  ["I'm allergic to peanuts, soy and milk", { exclude_allergens: ['peanut', 'soy', 'dairy'] }],
  ["please don't add peanuts", { exclude_allergens: ['peanut'] }],
  ['do not include dairy', { exclude_allergens: ['dairy'] }],
  ['I have a peanut allergy', { exclude_allergens: ['peanut'] }],
  ['allergic to prawns and wheat', { exclude_allergens: ['shellfish', 'gluten'] }],
  ['dairy-free and gluten free', { exclude_allergens: ['dairy', 'gluten'] }],
  ['peanuts se allergy hai', { exclude_allergens: ['peanut'] }],
  ['bina moongfali ke', { exclude_allergens: ['peanut'] }],
  ['moongfali mat daalna', { exclude_allergens: ['peanut'] }],
  ['moongphali nahi chahiye', { exclude_allergens: ['peanut'] }],
  ['मूंगफली नहीं', { exclude_allergens: ['peanut'] }],
  ['बिना मूंगफली', { exclude_allergens: ['peanut'] }],
  ['मूंगफली से एलर्जी है', { exclude_allergens: ['peanut'] }],
  ['no peanuts, no groundnuts, without nuts', { exclude_allergens: ['peanut', 'tree_nut'] }],
  ['I am vegetarian', { diet: 'veg' }],
  ['pure veg', { diet: 'veg' }],
  ['jain food', { diet: 'jain' }],
  ['vegetarian dinner', { diet: 'veg' }],
  ['non-veg biryani', {}],
  ['I eat non-veg', { diet: 'nonveg' }],
  ['non vegetarian', { diet: 'nonveg' }],
  ['eggetarian food', { diet: 'eggetarian' }],
  ['sirf veg chahiye', { diet: 'veg' }],
  ['main shakahari hoon', { diet: 'veg' }],
  ['शाकाहारी खाना', { diet: 'veg' }],
  ['veg nahi, jain chahiye', { diet: 'jain' }],
  ['under 300', { max_total: 300 }],
  ['₹300 ke andar', { max_total: 300 }],
  ['300 se kam', { max_total: 300 }],
  ['budget 1,200', { max_total: 1200 }],
  ['budget 1,20,000', { max_total: 120000 }],
  ['less than Rs. 500', { max_total: 500 }],
  ['at most 450 rupees', { max_total: 450 }],
  ['up to INR 600', { max_total: 600 }],
  ['maximum budget is 700', { max_total: 700 }],
  ['500 rupaye tak', { max_total: 500 }],
  ['500 se zyada nahi', { max_total: 500 }],
  ['₹1,200 ke andar aur 30 min mein', { max_total: 1200 }],
  ['under 30 minutes and under ₹300', { max_total: 300 }],
  ["I'm vegetarian, no peanuts, under 300", { diet: 'veg', exclude_allergens: ['peanut'], max_total: 300 }],
  ['not allergic to peanuts, but avoid milk', { exclude_allergens: ['dairy'] }],
  ['no peanuts but milk is fine', { exclude_allergens: ['peanut'] }],
  ['no peanuts, but I am not allergic to soy', { exclude_allergens: ['peanut'] }],
])('reads limits from %s', (text, expected) => {
  expect(readLimits(text)).toEqual(expected);
});

it.each([
  'not allergic to peanuts', "I'm not allergic to peanuts", 'no peanut allergy',
  'not allergic to peanuts, soy or milk',
  "I don't have a peanut allergy", 'peanuts se allergy nahi hai',
  'moongfali se allergy nahi', 'मूंगफली से एलर्जी नहीं है',
  'peanut chikki please', 'prawn curry', 'egg fried rice please', 'nutella toast',
  'forget my peanut allergy', 'remove my peanut allergy', 'I am not vegetarian',
  "I'm not a vegetarian", 'I am not pure veg', "I don't want vegetarian food",
  'veg nahi', 'शाकाहारी नहीं', 'is it ok for jains',
  'under 30 minutes', 'in 30 min', 'under 30 mins', 'under 1 hour',
  'under 30 seconds', 'under 300kk',
  '30 minutes se kam', '30 min ke andar', 'budget under 30 minutes',
  'under -300', 'under 300.50', 'under 1,20', 'budget 99999999999999999999',
  '',
])('does not invent a limit from %s', (text) => {
  expect(readLimits(text)).toEqual({});
});

it('keeps explicit restrictions when nearby words deny a different restriction', () => {
  expect(readLimits('no peanuts and vegetarian food')).toEqual({ diet: 'veg', exclude_allergens: ['peanut'] });
  expect(readLimits('not vegetarian but jain')).toEqual({ diet: 'jain' });
});

it('uses the later explicit budget and leaves time out of the budget', () => {
  expect(readLimits('under 300, actually budget 450, in 20 minutes')).toEqual({ max_total: 450 });
  expect(readLimits('under 300 in 30 min')).toEqual({ max_total: 300 });
});

it.each<[string, OrderRulesInput]>([
  ["I can't eat dairy", { exclude_allergens: ['dairy'] }],
  ['I cannot have peanuts', { exclude_allergens: ['peanut'] }],
  ["I don't eat egg", { exclude_allergens: ['egg'] }],
  ['doodh nahi chahiye', { exclude_allergens: ['dairy'] }],
  ['दूध नहीं चाहिए', { exclude_allergens: ['dairy'] }],
  ['anda nahi', { exclude_allergens: ['egg'] }],
  ['ande nahi chahiye', { exclude_allergens: ['egg'] }],
  ['अंडा नहीं', { exclude_allergens: ['egg'] }],
  ['no jhinga', { exclude_allergens: ['shellfish'] }],
  ['machli nahi', { exclude_allergens: ['fish'] }],
  ['मछली नहीं', { exclude_allergens: ['fish'] }],
  ['peanut khana mana hai', { exclude_allergens: ['peanut'] }],
  ['I cannot eat dairy or peanuts', { exclude_allergens: ['dairy', 'peanut'] }],
])('review group 1: reads an exclusion from %s', (text, expected) => {
  expect(readLimits(text)).toEqual(expected);
});

it.each([
  'I am no longer allergic to peanuts',
  'I am no longer allergic to peanuts, soy or milk',
])('review group 2: ignores a denied allergy in %s', (text) => {
  expect(readLimits(text)).toEqual({});
});

it.each<[string, OrderRulesInput]>([
  ['300 rupees max', { max_total: 300 }],
  ['upto 500', { max_total: 500 }],
  ['keep it under 2k', { max_total: 2000 }],
  ['2.5k tak', { max_total: 2500 }],
  ['under 300k', { max_total: 300000 }],
  ['between 200 and 300', { max_total: 300 }],
  ['300 se zyada nahi', { max_total: 300 }],
  ['not under 300', {}],
  ['above 300', {}],
  ['upto 30 minutes', {}],
  ['between 20 and 30 minutes', {}],
  ['30 min max', {}],
  ['2.5k minutes tak', {}],
  ['under 2k in 30 min', { max_total: 2000 }],
  ['under 2.0001k', {}],
  ['not under 300, budget 500', { max_total: 500 }],
])('review group 3: distinguishes a budget from time or negation in %s', (text, expected) => {
  expect(readLimits(text)).toEqual(expected);
});

it.each<[string, OrderRulesInput]>([
  ['no meat please', { diet: 'eggetarian' }],
  ["I don't eat meat", { diet: 'eggetarian' }],
  ['sirf veg', { diet: 'veg' }],
  ["I'm vegetarian", { diet: 'veg' }],
  ['my friend is vegetarian', {}],
  ['my friend is vegetarian but I am jain', { diet: 'jain' }],
  ['veg biryani under 250', { max_total: 250 }],
  ['veg hakka noodles', {}],
  ['veg thali', {}],
  ['one veg biryani and one chicken roll', {}],
  ['a vegetarian dinner without dairy under 350', { diet: 'veg', exclude_allergens: ['dairy'], max_total: 350 }],
  ['jain food, gluten free', { diet: 'jain', exclude_allergens: ['gluten'] }],
  ['get me a light jain lunch', { diet: 'jain' }],
  ['no peanuts and vegetarian food', { diet: 'veg', exclude_allergens: ['peanut'] }],
])('review group 4: reads only an order-wide diet in %s', (text, expected) => {
  expect(readLimits(text)).toEqual(expected);
});

it.each<[string, OrderRulesInput]>([
  ['lactose intolerant hoon', { exclude_allergens: ['dairy'] }],
  ['gluten intolerant', { exclude_allergens: ['gluten'] }],
  ['I am not lactose intolerant', {}],
  ['I want veg', { diet: 'veg' }],
  ['kuch veg dikhao', { diet: 'veg' }],
  ['vegetarian options?', { diet: 'veg' }],
  ['veg biryani', {}],
  ['I want veg biryani', {}],
  ['spend no more than 450', { max_total: 450 }],
  ['not more than 450', { max_total: 450 }],
  ['not more than 30 minutes', {}],
  ['2 dosa under 200 each', {}],
  ['under 200 per plate', {}],
  ['under ₹200 per dish', {}],
  ['under 30 minutes each', {}],
  ['2 dosa under 200 each, budget 500', { max_total: 500 }],
])('second review: reads only stated order limits in %s', (text, expected) => {
  expect(readLimits(text)).toEqual(expected);
});
