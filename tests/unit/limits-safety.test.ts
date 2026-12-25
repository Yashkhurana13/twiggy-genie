import { describe, expect, it } from 'vitest';
import { readLimits, readPrices } from '@/genie/limits';
import { addMessage, freshConversation, mergeToolRules, readTurnRules, userSaidNumber } from '@/genie/conversation';
import { allergenVocabulary } from '../helpers/allergen-vocabulary';

// Hand-checked sentence table: list scope, denied allergies, and clause boundaries.
const allergySentences: [string, string[]][] = [
  ['I have peanut and dairy allergies', ['peanut', 'dairy']],
  ['peanut and soy free please', ['peanut', 'soy']],
  ['mujhe peanut aur dairy se allergy hai', ['peanut', 'dairy']],
  ['मुझे मूंगफली और दूध से एलर्जी है', ['peanut', 'dairy']],
  ['peanut, dairy and egg allergy', ['peanut', 'dairy', 'egg']],
  ['peanut/soy free', ['peanut', 'soy']],
  ['nut & dairy free', ['peanut', 'tree_nut', 'dairy']],
  ['mujhe moongfali, doodh aur anda se allergy hai', ['peanut', 'dairy', 'egg']],
  ['मूंगफली, दूध और अंडे से एलर्जी', ['peanut', 'dairy', 'egg']],
  ['no peanuts, dairy or egg', ['peanut', 'dairy', 'egg']],
  ['bina peanut aur dairy ke', ['peanut', 'dairy']],
  ['peanut aur dairy mat daalna', ['peanut', 'dairy']],
  ['peanut ya soy nahi chahiye', ['peanut', 'soy']],
  ['I love peanuts but I have a dairy allergy', ['dairy']],
  ["I'm not allergic to peanuts, only dairy", ['dairy']],
  ['add paneer, and no egg', ['egg']],
  ['peanut chutney dosa and dairy free dessert', ['dairy']],
  ['peanut as well as dairy allergies', ['peanut', 'dairy']],
  ['peanut plus dairy allergy', ['peanut', 'dairy']],
  ['peanut + dairy free', ['peanut', 'dairy']],
  ['peanut or dairy allergy', ['peanut', 'dairy']],
  ['peanut, dairy, soy, and egg allergies', ['peanut', 'dairy', 'soy', 'egg']],
  ['peanut and tree nuts allergy', ['peanut', 'tree_nut']],
  ['fish and shellfish allergy', ['fish', 'shellfish']],
  ['wheat and soy allergies', ['gluten', 'soy']],
  ['milk and eggs intolerant', ['dairy', 'egg']],
  ['I am peanut and dairy intolerant', ['peanut', 'dairy']],
  ['free of peanuts and dairy', ['peanut', 'dairy']],
  ['free from soy / wheat', ['soy', 'gluten']],
  ['allergic to peanut & dairy', ['peanut', 'dairy']],
  ['allergy to fish plus prawns', ['fish', 'shellfish']],
  ['avoid peanut as well as dairy', ['peanut', 'dairy']],
  ['exclude peanut, soy and dairy', ['peanut', 'soy', 'dairy']],
  ["don't add peanut or dairy", ['peanut', 'dairy']],
  ["don't include peanuts / milk", ['peanut', 'dairy']],
  ['do not add peanut + dairy', ['peanut', 'dairy']],
  ['do not include soy & eggs', ['soy', 'egg']],
  ["I can't eat peanuts and dairy", ['peanut', 'dairy']],
  ["I can't have fish or shellfish", ['fish', 'shellfish']],
  ['I cannot eat wheat and egg', ['gluten', 'egg']],
  ['I cannot have dairy, soy', ['dairy', 'soy']],
  ["I don't eat peanuts as well as milk", ['peanut', 'dairy']],
  ['do not eat peanut plus soy', ['peanut', 'soy']],
  ['dairy-free and gluten-free', ['dairy', 'gluten']],
  ['peanut allergy and dairy allergy', ['peanut', 'dairy']],
  ['peanut free, dairy free, egg free', ['peanut', 'dairy', 'egg']],
  ['bina moongfali, doodh aur anda ke', ['peanut', 'dairy', 'egg']],
  ['moongfali ya doodh se allergy hai', ['peanut', 'dairy']],
  ['moongphali / doodh nahi', ['peanut', 'dairy']],
  ['mungfali & anda nahin chahiye', ['peanut', 'egg']],
  ['doodh aur ande mat dalna', ['dairy', 'egg']],
  ['machli aur jhinga khana mana hai', ['fish', 'shellfish']],
  ['peanut aur soy se allergy hai please', ['peanut', 'soy']],
  ['peanut aur dairy nahi', ['peanut', 'dairy']],
  ['peanut aur dairy nahin', ['peanut', 'dairy']],
  ['peanut aur dairy mat dalna', ['peanut', 'dairy']],
  ['बिना मूंगफली और दूध के', ['peanut', 'dairy']],
  ['मूंगफली या दूध नहीं चाहिए', ['peanut', 'dairy']],
  ['दूध और अंडे मत डालना', ['dairy', 'egg']],
  ['मूंगफली / दूध से एलर्जी है', ['peanut', 'dairy']],
  ['दूध, अंडा और सोया से एलर्जी है', ['dairy', 'egg', 'soy']],
  ['गेहूं और सोया से एलर्जी', ['gluten', 'soy']],
  ['मछली और झींगा नहीं', ['fish', 'shellfish']],
  ['बादाम और मूंगफली से एलर्जी है', ['tree_nut', 'peanut']],
  ['मुझे दूध और अंडे नहीं चाहिए।', ['dairy', 'egg']],
  ['no peanut allergy', []],
  ["I don't have a peanut and dairy allergy", []],
  ['not allergic to peanut and dairy', []],
  ['not allergic to peanuts, soy or milk', []],
  ['no longer allergic to peanut & dairy', []],
  ['no allergies to peanut or dairy', []],
  ['peanut aur dairy se allergy nahi hai', []],
  ['मूंगफली और दूध से एलर्जी नहीं है', []],
  ['I am not peanut or dairy intolerant', []],
  ['no peanuts but milk is fine', ['peanut']],
  ['no peanuts; add milk', ['peanut']],
  ['no peanuts. I love milk.', ['peanut']],
  ['avoid peanuts, I love dairy', ['peanut']],
  ['avoid peanuts and add dairy', ['peanut']],
  ['I like peanut and dairy desserts', []],
  ['peanut and dairy dessert please', []],
  ['no peanuts but not allergic to dairy', ['peanut']],
  ['not allergic to peanuts but avoid dairy', ['dairy']],
  ['not allergic to peanuts, only dairy and soy', ['dairy', 'soy']],
  ['I love fish but shellfish allergy', ['shellfish']],
  ['peanut chutney and egg free noodles', ['egg']],
  ['no egg and add peanut chutney', ['egg']],
  ['peanuts please, without dairy and egg', ['dairy', 'egg']],
  ['doodh pasand hai lekin peanut aur soy se allergy hai', ['peanut', 'soy']],
  ['मूंगफली पसंद है लेकिन दूध और अंडे से एलर्जी है', ['dairy', 'egg']],
  ['no peanut or dairy allergy', []],
  ['forget my peanut and dairy allergies', []],
  ['remove my peanut allergy, avoid dairy', ['dairy']],
  ['not sensitive to peanut or soy', []],
  ['no allergy to peanuts, only milk', ['dairy']],
  ['peanut allergy; dairy and soy free please', ['peanut', 'dairy', 'soy']],
  ['NO PEANUTS, DAIRY OR EGG!', ['peanut', 'dairy', 'egg']],
  ['tree-nut and dairy free', ['tree_nut', 'dairy']],
  ['without nuts / dairy', ['peanut', 'tree_nut', 'dairy']],
  ['allergic to peanut, dairy, gluten, soy, egg, fish and shellfish', ['peanut', 'dairy', 'gluten', 'soy', 'egg', 'fish', 'shellfish']],
  ['I have allergies to peanut and dairy', ['peanut', 'dairy']],
  ['I am intolerant to dairy and gluten', ['dairy', 'gluten']],
  ['I am sensitive to peanut and soy', ['peanut', 'soy']],
  ['mujhe moongfali aur doodh ki allergy hai', ['peanut', 'dairy']],
  ['मुझे मूंगफली और दूध की एलर्जी है', ['peanut', 'dairy']],
  ['peanut free and dairy', ['peanut', 'dairy']],
  ['peanut allergy and dairy', ['peanut', 'dairy']],
  ['peanut allergy and I love dairy', ['peanut']],
  ['not allergic to peanut and dairy free', ['peanut', 'dairy']],
  ['not allergic to peanuts, dairy and soy allergies', ['peanut', 'dairy', 'soy']],
  ['not intolerant to peanut and dairy', []],
  ['avoid peanut and dairy se allergy nahi', ['peanut', 'dairy']],
  ['बिना मूंगफली और दूध से एलर्जी नहीं', ['peanut', 'dairy']],
  ['I cant eat shellfish or fish', ['shellfish', 'fish']],
  ['I dont eat dairy or egg', ['dairy', 'egg']],
  ['I cannot have dairy or egg', ['dairy', 'egg']],
  ['I can not eat soy and wheat', ['soy', 'gluten']],
  ['I wont eat fish or shellfish', ['fish', 'shellfish']],
  ["I won't eat cheese or eggs", ['dairy', 'egg']],
  ['jhinga aur machhli se allergy', ['shellfish', 'fish']],
  ['allergic: peanut, cashew, almonds', ['peanut', 'tree_nut']],
  ['allergies: dairy, egg', ['dairy', 'egg']],
  ['allergy - soy', ['soy']],
  ['Allergens: gluten', ['gluten']],
  ['peanuts are fine but dairy and egg make me sick', ['dairy', 'egg']],
  ['dairy and egg gives me hives', ['dairy', 'egg']],
  ['dairy and egg give me hives', ['dairy', 'egg']],
  ['I react to peanut and cashew', ['peanut', 'tree_nut']],
  ['dairy and egg upsets my stomach', ['dairy', 'egg']],
  ['dairy and egg upset my stomach', ['dairy', 'egg']],
  ['doodh aur anda se problem hoti hai', ['dairy', 'egg']],
  ['doodh aur anda suit nahi karta', ['dairy', 'egg']],
  ['doodh aur anda hazam nahi hota', ['dairy', 'egg']],
  ['दूध और अंडे से दिक्कत होती है', ['dairy', 'egg']],
  ['cheese, ghee and paneer allergy', ['dairy']],
  ['no paneer', ['dairy']],
  ['butter chicken without butter', ['dairy']],
  ['peanut butter allergy', ['peanut']],
  ['no peanut butter', ['peanut']],
  ['peanut butter and dairy allergy', ['peanut', 'dairy']],
  ['peanut butter and butter allergy', ['peanut', 'dairy']],
  ['almond butter allergy', ['tree_nut']],
  ['cashew butter allergy', ['tree_nut']],
  ['nut free coconut curry', ['peanut', 'tree_nut']],
  ['coconut curry without nuts', ['peanut', 'tree_nut']],
  ['no eggplant please', []],
  ['no veggie burger', []],
  ['coconut allergy', []],
  ['not allergic: paneer and cashews', []],
  ['no allergy - cheese', []],
  ['I dont have a cheese allergy', []],
  ['I do not react to dairy', []],
  ['dairy does not make me sick', []],
  ['peanuts are fine and dairy gives me hives', ['dairy']],
  ['I love cheese, without egg', ['egg']],
  ['add butter, and no fish', ['fish']],
];

