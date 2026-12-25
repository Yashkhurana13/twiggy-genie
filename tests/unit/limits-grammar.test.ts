import { describe, expect, it } from 'vitest';
import { readLimits } from '@/genie/limits';

// The supplied sentences, plus eight boundary cases for the same grammar.
const sentences: [string, string[]][] = [
  ['bhai paneer aur dahi mat dena', ['dairy']],
  ['please leave out the butter and cream', ['dairy']],
  ['tofu se dikkat hoti hai', ['soy']],
  ['doodh wali cheez nahi', ['dairy']],
  ['keep it dairy free and dont use egg', ['dairy', 'egg']],
  ['mummy ko kaju badam se allergy hai unke liye order karna hai', ['tree_nut']],
  ['maida nahi khata main', ['gluten']],
  ['kuch bhi chalega bas egg nahi hona chahiye', ['egg']],
  ['im allergic to prawns n crab', ['shellfish']],
  ['gluten-intolerant, need dinner', ['gluten']],
  ['मुझे काजू और दही से एलर्जी है', ['tree_nut', 'dairy']],
  ['no cheese pls', ['dairy']],
  ['butter chicken without onion', []],
  ['paneer butter masala', []],
  ['kaju katli do plate', []],
  ['fish curry nahi to egg curry', []],
  ['mild egg biryani under 300', []],
  ['not too spicy paneer tikka', []],
  ['kuch meetha doodh wala', []],
  ['mujhe koi allergy nahi hai', []],
  ['egg roll without delay please', []],
  ['no spicy, butter naan chahiye', []],
  ['no allergies, show me fish', []],
  ['no spicy butter naan', []],
  ['no delay and paneer tikka chahiye', []],
  ['koi allergy nahi hai, fish curry do', []],
  ['fish nahi to egg curry', []],
  ['paneer mat bhejna', ['dairy']],
  ['dont serve egg', ['egg']],
  ["please don't cook it with nuts", ['peanut', 'tree_nut']],
  ['no extra butter, cream and cheese', ['dairy']],
];

it.each(sentences)('clause grammar: %s', (text, expected) => {
  expect(readLimits(text).exclude_allergens ?? []).toEqual(expected);
});

// These are test data, never a production verb vocabulary. The parser must
// accept all of them from their grammatical position after a negation.
const verbs = {
  English: ['serve', 'cook', 'roast', 'grill', 'bake', 'fry', 'steam', 'boil', 'saute', 'braise', 'poach', 'simmer', 'blend', 'mix', 'sprinkle', 'garnish', 'dress', 'pack', 'deliver', 'bring', 'offer', 'prepare', 'plate', 'portion', 'stir'],
  Hinglish: ['bhejna', 'dena', 'rakhna', 'milana', 'pakana', 'talna', 'ubalna', 'sekna', 'parosna', 'chhidakna', 'lapetna', 'bharna', 'sajana', 'pisna', 'kaatna', 'bhunna', 'chakhna', 'lena', 'lana', 'mangwana', 'lagana', 'gholna', 'chadhana', 'nikalna', 'pighlana'],
  Hindi: ['भेजना', 'देना', 'रखना', 'मिलाना', 'पकाना', 'तलना', 'उबालना', 'सेकना', 'परोसना', 'छिड़कना', 'लपेटना', 'भरना', 'सजाना', 'पीसना', 'काटना', 'भूनना', 'चखना', 'लेना', 'लाना', 'मंगवाना', 'लगाना', 'घोलना', 'चढ़ाना', 'निकालना', 'पिघलाना'],
};

