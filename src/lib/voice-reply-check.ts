type Token = { value: string; spelling?: string; kind: 'word' | 'protected' | 'number'; devanagari: boolean; partial?: boolean; pending?: 'digits' | 'words' };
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
const scales = new Map([['hundred', 100], ['sau', 100], ['सौ', 100], ['thousand', 1000], ['hazaar', 1000], ['hazar', 1000], ['हजार', 1000], ['हज़ार', 1000]]);
const uncertain = new Set('dedh डेढ़ डेढ dhai ढाई sawa sava सवा paune pauna पौने पौना saadhe sadhe साढ़े aadha आधा half quarter lakh लाख crore करोड़'.split(' '));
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
const transliterations = new Map([['कर', 'kar'], ['कुल', 'kul'], ['ऑर्डर', 'order'], ['हो', 'ho']]);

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
  if (values.length === 2 && tens.includes(values[0]) && small.includes(values[1]) && first !== undefined && last !== undefined && last > 0 && last < 10) return first + last;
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
  if (small.includes(values[0]) && values.slice(1).every(word => small.includes(word) || tens.includes(word))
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
function tokenize(input: string, complete: boolean, decimals: string[] = []): Token[] | undefined {
  const text = input.toLowerCase().normalize('NFC').replace(/[०-९]/g, digit => String(digit.charCodeAt(0) - 0x966))
    .replace(/\b([a-z]+)n['’]t\b/g, (_match, stem: string) => `${stem === 'ca' ? 'can' : stem === 'wo' ? 'will' : stem} not`)
    .replace(/\bn['’]t\b/g, 'not');
  const raw = [...text.matchAll(/\d[\d,]*(?:\.\d+)?|\p{L}[\p{L}\p{M}]*|₹/gu)];
  const result: Token[] = [];
  const numericWord = (word: string) => numeric.has(word) || scales.has(word) || word === 'a';
  const joined = (a: number, b: number) => /^[\s-]+$/.test(text.slice(raw[a].index + raw[a][0].length, raw[b].index));
  for (let i = 0; i < raw.length; i++) {
    const word = raw[i][0], end = raw[i].index + word.length;
    const devanagari = /\p{Script=Devanagari}/u.test(word);
    if (currencies.has(word)) continue;
    if (uncertain.has(word)) return;
    if (/^\d/.test(word)) {
      const value = word.replaceAll(',', '').replace(/^0+(?=\d)/, '');
      const tail = text.slice(end);
      const pending = !complete && (/^\s*$/.test(tail) || tail === '.' && decimals.some(n => n.startsWith(value + '.')));
      result.push({ value, kind: 'number', devanagari, pending: pending ? 'digits' : undefined });
    } else if (numeric.has(word) || scales.has(word) || word === 'a' && scales.has(raw[i + 1]?.[0])) {
      let last = i;
      while (last + 1 < raw.length && joined(last, last + 1)
        && (numericWord(raw[last + 1][0]) || raw[last + 1][0] === 'and' && numericWord(raw[last + 2]?.[0]))) last++;
      const next = raw[last + 1];
      const danglingAnd = !complete && next?.[0] === 'and' && last + 1 === raw.length - 1 && joined(last, last + 1) && /^\s*$/.test(text.slice(next.index + 3));
      const fragment = !complete && next && last + 1 === raw.length - 1 && joined(last, last + 1)
        && /^\p{L}+$/u.test(text.slice(next.index))
        && [...numeric.keys(), ...scales.keys()].some(value => value.startsWith(next[0]));
      if (!complete && (last === raw.length - 1 && /^\s*$/.test(text.slice(raw[last].index + raw[last][0].length)) || fragment || danglingAnd)) {
        result.push({ value: '', kind: 'number', devanagari, pending: 'words' });
        break;
      }
      let value: number | undefined;
      while (last >= i && (value = numberWords(raw.slice(i, last + 1).map(match => match[0]))) === undefined) last--;
      if (value === undefined) return;
      result.push({ value: String(value), kind: 'number', devanagari }); i = last;
    } else {
      result.push({ value: canonical.get(word) ?? transliterations.get(word) ?? word, spelling: word, kind: canonical.has(word) ? 'protected' : 'word', devanagari,
        partial: !complete && i === raw.length - 1 && end === text.length });
    }
  }
  return result;
}

/** Check a cumulative transcription. "hold" means its last number/word needs a boundary. */
export function checkVoiceReply(reply: string, spoken: string, complete = false): ReplyCheck {
  const expected = tokenize(reply, true);
  if (!expected) return 'violation';
  const said = tokenize(spoken, complete, expected.filter(token => token.kind === 'number').map(token => token.value));
  if (!said || !said.length) return complete ? 'violation' : 'hold';
  const length = (tokens: Token[]) => tokens.reduce((sum, token) => sum + token.value.length + 1, 0);
  if (length(said) > length(expected) * 1.5 + 40) return 'violation';
  const limit = Math.max(1, Math.floor(expected.length * .1));
  // Ordered alignment: insertions and omissions each cost a slip. Protected tokens cannot be edited.
  const states = Array.from({ length: expected.length + 1 }, () => Array.from({ length: said.length + 1 }, () => [Infinity, Infinity]));
  states[0][0][0] = 0;
  let outcome: ReplyCheck = 'violation';
  let best = Infinity;
  const accept = (check: ReplyCheck, cost: number) => {
    if (cost < best || cost === best && check === 'hold') { best = cost; outcome = check; }
  };
  for (let i = 0; i <= expected.length; i++) for (let j = 0; j <= said.length; j++) for (let first = 0; first <= 1; first++) {
    const cost = states[i][j][first];
    if (cost > limit) continue;
    if (j === said.length && (!complete || i === expected.length)) {
      const pending = said.some(token => token.pending);
      accept(pending ? 'hold' : 'allow', cost);
    }
    const a = expected[i], b = said[j];
    const add = (di: number, dj: number, extra = 0) => {
      const front = first + (extra && Math.min(i, j) < 4 ? extra : 0);
      if (front <= 1) states[i + di][j + dj][front] = Math.min(states[i + di][j + dj][front], cost + extra);
    };
    if (a && b) {
      if (a.kind === b.kind && (a.value === b.value || a.kind === 'number' && (b.pending === 'words' || b.pending === 'digits' && a.value.startsWith(b.value)))) add(1, 1);
      else if (a.kind === 'word' && b.kind === 'word' && (near(a.value, b.value) || a.devanagari !== b.devanagari || b.partial && a.value.startsWith(b.value))) add(1, 1);
      else if (b.partial && a.kind === 'protected' && b.kind === 'word' && a.value.startsWith(b.value)) {
        // Do not release audio on an unfinished status or negation.
        if (j === said.length - 1) accept('hold', cost);
      }
      const nextExpected = expected[i + 1], nextSaid = said[j + 1];
      if (a.spelling && b.spelling) {
        if (nextExpected?.spelling && b.spelling === a.spelling + nextExpected.spelling) add(2, 1);
        if (nextSaid?.spelling && a.spelling === b.spelling + nextSaid.spelling) add(1, 2);
      }
      if (a.kind === 'word' && b.kind === 'word') {
        if (nextExpected?.kind === 'word' && b.value === a.value + nextExpected.value) add(2, 1);
        if (nextSaid?.kind === 'word' && a.value === b.value + nextSaid.value) add(1, 2);
      }
    }
    if (a?.kind === 'word') add(1, 0, 1);
    if (b?.kind === 'word') add(0, 1, 1);
  }
  return outcome;
}