it.each(allergySentences)('safety sentence: %s', (text, expected) => {
  expect(readLimits(text).exclude_allergens ?? []).toEqual(expected);
});

const joiners = [' and ', ' aur ', ' और ', ' or ', ' ya ', ' या ', ', ', ' & ', '/', ' plus ', ' as well as ', ' + '];
const languages = [
  { name: 'English', aliases: ['peanut', 'tree nuts', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'fish'],
    cues: [
      ['no ', ''], ['without ', ''], ['avoid ', ''], ['exclude ', ''], ['free of ', ''], ['free from ', ''],
      ['allergic to ', ''], ['allergy to ', ''], ["don't add ", ''], ["don't include ", ''],
      ['do not add ', ''], ['do not include ', ''], ["can't eat ", ''], ["can't have ", ''],
      ['cannot eat ', ''], ['cannot have ', ''], ["don't eat ", ''], ['do not eat ', ''],
      ['allergies to ', ''], ['intolerant to ', ''], ['sensitive to ', ''],
      ['I cant eat ', ''], ['I dont eat ', ''], ['I can not eat ', ''], ['I wont eat ', ''], ["I won't eat ", ''],
      ['allergic: ', ''], ['allergies: ', ''], ['allergy - ', ''], ['Allergens: ', ''], ['I react to ', ''],
      ['', ' make me sick'], ['', ' makes me sick'], ['', ' give me hives'], ['', ' gives me hives'], ['', ' upset my stomach'], ['', ' upsets my stomach'],
      ['', ' free'], ['I have ', ' allergy'], ['I have ', ' allergies'], ['', ' intolerant'],
    ] },
  { name: 'Hinglish', aliases: ['moongfali', 'tree nuts', 'doodh', 'wheat', 'soya', 'anda', 'jhinga', 'machli'],
    cues: [['bina ', ' ke'], ['mujhe ', ' se allergy hai'], ['mujhe ', ' ki allergy hai'], ['', ' nahi'], ['', ' nahin'], ['', ' nahi chahiye'], ['', ' nahin chahiye'], ['', ' mat daalna'], ['', ' mat dalna'], ['', ' khana mana hai'], ['', ' se problem hoti hai'], ['', ' suit nahi karta'], ['', ' hazam nahi hota']] },
  { name: 'Hindi', aliases: ['मूंगफली', 'बादाम', 'दूध', 'गेहूं', 'सोया', 'अंडे', 'झींगा', 'मछली'],
    cues: [['बिना ', ' के'], ['मुझे ', ' से एलर्जी है'], ['मुझे ', ' की एलर्जी है'], ['', ' से एलर्जी'], ['', ' नहीं'], ['', ' नहीं चाहिए'], ['', ' मत डालना'], ['', ' खाना मना है'], ['', ' से दिक्कत होती है']] },
];
const allergens = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'fish'];