describe('verbs do not define exclusion cues', () => {
  it.each(verbs.English)('English arbitrary verb: %s', verb => {
    for (const negative of ["don't", 'dont', 'do not', 'never']) {
      for (const modifiers of ['', 'any ', 'the ', 'my ', 'a ', 'extra ', 'it with ']) {
        expect(readLimits(`please ${negative} ${verb} ${modifiers}egg and tofu`).exclude_allergens).toEqual(['egg', 'soy']);
      }
    }
  });
  it.each(verbs.Hinglish)('Hinglish arbitrary verb: %s', verb => {
    for (const negative of ['mat', 'nahi', 'nahin', 'na']) {
      for (const wrapper of ['', ' wali cheez', ' wala khana']) {
        expect(readLimits(`paneer aur tofu${wrapper} ${negative} ${verb}`).exclude_allergens).toEqual(['dairy', 'soy']);
      }
    }
  });
  it.each(verbs.Hindi)('Hindi arbitrary verb: %s', verb => {
    for (const negative of ['मत', 'नहीं', 'ना']) {
      for (const wrapper of ['', ' वाली चीज', ' वाला खाना']) {
        expect(readLimits(`पनीर और सोया${wrapper} ${negative} ${verb}`).exclude_allergens).toEqual(['dairy', 'soy']);
      }
    }
  });
  it.each(verbs.Hinglish)('harm nouns accept any following verb form: %s', verb => {
    for (const harm of ['allergy', 'dikkat', 'problem', 'takleef', 'pareshani', 'reaction', 'bimar']) {
      expect(readLimits(`paneer aur tofu se ${harm} ${verb}`).exclude_allergens).toEqual(['dairy', 'soy']);
    }
  });
  it.each(verbs.Hindi)('Hindi harm nouns accept any following verb form: %s', verb => {
    for (const harm of ['एलर्जी', 'दिक्कत', 'समस्या', 'तकलीफ', 'परेशानी', 'प्रतिक्रिया', 'बीमार']) {
      expect(readLimits(`पनीर और सोया से ${harm} ${verb}`).exclude_allergens).toEqual(['dairy', 'soy']);
    }
  });
});

it('binds prefix operators to the following allergen list', () => {
  for (const negative of ['no', 'not', 'without', 'avoid', 'skip', 'exclude', 'remove', 'hold', 'leave out', 'minus', 'never', 'bina', 'बिना']) {
    for (const determiner of ['', 'any ', 'the ', 'my ', 'a ', 'extra ']) {
      const sentence = `please ${negative} ${determiner}paneer and egg`;
      expect(readLimits(sentence).exclude_allergens, sentence).toEqual(['dairy', 'egg']);
    }
  }
});

it('consumes quality and nonallergen-food negations without leaking to another request', () => {
  for (const quality of ['spicy', 'too spicy', 'delay', 'allergies', 'onion']) {
    for (const separator of [', ', '; ', '. ', '! ', '? ', ' but ', ' par ', ' lekin ', ' magar ', ' and ', ' aur ']) {
      const sentence = `no ${quality}${separator}butter naan chahiye`;
      expect(readLimits(sentence).exclude_allergens ?? [], sentence).toEqual([]);
    }
  }
});

it.each([
  ['no peanuts, butter naan chahiye', ['peanut']],
  ['peanut allergy, butter naan please', ['peanut']],
  ['no peanuts, the dairy and egg', ['peanut', 'dairy', 'egg']],
  ['peanut n egg allergy', ['peanut', 'egg']],
  ['dairy se dikkat nahi hoti', []],
  ['no egg, add butter', ['egg']],
  ['paneer se allergy hai mat bhejna', ['dairy']],
  ['पनीर से एलर्जी है मत भेजना', ['dairy']],
  ['paneer se dikkat hoti hai nahi dena', ['dairy']],
])('distinguishes a comma list from a new food request: %s', (text, expected) => {
  expect(readLimits(String(text)).exclude_allergens ?? []).toEqual(expected);
});

it('splits a new command from the preceding list without needing its verb in a dictionary', () => {
  for (const joiner of [' and ', ' aur ', ' और ']) {
    for (const verb of verbs.English) {
      expect(readLimits(`dairy free${joiner}dont ${verb} egg`).exclude_allergens).toEqual(['dairy', 'egg']);
      expect(readLimits(`no delay${joiner}dont ${verb} egg`).exclude_allergens).toEqual(['egg']);
    }
  }
});
