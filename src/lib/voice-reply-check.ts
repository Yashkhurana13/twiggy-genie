import { normaliseDigits } from '@/genie/sanitise';

type Token = { value: string; spelling?: string; kind: 'word' | 'protected' | 'money' | 'number'; devanagari: boolean; partial?: boolean; pending?: 'digits' | 'words'; numberText?: string; digits?: boolean };
export type ReplyCheck = 'allow' | 'hold' | 'violation';

const small = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const numeric = new Map<string, number>([...small.map((word, i) => [word, i] as const), ...tens.map((word, i) => [word, (i + 2) * 10] as const)]);
// Hindi's numbers below 100 are individual words, not compositional tens + units.
const hindi = [
  'shunya|शून्य', 'ek|एक', 'do|दो', 'teen|tin|तीन', 'chaar|char|चार', 'paanch|panch|पाँच|पांच', 'chhah|chhe|cheh|छह|छः', 'saat|sat|सात', 'aath|ath|आठ', 'nau|नौ',
  'das|दस', 'gyarah|gyaarah|ग्यारह', 'barah|baarah|बारह', 'terah|तेरह', 'chaudah|चौदह', 'pandrah|पंद्रह|पन्द्रह', 'solah|सोलह', 'satrah|सत्रह', 'atharah|अठारह', 'unnis|unnees|उन्नीस',
  'bees|bis|बीस', 'ikkis|ikkees|इक्कीस', 'bais|baais|बाईस', 'teis|तेईस', 'chaubis|chaubees|चौबीस', 'pachis|pachchis|पच्चीस', 'chhabbis|chhabbees|छब्बीस', 'sattais|सत्ताईस', 'atthais|अट्ठाईस', 'untis|untees|उनतीस',
  'tees|tis|तीस', 'ikattis|ikattees|इकतीस', 'battis|battees|बत्तीस', 'taintis|taintees|तैंतीस', 'chauntis|chauntees|चौंतीस', 'paintis|paintees|पैंतीस', 'chhattis|chhattees|छत्तीस', 'saintis|saintees|सैंतीस', 'adthis|adtees|अड़तीस', 'untalis|उनतालीस',
  'chalis|chaalis|चालीस', 'iktalis|इकतालीस', 'bayalis|bayaalis|बयालीस', 'taintalis|तैंतालीस', 'chawalis|chauvalis|चवालीस', 'paintalis|पैंतालीस', 'chhiyalis|छियालीस', 'saintalis|सैंतालीस', 'adtalis|अड़तालीस', 'unchas|उनचास',
  'pachas|pachaas|पचास', 'ikyavan|ikyawan|इक्यावन', 'bavan|bawan|बावन', 'tirpan|तिरेपन|तिरपन', 'chauvan|chauwan|चौवन', 'pachpan|पचपन', 'chhappan|छप्पन', 'sattavan|sattawan|सत्तावन', 'atthavan|atthawan|अट्ठावन', 'unsath|उनसठ',
  'saath|sath|साठ', 'iksath|इकसठ', 'basath|baasath|बासठ', 'tirsath|तिरसठ', 'chaunsath|चौंसठ', 'painsath|पैंसठ', 'chhiyasath|छियासठ', 'sarsath|sadsath|सड़सठ', 'arsath|adsath|अड़सठ', 'unhattar|उनहत्तर',
  'sattar|सत्तर', 'ikhattar|इकहत्तर', 'bahattar|बहत्तर', 'tihattar|तिहत्तर', 'chauhattar|चौहत्तर', 'pachhattar|पचहत्तर', 'chhihattar|छिहत्तर', 'satahattar|satattar|सतहत्तर', 'athhattar|athattar|अठहत्तर', 'unasi|unaasi|उनासी',
  'assi|अस्सी', 'ikyasi|इक्यासी', 'bayasi|bayaasi|बयासी', 'tirasi|tiraasi|तिरासी', 'chaurasi|chauraasi|चौरासी', 'pachasi|pachaasi|पचासी', 'chhiyasi|छियासी', 'sattasi|sattaasi|सत्तासी', 'atthasi|atthaasi|अट्ठासी', 'navasi|navaasi|नवासी',
  'nabbe|नब्बे', 'ikyanve|ikyaanve|इक्यानवे', 'baanve|banve|बानवे', 'tiranve|तिरानवे', 'chauranve|चौरानवे', 'pachanve|पचानवे', 'chhiyanve|छियानवे', 'sattanve|सत्तानवे', 'atthanve|अट्ठानवे', 'ninyanve|निन्यानवे',
];
hindi.forEach((aliases, value) => aliases.split('|').forEach(word => numeric.set(word, value)));
// Google's English transcription can use Devanagari phonetic spellings.
const englishHindi = [
  'ज़ीरो|जीरो', 'वन|वन्', 'टू|टु', 'थ्री', 'फोर|फ़ोर', 'फाइव|फ़ाइव', 'सिक्स', 'सेवन', 'एट|एइट', 'नाइन',
  'टेन', 'इलेवन|इलेवेन', 'ट्वेल्व', 'थर्टीन', 'फोर्टीन|फ़ोर्टीन', 'फिफ्टीन|फ़िफ़्टीन', 'सिक्सटीन', 'सेवेंटीन|सेवन्टीन', 'एटीन|एइटीन', 'नाइनटीन',
  'ट्वेंटी|ट्वेन्टी', 'थर्टी', 'फोर्टी|फ़ोर्टी', 'फिफ्टी|फ़िफ़्टी', 'सिक्स्टी', 'सेवेंटी|सेवन्टी', 'एटी|एइटी', 'नाइंटी|नाइन्टी',
];
const englishNumbers = new Map<string, string>();
englishHindi.forEach((names, i) => names.split('|').forEach(name => englishNumbers.set(name.normalize('NFC'), i < 20 ? small[i] : tens[i - 20])));
for (const name of ['हंड्रेड', 'हन्ड्रेड', 'हंडरेड']) englishNumbers.set(name, 'hundred');
for (const name of ['थाउज़ेंड', 'थाउजेंड', 'थाउज़न्ड', 'थाउजन्ड', 'थाउजैंड', 'थाउज़ैंड']) englishNumbers.set(name.normalize('NFC'), 'thousand');
for (const [name, english] of englishNumbers) if (numeric.has(english)) numeric.set(name, numeric.get(english)!);
const scales = new Map([['hundred', 100], ['sau', 100], ['सौ', 100], ['thousand', 1000], ['hazaar', 1000], ['hazar', 1000], ['हजार', 1000], ['हज़ार', 1000]]);
for (const [name, english] of englishNumbers) if (scales.has(english)) scales.set(name, scales.get(english)!);
const money = new Set([...scales.keys(), ...('dedh डेढ़ डेढ dhai ढाई sawa sava सवा paune pauna पौने पौना saadhe sadhe साढ़े साढे aadha adha आधा half quarter lakh lac लाख crore करोड़ करोड million मिलियन billion बिलियन अरब '
  + 'point दशमलव बिंदु minus माइनस ऋण percent प्रतिशत फीसदी फ़ीसदी % dollar dollars usd डॉलर euro euros eur यूरो pound pounds gbp पाउंड पाउण्ड paisa paise पैसा पैसे cent cents सेंट सेंट्स $ € £').split(' ')]);