it.each(languages)('keeps every ordered allergen pair with every joiner and cue in $name', ({ aliases, cues }) => {
  for (let a = 0; a < allergens.length; a++) {
    for (let b = 0; b < allergens.length; b++) {
      if (a === b) continue;
      for (const joiner of joiners) {
        for (const [prefix, suffix] of cues) {
          const sentence = `${prefix}${aliases[a]}${joiner}${aliases[b]}${suffix}`;
          expect(readLimits(sentence).exclude_allergens, sentence).toEqual([allergens[a], allergens[b]]);
        }
      }
    }
  }
});

it.each(Object.entries(allergenVocabulary))('uses every %s alias with every cue and joiner, in both list positions', (allergen, aliases) => {
  const partner = allergen === 'soy' ? 'egg' : 'soy';
  const cues = languages.flatMap(language => language.cues);
  for (const alias of aliases) {
    for (const joiner of joiners) {
      for (const [prefix, suffix] of cues) {
        for (const [list, expected] of [
          [`${alias}${joiner}${partner}`, [allergen, partner]],
          [`${partner}${joiner}${alias}`, [partner, allergen]],
        ] as const) {
          const sentence = `${prefix}${list}${suffix}`;
          expect(readLimits(sentence).exclude_allergens, sentence).toEqual(expected);
        }
      }
    }
  }
});

