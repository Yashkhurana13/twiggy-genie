import type { TurnTools } from './local-tools';

const greetings = new Set(['hi', 'hello', 'hey', 'hi there', 'hello there', 'hi bhai', 'hello bhai', 'aur bhai', 'kaise ho', 'aur kaise ho', 'how are you', 'how is it going', 'whats up', 'namaste', 'नमस्ते', 'कैसे हो']);
const thanks = new Set(['thanks', 'thank you', 'thank you so much', 'shukriya', 'dhanyavaad', 'धन्यवाद', 'शुक्रिया']);
const copy = {
  english: { hello: 'Hey! Good to see you.', thanks: 'Anytime!', question: 'What sounds good today?' },
  hinglish: { hello: 'Arre, hello! Sab badhiya.', thanks: 'Kabhi bhi!', question: 'Aaj kya khane ka mann hai?' },
  hindi: { hello: 'नमस्ते! स्वागत है।', thanks: 'ज़रूर!', question: 'आज क्या खाने का मन है?' },
};

export function asksForFood(text: string): boolean {
  return /\b(?:show|find|search|add|order|reorder|change|replace|remove|get|give|bring|recommend|suggest|choose|select|buy|place|go back|i (?:want|need|would like)|i[’']d like|dikhao|dikha|dhoondo|mangwao|mangao|badlo|hatao|jodo|karo|kardo|lao|chahiye)\b|दिखा|खोजो|ढूंढो|जोड़ो|जोड़ दो|ऑर्डर|मंगवा|बदलो|हटाओ|चाहिए/iu.test(text);
}

export function smallTalk(tools: TurnTools, text: string): boolean {
  const phrase = text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
  const preference = /^(?:remember(?: that)?\s+)?(?:i (?:hate|dislike|don['’]?t like|do not like|like|love|prefer|never eat|always want)|my (?:mother|father|mom|dad|sister|brother|friend|wife|husband) (?:doesn['’]?t like|does not like|hates|likes|loves))\b/iu.test(text)
    || /^(?:mujhe\s+)?[\p{L}\p{M} ]+ (?:pasand (?:nahi|nahin)(?: hai)?|पसंद नहीं(?: है)?)\s*[.!।]?$/iu.test(text);
  if (preference && !asksForFood(text) && !/[?？]|\b(?:what|which|how|kya)\b|क्या|कौन/iu.test(text)) {
    tools.say({ english: 'Got it, I’ll keep that in mind.', hinglish: 'Samajh gaya, main yeh dhyaan mein rakhunga.', hindi: 'समझ गया, मैं यह ध्यान में रखूँगा।' }[tools.state.language]);
    tools.ended = true;
    return true;
  }
  if (!greetings.has(phrase) && !thanks.has(phrase)) return false;
  const lines = copy[tools.state.language];
  if (greetings.has(phrase) && !tools.state.messages.some(m => m.role === 'assistant')) {
    const introduction = {
      english: "Hi! I'm Genie, Twiggy's AI food assistant. How can I help you today?",
      hinglish: 'Hi! Main Genie hoon, Twiggy ki AI food assistant. Main aapki kya madad kar sakti hoon?',
      hindi: 'नमस्ते, मैं जिनी हूँ, Twiggy की AI फ़ूड असिस्टेंट। आज मैं आपकी क्या मदद कर सकती हूँ?',
    }[tools.state.language];
    tools.askUser({ question: introduction, choices: [] });
    return true;
  }
  const warm = thanks.has(phrase) ? lines.thanks : lines.hello;
  if (tools.state.clarifyStreak) tools.say(warm);
  else tools.askUser({ question: `${warm} ${lines.question}`, choices: [] });
  return true;
}