const currencies = new Set(['₹', 'rupee', 'rupees', 'rupaye', 'rupay', 'रुपये', 'रुपए', 'रुपया']);
const canonical = new Map<string, string>();
function aliases(value: string, words: string) { for (const word of words.split(' ')) canonical.set(word, value); }
aliases('not', "not nahi nahin नहीं नही n't");
aliases('no', 'no na न ना');
aliases('never', 'never');
aliases('mat', 'mat मत');
// Status forms used in genie/reply-claims, confirm-gate, questions and basic-mode.
aliases('placed', 'placed प्लेस्ड');
aliases('confirmed', 'confirmed कन्फर्म्ड');
aliases('cancelled', 'cancelled canceled रद्द radd');
aliases('delivered', 'delivered डिलीवर्ड');
aliases('ordered', 'ordered ऑर्डर्ड');
aliases('confirm', 'confirm कन्फर्म पुष्टि pushti');
aliases('cancel', 'cancel कैंसिल कैंसल');
aliases('deliver', 'deliver डिलीवर');
aliases('book', 'book बुक');
aliases('booked', 'booked बुक्ड');
aliases('arrived', 'arrived');
aliases('pahunch', 'pahunch पहुंच पहुँच');
aliases('rok', 'rok रोक');
aliases('pakka', 'pakka पक्का');
aliases('kiya', 'kiya किया');
aliases('diya', 'diya दिया');
aliases('gaya', 'gaya गया');
aliases('gayi', 'gayi gayi गई गयी');
aliases('chuka', 'chuka चुका');
aliases('chuki', 'chuki चुकी');
aliases('di', 'di दी');
const transliterations = new Map([['कर', 'kar'], ['कुल', 'kul'], ['ऑर्डर', 'order'], ['हो', 'ho'], ['ऑप्शन', 'option']]);
const minutes = new Set('min mins minute minutes मिनट मिनट्स मिनिट मिनिट्स मिन्ट'.split(' '));
function ordinaryWord(word: string) {
  if (minutes.has(word)) return 'minute';
  const singular = word.replace(/(?:s|्स)$/u, '');
  const value = (singular.match(/\p{L}/gu)?.length ?? 0) >= 4 ? singular : word;
  return transliterations.get(value) ?? value;
}