const ordinaryRequests = [
  'paneer tikka', 'butter naan chahiye', 'kaju katli do', 'I love cheese', 'extra butter',
  'ghee rice please', 'curd rice for lunch', 'a bowl of yogurt', 'yoghurt with fruit', 'cream of tomato soup',
  'makhan paratha chahiye', 'malai kofta please', 'dahi bhalla do', 'doodh wali chai', 'dudh coffee please',
  'पनीर टिक्का चाहिए', 'दही चावल दो', 'घी वाली रोटी', 'मक्खन पराठा चाहिए', 'मलाई कुल्फी दो',
  'anda curry please', 'ande ki bhurji', 'andaa roll chahiye', 'अंडा करी दो', 'अंडे की भुर्जी चाहिए', 'अण्डा रोल दो',
  'machli curry please', 'machhli fry chahiye', 'machhi rice do', 'macchi tikka please', 'मछली करी दो', 'मच्छी फ्राई चाहिए',
  'jhinga curry please', 'jhinge fry do', 'crab soup please', 'lobster curry chahiye', 'kekda masala do', 'झींगा पुलाव चाहिए', 'झींगे फ्राई दो', 'केकड़ा मसाला चाहिए',
  'cashews and almonds please', 'walnuts with breakfast', 'akhrot halwa do', 'pistachios please', 'pista kulfi chahiye', 'hazelnuts on my toast',
  'काजू और बादाम की बर्फी', 'अखरोट का हलवा', 'पिस्ता कुल्फी चाहिए', 'singdana chikki do', 'मूंगफली की चटनी',
  'atta roti please', 'maida naan chahiye', 'sooji halwa do', 'suji dosa please', 'rava idli chahiye', 'barley soup please',
  'गेहूं की रोटी', 'आटा रोटी चाहिए', 'मैदा पराठा दो', 'सूजी का हलवा',
  'soya chaap please', 'soyabean curry do', 'soybean noodles please', 'tofu stir fry', 'सोया चाप चाहिए',
  'coconut chutney please', 'eggplant curry please', 'veggie burger please', 'peanut butter toast', 'almond butter toast',
];
it.each(ordinaryRequests)('ordinary food mention excludes nothing: %s', text => {
  expect(readLimits(text).exclude_allergens ?? []).toEqual([]);
});

