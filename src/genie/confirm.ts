import { sanitiseMessage } from './sanitise';

const affirmations = [
  'yes', 'yep', 'yup', 'yeah', 'haan', 'ha', 'han', 'haanji', 'ok', 'okay', 'sure',
  'confirm', 'done', 'perfect', 'bilkul', 'chalega', 'theek hai', 'thik hai',
  'go ahead', 'kar do', 'order kar do', 'do it', "let's do it", 'place it',
  'place the order', 'order it', 'please do', 'yes order', '👍',
  'confirm order', 'confirm the order', 'confirm it', 'place my order', 'place order',
  'yes please order', 'go ahead and order', 'order karo', 'confirm karo',
  'order place kar do', 'order confirm kar do', 'book it',
  'हाँ', 'हां', 'ठीक है', 'बिल्कुल', 'बिलकुल', 'कर दो', 'ऑर्डर कर दो',
  'ऑर्डर करो', 'कन्फर्म करो', 'कन्फर्म कर दो',
].map((phrase) => phrase.split(' '));
const refusals = [
  'no', 'no thank you', 'nahi', 'nahin', 'cancel', 'mat karo', 'rehne do', 'not now',
  "don't order", 'do not order',
  'dont order', "don't", 'stop', 'mat order karo', 'cancel it', 'nope',
  'wait', 'hold on', 'ruko', 'nahi chahiye', "don't order it", 'do not order it',
  'नहीं', 'मत करो', 'रहने दो',
  'रुको',
].map((phrase) => phrase.split(' '));
const fillers = new Set(['please', 'bhai', 'yaar', 'ji', 'thanks', 'जी']);

function hasOnlyPhrases(input: string[], phrases: string[][]): boolean {
  // A reachable position records whether at least one real phrase was consumed.
  const reached: (boolean | undefined)[] = [false];
  for (let index = 0; index < input.length; index++) {
    const hasPhrase = reached[index];
    if (hasPhrase === undefined) continue;
    if (fillers.has(input[index])) reached[index + 1] = reached[index + 1] || hasPhrase;
    for (const phrase of phrases) {
      if (phrase.every((word, offset) => input[index + offset] === word)) {
        reached[index + phrase.length] = true;
      }
    }
  }
  return reached[input.length] === true;
}

export function readAnswer(text: string): 'yes' | 'no' | 'other' {
  if (/[\r\n\v\f\u0085\u2028\u2029?？؟﹖]|\p{N}/u.test(text)) return 'other';
  const answer = sanitiseMessage(text).toLowerCase().replace(/[.!]+$/, '');
  if (!/^[\p{L}\p{M}\s,'’👍]*$/u.test(answer)) return 'other';
  const input = answer.replaceAll('’', "'").replaceAll(',', ' ').trim().split(/\s+/);
  if (hasOnlyPhrases(input, affirmations)) return 'yes';
  if (hasOnlyPhrases(input, refusals)) return 'no';
  return 'other';
}