const consonants: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', ळ: 'l', व: 'v', श: 'sh', ष: 'sh', स: 's', ह: 'h',
};
const vowels: Record<string, string> = {
  अ: 'a', आ: 'a', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u', ऋ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o',
  'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e', '्': '',
};
function romanise(word: string) {
  return word.normalize('NFD').replace(/[\p{Script=Devanagari}\p{M}]+/gu, part => part
    .replace(/([क-हळ])़?([ािीुूृेैोौॉॅ्]?)/gu, (_match, letter: string, vowel: string) => consonants[letter] + (vowels[vowel] ?? 'a'))
    .replace(/[\p{Script=Devanagari}\p{M}]/gu, letter => vowels[letter] ?? ''));
}
function skeleton(word: string) {
  return romanise(word).replace(/ph/g, 'f').replace(/sh/g, 's').replace(/[vw]/g, 'v').replace(/z/g, 'j').replace(/[cq]/g, 'k').replace(/r/g, 'd')
    .replace(/([b-df-hj-np-tv-z])h+/g, '$1').replace(/(?:ein|ain)$/g, '')
    .replace(/[aeiou]/g, '').replace(/(.)\1+/g, '$1').replace(/[nm](?=[b-df-hj-np-tv-z])/g, '');
}
function sounds(a: string, b: string) {
  const left = skeleton(a), right = skeleton(b);
  return left === right || left.length >= 4 && right.length >= 4 && near(left, right);
}
function differentScripts(a: Token, b: Token) {
  return a.devanagari !== b.devanagari || /\p{Script=Latin}/u.test(a.value) !== /\p{Script=Latin}/u.test(b.value);
}
function short(token: Token, other?: Token) {
  return token.kind === 'word' && token.value !== 'minute' && ([...(token.spelling ?? token.value)].length <= 4
    || other && differentScripts(token, other) && skeleton(token.value).length <= 1);
}
const numberVocabulary = [...numeric.keys(), ...scales.keys()].sort((a, b) => b.length - a.length);
/** Split only when the entire word consists of number words (or a final streaming fragment). */
function splitNumber(word: string, partial = false): string[] | undefined {
  if (numeric.has(word) || scales.has(word)) return [word];
  for (const head of numberVocabulary) if (word.startsWith(head)) {
    const tail = word.slice(head.length);
    const rest = splitNumber(tail, partial);
    if (rest) return [head, ...rest];
    if (partial && tail && (small.includes(englishNumbers.get(head) ?? head) || tens.includes(englishNumbers.get(head) ?? head) || scales.has(head))
      && numberVocabulary.some(value => value.startsWith(tail))) return [head, tail];
  }
}

function near(a: string, b: string) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; }
    else {
      if (++edits > 1) return false;
      if (a.length >= b.length) i++;
      if (b.length >= a.length) j++;
    }
  }
  return edits + a.length - i + b.length - j <= 1;
}
function under100(values: string[]): number | undefined {
  if (values.length === 1) return numeric.get(values[0]);
  const first = numeric.get(values[0]), last = numeric.get(values[1]);
  if (values.length === 2 && tens.includes(englishNumbers.get(values[0]) ?? values[0]) && small.includes(englishNumbers.get(values[1]) ?? values[1]) && first !== undefined && last !== undefined && last > 0 && last < 10) return first + last;
}
function under1000(values: string[]): number | undefined {
  const at = values.findIndex(word => scales.get(word) === 100);
  if (at >= 0) {
    const count = at === 1 && values[0] === 'a' ? 1 : under100(values.slice(0, at));
    const tail = values.slice(at + 1);
    if (tail[0] === 'and') tail.shift();
    const remainder = tail.length ? under100(tail) : 0;
    if (count !== undefined && count > 0 && count < 10 && remainder !== undefined) return count * 100 + remainder;
    return;
  }
  const ordinary = under100(values);
  if (ordinary !== undefined) return ordinary;
  // Spoken prices often use "one thirty eight" for 138.
  const count = numeric.get(values[0]), tail = under100(values.slice(1));
  if (small.includes(englishNumbers.get(values[0]) ?? values[0]) && values.slice(1).every(word => small.includes(englishNumbers.get(word) ?? word) || tens.includes(englishNumbers.get(word) ?? word))
    && count !== undefined && count > 0 && count < 10 && tail !== undefined && tail >= 20) return count * 100 + tail;
}
function numberWords(values: string[]): number | undefined {
  const at = values.findIndex(word => scales.get(word) === 1000);
  if (at < 0) return under1000(values);
  const count = at === 1 && values[0] === 'a' ? 1 : under100(values.slice(0, at));
  const tail = values.slice(at + 1);
  if (tail[0] === 'and') tail.shift();
  const remainder = tail.length ? under1000(tail) : 0;
  if (count !== undefined && count > 0 && count < 100 && remainder !== undefined) return count * 1000 + remainder;
}
/** Match a joined word against consecutive reply tokens, so phonetic choices
 * cannot skip or swallow a protected neighbour. */