describe('all stated diets', () => {
  it.each([
    ['veg only', 'veg'], ['only veg', 'veg'], ['sirf veg', 'veg'], ['veg hi chahiye', 'veg'], ['strictly jain', 'jain'],
  ])('reads an explicit diet from %s', (text, diet) => {
    expect(readLimits(text)).toEqual({ diet });
  });
  it('keeps the diet alongside an allergy and budget', () => {
    expect(readLimits('nut allergy, veg only, under 250')).toEqual({ diet: 'veg', exclude_allergens: ['peanut', 'tree_nut'], max_total: 250 });
  });
  it.each([['veg', 'jain'], ['jain', 'veg'], ['eggetarian', 'veg', 'jain']])('sends Jain to tools while retaining all diets: %j', (...diets) => {
    const state = freshConversation();
    for (const diet of diets) readTurnRules(state, `I am ${diet}`);
    expect(mergeToolRules(state, { diet: 'veg' }).diet).toBe('jain');
    expect(state.rules.diets).toEqual(diets);
  });
  it.each([
    ['I am vegetarian and Jain', 'veg', ['veg', 'jain']],
    ['I am Jain and vegetarian', 'jain', ['jain', 'veg']],
    ['vegetarian and Jain food please', 'veg', ['veg', 'jain']],
    ['I want vegetarian and Jain', 'veg', ['veg', 'jain']],
    ['main shakahari aur jain hoon', 'veg', ['veg', 'jain']],
    ['मैं शाकाहारी और जैन हूँ', 'veg', ['veg', 'jain']],
    ["I'm vegetarian & Jain", 'veg', ['veg', 'jain']],
    ['vegetarian / Jain food', 'veg', ['veg', 'jain']],
    ['I follow vegetarian and Jain diets', 'veg', ['veg', 'jain']],
    ['I am vegetarian, eggetarian and Jain', 'veg', ['veg', 'eggetarian', 'jain']],
  ])('collects every diet from %s', (text, diet, diets) => {
    expect(readLimits(String(text))).toEqual({ diet, diets });
  });
  it.each([
    ['my wife is Jain', {}],
    ['my wife is vegetarian and Jain', {}],
    ['my wife is Jain and I am vegetarian', { diet: 'veg' }],
    ['I am vegetarian and my wife is Jain', { diet: 'veg' }],
    ['order for my wife, she is Jain', { diet: 'jain' }],
    ["order for my wife, she's Jain", { diet: 'jain' }],
    ['order for my wife, she is vegetarian and Jain', { diet: 'veg', diets: ['veg', 'jain'] }],
    ['my wife is Jain, order for her', { diet: 'jain' }],
    ['order for my wife, she is vegetarian but my friend is Jain', { diet: 'veg' }],
    ['order for my wife, my friend is Jain', {}],
    ['is it vegetarian and Jain?', {}],
    ['I am not vegetarian and Jain food please', { diet: 'jain' }],
  ])('scopes diets to the person eating: %s', (text, expected) => {
    expect(readLimits(String(text))).toEqual(expected);
  });
  it('accumulates all diets in conversation rules and resists a model relaxation', () => {
    const state = freshConversation();
    readTurnRules(state, 'I am vegetarian and Jain');
    readTurnRules(state, 'show dinner');
    mergeToolRules(state, { diet: 'nonveg' });
    expect(state.rules.diets).toEqual(['veg', 'jain']);
  });
});

