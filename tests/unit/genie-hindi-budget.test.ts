import { expect, it } from 'vitest';
import { readLimits, readPrices } from '@/genie/limits';
import { basicParse } from '@/genie/basic-parse';
import { readFoodQuery } from '@/genie/food-names';
import { requestedFood } from '@/genie/search-evidence';
import { requestedSearchName } from '@/genie/search-reply';
import { readAnswer } from '@/genie/confirm';

const amounts = ['३००', '₹300', '300', 'तीन सौ'];
const endings = ['रुपये के अंदर', 'रुपये से कम', 'रुपये तक', 'से ज़्यादा नहीं', 'से ज्यादा नहीं', 'से ज़्यादा नहीं'];
const budgets = amounts.flatMap(amount => endings.map(ending => `${amount} ${ending}`));

it.each([...budgets, '₹300 के अंदर'])('reads the Hindi limit and keeps it out of the food query: %s', budget => {
  const text = `मुझे कुछ तीखा खाना है ${budget}।`;
  expect(readLimits(text)).toEqual({ max_total: 300 });
  expect(readPrices(text)).toEqual({ max_total: 300 });
  expect(basicParse(text)).toEqual({ intent: 'search', min_spice: 3, max_price: 300 });
  expect(readFoodQuery(text)).toBeUndefined();
  expect(requestedFood(text)).toBeNull();
  expect(requestedSearchName(text)).toBeNull();
  expect(basicParse(`${budget} मुझे कुछ तीखा खाना है।`)).toEqual({ intent: 'search', min_spice: 3, max_price: 300 });
  expect(basicParse(`मुझे sushi चाहिए ${budget}।`).query).toBe('sushi');
});

it.each(['३०० रुपये से कमतर', '३०० रुपये तकलीफ', '३०० से ज्यादातर नहीं', '३० मिनट के अंदर'])('does not find a budget inside another word or time: %s', text => {
  expect(readLimits(text).max_total).toBeUndefined();
});

it('uses the latest Hindi budget alongside English and Hinglish budgets', () => {
  expect(readLimits('under 200, ३०० रुपये तक')).toEqual({ max_total: 300 });
  expect(readLimits('३०० रुपये तक, 400 rupaye tak')).toEqual({ max_total: 400 });
});

it.each(['२ प्लेट डोसा', '২ प्लेट डोसा', '𝟚 प्लेट डोसा', '２ प्लेट डोसा'])('reads a quantity before cleaning the query: %s', text => {
  expect(basicParse(text)).toEqual({ intent: 'search', quantity: 2, query: 'डोसा' });
});

it.each([['नहीं', 'no'], ['हाँ', 'yes']] as const)('keeps the answer %s unchanged', (text, answer) => {
  expect(readAnswer(text)).toBe(answer);
});


it.each(['रुपये', 'रुपए', 'रूपये', 'रूपए', 'रुपया', 'रु.', 'रु'])('reads %s as currency rather than a quantity or dish', unit => {
  for (const ending of ['के अंदर', 'के अन्दर', 'से कम', 'तक', 'से ज़्यादा नहीं', 'से ज्यादा नहीं', 'से ज़्यादा नहीं']) {
    const budget = `300 ${unit} ${ending}`;
    expect(readLimits(budget)).toEqual({ max_total: 300 });
    expect(readPrices(budget)).toEqual({ max_total: 300 });
    expect(basicParse(budget)).toEqual({ intent: 'search', max_price: 300 });
    expect(basicParse(`${budget} मुझे sushi चाहिए।`)).toEqual({ intent: 'search', query: 'sushi', max_price: 300 });
    expect(readFoodQuery(`मुझे कुछ तीखा खाना है ${budget}।`)).toBeUndefined();
  }
});