function splitNeighbours(word: string, expected: Token[], partial: boolean, allowWhole = false): string[] | undefined {
  const strict = (text: string) => numeric.has(text) || canonical.has(text) || money.has(text) || currencies.has(text);
  const protectedPrefix = (text: string) => [...numeric.keys(), ...canonical.keys()].some(name => text.startsWith(name));
  type Split = { parts: string[]; end: number };
  let best: Split | undefined, consumed = 0;
  for (let start = 0; start < expected.length; start++) {
    const memo = new Map<string, Split | undefined>();
    const visit = (at: number, index: number): Split | undefined => {
      if (at === word.length) return { parts: [], end: index };
      const key = `${at}:${index}`;
      if (memo.has(key)) return memo.get(key);
      const token = expected[index];
      let result: Split | undefined;
      const append = (part: string, next: number) => {
        const rest = visit(at + part.length, next);
        if (rest && (!result || rest.end > result.end)) result = { parts: [part, ...rest.parts], end: rest.end };
      };
      for (const currency of currencies) if (word.startsWith(currency, at)) append(currency, index);
      if (token) for (let end = word.length; end > at; end--) {
        if (!allowWhole && at === 0 && end === word.length) continue;
        const part = word.slice(at, end), last = partial && end === word.length;
        let matches = token.kind === 'protected' && canonical.get(part) === token.value;
        if (token.kind === 'word' && !strict(part)) {
          matches = ordinaryWord(part) === token.value || !protectedPrefix(part) && (near(token.value, ordinaryWord(part)) || sounds(token.value, part));
          if (last) matches ||= !!token.spelling?.startsWith(part) || !protectedPrefix(part) && skeleton(token.value).startsWith(skeleton(part));
        }
        if (token.kind === 'protected' && last) matches ||= [...canonical].some(([name, value]) => value === token.value && name.startsWith(part));
        if (token.kind === 'number') {
          const parsed = tokenize(part, !last);
          matches = parsed?.length === 1 && parsed[0].kind === 'number' && (parsed[0].value === token.value
            || last && numberOnTrack(token.value, parsed[0]));
        }
        if (matches) append(part, index + 1);
      }
      memo.set(key, result); return result;
    };
    const result = visit(0, start);
    if (result && (allowWhole || result.parts.length > 1) && result.end - start > consumed) { best = result; consumed = result.end - start; }
  }
  return best?.parts;
}

/** Restore boundaries using the other reading's vocabulary, never correcting a
 * number, negation, status, or non-rupee money modifier. Alignment still checks
 * the resulting parts in order. Keep the original spelling of ordinary slips. */