describe('only current money limits support model caps', () => {
  it.each(['food in under 30 minutes', '2 plates', 'rating 4', 'spice under 3', 'rating under 4', 'rating should be under 4', 'spice level should be below 3', 'under 2 plates', 'under 4 people', 'under 30 मिनट'])('does not read money from %s', text => {
    expect(readPrices(text)).toEqual({});
    const state = freshConversation(); addMessage(state, { role: 'user', text });
    for (const cap of [2, 3, 4, 30]) {
      mergeToolRules(state, { max_total: cap });
      expect(state.rules.maxTotal).toBeNull();
      expect(userSaidNumber(state, cap)).toBe(false);
    }
  });
  it('keeps the raised limit even when the model repeats an old, lower one', () => {
    const state = freshConversation();
    for (const text of ['300 ke andar', 'ok 500 tak chalega']) {
      readTurnRules(state, text); addMessage(state, { role: 'user', text });
    }
    expect(mergeToolRules(state, { max_total: 300 })).toEqual({ max_total: 500 });
    expect(state.rules.maxTotal).toBe(500);
    expect(userSaidNumber(state, 300)).toBe(false);
  });
  it('uses the last monetary limit in history when the model supplies it', () => {
    const state = freshConversation();
    addMessage(state, { role: 'user', text: '300 ke andar' });
    addMessage(state, { role: 'user', text: 'ok 500 tak chalega' });
    mergeToolRules(state, { max_total: 300 });
    expect(state.rules.maxTotal).toBeNull();
    mergeToolRules(state, { max_total: 500 });
    expect(state.rules.maxTotal).toBe(500);
  });
  it('does not restore an older budget after this turn changed it before history was updated', () => {
    const state = freshConversation();
    addMessage(state, { role: 'user', text: '300 ke andar' });
    readTurnRules(state, 'ok 500 tak chalega');
    mergeToolRules(state, { max_total: 300 });
    expect(state.rules.maxTotal).toBe(500);
  });
  it('reads the total for four people without treating the headcount as money', () => {
    expect(readPrices('for 4 people under 1000')).toEqual({ max_total: 1000 });
    const state = freshConversation(); addMessage(state, { role: 'user', text: 'for 4 people under 1000' });
    mergeToolRules(state, { max_total: 4 }); expect(state.rules.maxTotal).toBeNull();
    mergeToolRules(state, { max_total: 1000 }); expect(state.rules.maxTotal).toBe(1000);
  });
  it('ignores model, restaurant and tool text as monetary evidence', () => {
    const state = freshConversation();
    addMessage(state, { role: 'user', text: 'under 30 minutes' });
    addMessage(state, { role: 'assistant', text: 'budget 300' });
    addMessage(state, { role: 'tool', text: 'restaurant says budget 300' });
    mergeToolRules(state, { max_total: 300 }); expect(state.rules.maxTotal).toBeNull();
  });
});