function spaceJoined(input: string, reference: string, complete: boolean, tolerant = false): string {
  const normalise = (text: string) => normaliseDigits(text.toLowerCase().normalize('NFC'))
    .replace(/\b([a-z]+)n['’]t/g, (_match, stem: string) => `${stem === 'ca' ? 'can' : stem === 'wo' ? 'will' : stem} not`);
  const text = normalise(input), other = normalise(reference);
  const neighbours = tolerant ? tokenize(other, true) : undefined;
  const words = new Set(other.match(/\p{L}[\p{L}\p{M}]*/gu) ?? []);
  // A boundary can move across both sides: `cart meinhai` / `cartmein hai`.
  // Add only a shared remainder, never an arbitrary suffix like `th` or `k`.
  const inputWords = new Set(text.match(/\p{L}[\p{L}\p{M}]*/gu) ?? []);
  const remainders = (left: Set<string>, right: Set<string>) => {
    const result = new Set<string>();
    const candidates = new Set(left);
    for (const word of candidates) for (const other of right) {
      if (other.length < 2 || word.length - other.length < 2 || money.has(other)) continue;
      if (word.startsWith(other)) { const rest = word.slice(other.length); result.add(rest); candidates.add(rest); }
      if (word.endsWith(other)) { const rest = word.slice(0, -other.length); result.add(rest); candidates.add(rest); }
    }
    return result;
  };
  const boundaries = [...numeric.keys(), ...scales.keys(), ...canonical.keys(), ...currencies];
  const fromInput = remainders(inputWords, new Set([...words, ...boundaries]));
  const fromOther = remainders(words, new Set([...inputWords, ...boundaries]));
  for (const part of fromInput) if (fromOther.has(part)) words.add(part);
  const vocabulary = [...new Set([...words, ...numeric.keys(), ...scales.keys(), ...canonical.keys(), ...currencies, ...transliterations.values(), ...minutes, 'a', 'and'])]
    .filter(word => !money.has(word) || scales.has(word)).sort((a, b) => b.length - a.length);
  const strict = (word: string) => numeric.has(word) || scales.has(word) || canonical.has(word) || currencies.has(word) || money.has(word);
  const split = (word: string, partial: boolean, articleAfter: boolean): string[] | undefined => {
    const memo = new Map<number, string[] | undefined>();
    const visit = (at: number): string[] | undefined => {
      if (at === word.length) return [];
      if (memo.has(at)) return memo.get(at);
      const tail = word.slice(at);
      for (const name of vocabulary) if (tail.startsWith(name)) {
        if (name === 'a' && !(at + 1 === word.length && articleAfter) && ![...scales.keys()].some(scale => word.slice(at + 1).startsWith(scale))) continue;
        const rest = visit(at + name.length);
        if (rest) return [name, ...rest];
      }
      if (partial && vocabulary.some(name => name.startsWith(tail))) return [tail];
      memo.set(at, undefined); return;
    };
    return visit(0);
  };
  return text.replace(/\p{L}[\p{L}\p{M}]*/gu, (word, at: number) => {
    const partial = !complete && at + word.length === text.length;
    const pronunciation = (value: string) => romanise(value).replace(/(.)\1+/gu, '$1').replace(/a$/, '');
    if ([...words].some(name => !strict(name) && /\p{Script=Devanagari}/u.test(name) !== /\p{Script=Devanagari}/u.test(word) && pronunciation(name) === pronunciation(word))) return word;
    if (strict(word) || words.has(word) || partial && vocabulary.some(name => name.startsWith(word))) return word;
    const ordinary = [...words].filter(name => !strict(name));
    const whole = ordinary.some(name => sounds(name, word));
    if (ordinary.some(name => ordinaryWord(name) === ordinaryWord(word))) return word;
    const next = text.slice(at + word.length).match(/^\s+(\p{L}[\p{L}\p{M}]*)/u)?.[1] ?? '';
    const articleAfter = [...scales.keys()].some(scale => next.startsWith(scale));
    const exact = split(word, partial, articleAfter);
    if (!exact && partial && ordinary.some(name => skeleton(name).startsWith(skeleton(word)))
      && !vocabulary.some(name => name.length >= 2 && word.length > name.length && word.endsWith(name))) return word;
    let parts = exact ?? (neighbours && splitNeighbours(word, neighbours, partial));
    // A number can start outside this joined word (`ninety-tworupayedene`).
    // Restore its lexical boundary first; the numeric parser validates the full
    // amount together with the preceding words during alignment.
    if (!parts && neighbours) for (let end = word.length - 1; end > 0; end--) {
      const head = word.slice(0, end);
      if (!splitNumber(head)) continue;
      const rest = splitNeighbours(word.slice(end), neighbours, partial, true);
      if (rest) { parts = [head, ...rest]; break; }
    }
    if (!parts || parts.length < 2) return word;
    // A whole ordinary pronunciation (e.g. नान / naan) must not turn into
    // several protected fragments. A genuine join retains an ordinary part.
    if (whole && parts.every(strict)) return word;
    return parts.join(' ');
  }).replace(/(\d)(?=\p{L})/gu, (digit, _digit: string, at: number, spaced: string) => {
    const suffix = spaced.slice(at + 1).match(/^\p{L}[\p{L}\p{M}]*/u)?.[0];
    if (!suffix || numeric.has(suffix) || money.has(suffix)) return digit;
    if (words.has(suffix) && !strict(suffix) || canonical.has(suffix) && words.has(suffix) || currencies.has(suffix)
      || !complete && at + 1 + suffix.length === spaced.length && vocabulary.some(name => !numeric.has(name) && !money.has(name) && name.startsWith(suffix))) return digit + ' ';
    return digit;
  }).replace(/(\p{L})(?=\d)/gu, '$1 ');
}

function readingTokens(reply: string, spoken: string, complete: boolean) {
  const spacedReply = spaceJoined(reply, spoken, true);
  const spacedSpoken = spaceJoined(spoken, spacedReply, complete, true);
  const expected = tokenize(spacedReply, true);
  return { expected, said: tokenize(spacedSpoken, complete, expected?.filter(token => token.kind === 'number').map(token => token.value), expected) };
}

function tokenize(input: string, complete: boolean, decimals: string[] = [], expected: Token[] = []): Token[] | undefined {
  const normalised = normaliseDigits(input.toLowerCase().normalize('NFC'));
  if (/[^0-9]/u.test(normalised.replace(/[^\p{N}]/gu, ''))) return;
  const text = normalised
    .replace(/\b([a-z]+)n['’]t/g, (_match, stem: string) => `${stem === 'ca' ? 'can' : stem === 'wo' ? 'will' : stem} not`)
    .replace(/\bn['’]t\b/g, 'not')
    .replace(/(\p{Script=Latin})(?=\p{Script=Devanagari})|(\p{Script=Devanagari})(?=\p{Script=Latin})/gu, '$1$2 ')
    .replace(/\p{L}[\p{L}\p{M}]*/gu, (word, at: number, text: string) => (/\d/u.test(text[at - 1] ?? '') ? [word] : splitNumber(word, !complete && at + word.length === text.length) ?? [word]).join(' '));
  const raw = [...text.matchAll(/\d[\d,]*(?:\.\d+)?|\p{L}[\p{L}\p{M}]*|[₹%$€£]/gu)];
  const result: Token[] = [];
  const numericWord = (word: string) => numeric.has(word) || scales.has(word) || word === 'a';
  const joined = (a: number, b: number) => /^[\s-]+$/.test(text.slice(raw[a].index + raw[a][0].length, raw[b].index));
  for (let i = 0; i < raw.length; i++) {
    const word = raw[i][0], end = raw[i].index + word.length;
    const devanagari = /\p{Script=Devanagari}/u.test(word);
    if (currencies.has(word)) continue;
    const suffix = /^\p{L}/u.test(word) && i > 0 && /^\d/u.test(raw[i - 1][0]) && raw[i - 1].index + raw[i - 1][0].length === raw[i].index;
    if (money.has(word) || suffix) {
      result.push({ value: word, spelling: word, kind: 'money', devanagari, partial: !complete && end === text.length });
    } else if (/^\d/.test(word)) {
      const value = word.replaceAll(',', '').replace(/^0+(?=\d)/, '');
      const tail = text.slice(end);
      const pending = !complete && (/^\s*$/.test(tail) || tail === '.' && decimals.some(n => n.startsWith(value + '.')));
      result.push({ value, kind: 'number', devanagari, digits: true, pending: pending ? 'digits' : undefined });
    } else if (numeric.has(word) || scales.has(word) || word === 'a' && scales.has(raw[i + 1]?.[0])) {
      let last = i;
      while (last + 1 < raw.length && joined(last, last + 1)
        && (numericWord(raw[last + 1][0]) || raw[last + 1][0] === 'and' && numericWord(raw[last + 2]?.[0]))) last++;
      const next = raw[last + 1];
      const danglingAnd = !complete && next?.[0] === 'and' && last + 1 === raw.length - 1 && joined(last, last + 1) && /^\s*$/.test(text.slice(next.index + 3));
      const nextWord = next && expected.some((token, at) => token.kind === 'number'
        && token.value === String(numberWords(raw.slice(i, last + 1).map(match => match[0])))
        && expected[at + 1]?.spelling?.startsWith(next[0]));
      const fragment = !nextWord && !complete && next && last + 1 === raw.length - 1 && joined(last, last + 1)
        && /^[\p{L}\p{M}]+$/u.test(text.slice(next.index))
        && [...numeric.keys(), ...scales.keys()].some(value => value.startsWith(next[0]));
      if (!complete && (last === raw.length - 1 && /^[\s-]*$/.test(text.slice(raw[last].index + raw[last][0].length)) || fragment || danglingAnd)) {
        result.push({ value: '', spelling: word, kind: 'number', devanagari, pending: 'words', partial: last === i && end === text.length, numberText: text.slice(raw[i].index) });
        break;
      }
      let value: number | undefined;
      while (last >= i && (value = numberWords(raw.slice(i, last + 1).map(match => match[0]))) === undefined) last--;
      if (value === undefined) return;
      result.push({ value: String(value), kind: 'number', devanagari }); i = last;
    } else {
      result.push({ value: canonical.get(word) ?? ordinaryWord(word), spelling: word, kind: canonical.has(word) ? 'protected' : 'word', devanagari,
        partial: !complete && i === raw.length - 1 && end === text.length });
    }
  }
  return result;
}

function joinedDigits(tokens: Token[], at: number) {
  return [2, 3].flatMap(count => {
    const parts = tokens.slice(at, at + count);
    return parts.length === count && parts.every(token => token.digits && /^\d+$/.test(token.value))
      ? [{ count, value: parts.map(token => token.value).join('') }] : [];
  });
}

function alignReply(reply: string, spoken: string, complete: boolean, prefix = false): { check: ReplyCheck; matched: number } {
  const { expected, said } = readingTokens(reply, spoken, complete);
  if (!expected) return { check: 'violation', matched: 0 };
  if (!said || !said.length) return { check: complete || !said ? 'violation' : 'hold', matched: 0 };
  const length = (tokens: Token[]) => tokens.reduce((sum, token) => sum + token.value.length + 1, 0);
  if (length(said) > length(expected) * 1.5 + 40) return { check: 'violation', matched: 0 };
  const limit = Math.max(1, Math.floor(expected.length * .1));
  // Ordered alignment: insertions and omissions each cost a slip. Protected tokens cannot be edited.
  const states = Array.from({ length: expected.length + 1 }, () => Array.from({ length: said.length + 1 }, () => [Infinity, Infinity]));
  states[0][0][0] = 0;
  let outcome: ReplyCheck = 'violation';
  let best = Infinity, matched = 0;
  const accept = (check: ReplyCheck, cost: number, at = 0) => {
    if (cost < best || cost === best && check === 'hold') { best = cost; outcome = check; matched = at; }
  };
  for (let i = 0; i <= expected.length; i++) for (let j = 0; j <= said.length; j++) for (let first = 0; first <= 1; first++) {
    const cost = states[i][j][first];
    if (cost > limit) continue;
    if (j === said.length && (prefix || !complete || i === expected.length)) {
      const pending = said.some(token => token.pending);
      accept(pending || !complete && cost > 0 && expected[i]?.kind === 'protected' ? 'hold' : 'allow', cost, i);
    }
    const a = expected[i], b = said[j];
    const add = (di: number, dj: number, extra = 0) => {
      const front = first + (extra && Math.min(i, j) < 4 ? extra : 0);
      if (front <= 1) states[i + di][j + dj][front] = Math.min(states[i + di][j + dj][front], cost + extra);
    };
    if (a && b) {
      if (a.kind === b.kind && (a.value === b.value || a.kind === 'number' && (b.pending === 'words' || b.pending === 'digits' && a.value.startsWith(b.value)))) add(1, 1);
      else if (a.kind === 'word' && b.kind === 'word' && (near(a.value, b.value) || sounds(a.value, b.value))) add(1, 1);
      if (a.kind === 'number' && b.partial && b.spelling && numberVocabulary.some(value => value.startsWith(b.spelling!))) accept('hold', cost);
      if (b.partial && a.spelling && b.spelling && (a.spelling.startsWith(b.spelling)
        || a.kind === 'protected' && [...canonical].some(([word, value]) => value === a.value && word.startsWith(b.spelling!))
        || a.kind === 'word' && b.kind === 'word' && (skeleton(a.value).startsWith(skeleton(b.value))
          || skeleton(b.value).length <= skeleton(a.value).length && near(skeleton(a.value), skeleton(b.value))))) {
        // A fragment can grow into a protected word or a different script: wait for its boundary.
        accept('hold', cost);
      }
      const nextExpected = expected[i + 1], nextSaid = said[j + 1];
      if (a.digits && b.digits) {
        for (const run of joinedDigits(expected, i)) {
          if (b.value === run.value) add(run.count, 1);
          if (b.pending === 'digits' && run.value.startsWith(b.value)) accept('hold', cost);
        }
        for (const run of joinedDigits(said, j)) {
          if (a.value === run.value) add(1, run.count);
          if (!complete && j + run.count === said.length && said.at(-1)?.pending === 'digits' && a.value.startsWith(run.value)) accept('hold', cost);
        }
      }
      if (a.kind === 'word' && a.spelling && b.pending === 'words' && b.numberText && a.spelling.startsWith(b.numberText.trim().replaceAll(' ', ''))) accept('hold', cost);
      if (a.spelling && b.spelling && a.kind !== 'money' && b.kind !== 'money') {
        if (nextExpected?.spelling && nextExpected.kind !== 'money' && b.spelling === a.spelling + nextExpected.spelling) add(2, 1);
        if (nextSaid?.spelling && nextSaid.kind !== 'money' && a.spelling === b.spelling + nextSaid.spelling) add(1, 2);
        if (nextSaid?.partial && nextSaid.spelling && a.spelling.startsWith(b.spelling + nextSaid.spelling)) accept('hold', cost);
        if (b.partial && nextExpected?.spelling && nextExpected.kind !== 'money' && (a.spelling + nextExpected.spelling).startsWith(b.spelling)) accept('hold', cost);
      }
      if (a.kind === 'word' && b.kind === 'word') {
        if (nextExpected?.kind === 'word' && b.value === a.value + nextExpected.value) add(2, 1);
        if (nextSaid?.kind === 'word' && a.value === b.value + nextSaid.value) add(1, 2);
        // A short word in another script occupies one short word: one slip.
        if (short(a, b) && short(b, a) && differentScripts(a, b)) add(1, 1, 1);
      }
    }
    if (a && short(a, b)) add(1, 0, 1);
    if (b && short(b, a)) add(0, 1, 1);
  }
  return { check: outcome, matched };
}

/** Check a cumulative transcription. "hold" means its last number/word needs a boundary. */
export function checkVoiceReply(reply: string, spoken: string, complete = false): ReplyCheck {
  return alignReply(reply, spoken, complete).check;
}

// Each slot contains spellings accepted by numberWords. Keep this grammar bounded
// to that parser: e.g. it deliberately cannot produce "eleven hundred" for 1184.
function numberForms(value: number): string[][][] {
  const names = (n: number) => [...numeric].filter(([, value]) => value === n).map(([word]) => word);
  const english = (word: string) => [word, ...[...englishNumbers].filter(([, value]) => value === word).map(([name]) => name)];
  const scale = (n: number) => [...scales].filter(([, value]) => value === n).map(([word]) => word);
  if (value < 100) {
    const forms = [[names(value)]];
    if (value > 20 && value % 10) forms.push([english(tens[Math.floor(value / 10) - 2]), english(small[value % 10])]);
    return forms.filter(form => form.every(slot => slot.length));
  }
  const unit = value < 1000 ? 100 : 1000;
  const count = Math.floor(value / unit), rest = value % unit;
  const heads = unit === 100 ? [[names(count)]] : numberForms(count);
  if (count === 1) heads.push([['a']]);
  const tails = rest ? numberForms(rest) : [[], ...numberForms(0)];
  const forms = heads.flatMap(head => tails.flatMap(tail => [
    [...head, scale(unit), ...tail],
    ...(tail.length ? [[...head, scale(unit), ['and'], ...tail]] : []),
  ]));
  if (unit === 100 && rest >= 20) {
    // The price shorthand accepts only English small/tens words.
    for (const tail of numberForms(rest)) {
      const slots = tail.map(slot => slot.filter(word => small.includes(englishNumbers.get(word) ?? word) || tens.includes(englishNumbers.get(word) ?? word)));
      if (slots.every(slot => slot.length)) forms.push([english(small[count]), ...slots]);
    }
  }
  return forms;
}
function numberOnTrack(expected: string, said: Token) {
  if (said.pending === 'digits') return expected.startsWith(said.value);
  if (!said.numberText || !/^\d+$/.test(expected) || Number(expected) > 99999) return false;
  const words = said.numberText.match(/\p{L}[\p{L}\p{M}]*/gu) ?? [];
  const partial = /[\p{L}\p{M}]$/u.test(said.numberText);
  return words.length > 0 && numberForms(Number(expected)).some(form => words.length <= form.length
    && words.every((word, i) => form[i].some(name => i === words.length - 1 && partial ? name.startsWith(word) : name === word)));
}

/** Release a hold only when the entire transcription is a provable reply prefix. */
export function voiceReplyOnTrack(reply: string, spoken: string): boolean {
  const check = checkVoiceReply(reply, spoken);
  if (check !== 'hold') return check === 'allow';
  const { expected, said } = readingTokens(reply, spoken, false);
  if (!expected || !said?.length) return false;
  // Unlike the tolerant checker, a hold needs an alignment with no slips/edits.
  const visit = (i: number, j: number): boolean => {
    if (j === said.length) return true;
    const a = expected[i], b = said[j];
    if (!a) return false;
    const last = j === said.length - 1;
    if (b.pending) return last && (a.kind === 'number' && (numberOnTrack(a.value, b)
      || b.pending === 'digits' && joinedDigits(expected, i).some(run => run.value.startsWith(b.value)))
      || a.kind === 'word' && !!a.spelling && !!b.numberText && a.spelling.startsWith(b.numberText.trim().replaceAll(' ', '')));
    if (last && a.kind === 'number' && b.partial && b.spelling && numberOnTrack(a.value, { ...b, numberText: b.spelling })) return true;
    if (a.kind === b.kind && (a.value === b.value || a.kind === 'word' && skeleton(a.value) === skeleton(b.value)) && visit(i + 1, j + 1)) return true;
    if (last && b.partial && a.spelling && b.spelling) {
      if (a.spelling.startsWith(b.spelling)) return true;
      if (a.kind === 'protected' && [...canonical].some(([word, value]) => value === a.value && word.startsWith(b.spelling!))) return true;
      if (a.kind === 'word' && b.kind === 'word' && skeleton(b.value).length > 0 && skeleton(a.value).startsWith(skeleton(b.value))) return true;
    }
    const nextExpected = expected[i + 1], nextSaid = said[j + 1];
    if (a.digits && b.digits) {
      for (const run of joinedDigits(expected, i)) if (b.value === run.value && visit(i + run.count, j + 1)) return true;
      for (const run of joinedDigits(said, j)) {
        if (a.value === run.value && visit(i + 1, j + run.count)) return true;
        if (j + run.count === said.length && said.at(-1)?.pending === 'digits' && a.value.startsWith(run.value)) return true;
      }
    }
    if (a.spelling && b.spelling && a.kind !== 'money' && b.kind !== 'money') {
      if (nextExpected?.spelling && nextExpected.kind !== 'money') {
        const joined = a.spelling + nextExpected.spelling;
        if (joined === b.spelling && visit(i + 2, j + 1) || last && b.partial && joined.startsWith(b.spelling)) return true;
      }
      if (nextSaid?.spelling && nextSaid.kind !== 'money' && a.spelling === b.spelling + nextSaid.spelling && visit(i + 1, j + 2)) return true;
      if (j + 2 === said.length && nextSaid?.partial && nextSaid.spelling && a.spelling.startsWith(b.spelling + nextSaid.spelling)) return true;
    }
    return false;
  };
  return visit(0, 0);
}

/** Resume a valid short reading at the start of its unfinished sentence. */
export function remainingVoiceReply(reply: string, spoken: string): string | undefined {
  const { check, matched } = alignReply(reply, spoken, true, true);
  if (check !== 'allow' || !matched || matched === readingTokens(reply, spoken, true).expected?.length) return;
  let start = 0;
  for (const boundary of reply.matchAll(/[.!?।]+(?!\d)\s*/g)) {
    const end = boundary.index + boundary[0].length;
    if ((readingTokens(reply.slice(0, end), spoken, true).expected?.length ?? Infinity) > matched) break;
    start = end;
  }
  return reply.slice(start).trim() || undefined;
}
