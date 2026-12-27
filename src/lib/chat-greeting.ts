export const fallbackGreeting = {
  english: "Hi, I'm Genie, Twiggy's AI food assistant. How can I help you today?",
  hindi: 'नमस्ते, मैं जिनी हूँ, Twiggy की AI फ़ूड असिस्टेंट। आज मैं आपकी क्या मदद कर सकती हूँ?',
};

export function chatGreeting(value: unknown): typeof fallbackGreeting {
  const greeting = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return {
    english: typeof greeting.english === 'string' && greeting.english.trim() ? greeting.english : fallbackGreeting.english,
    hindi: typeof greeting.hindi === 'string' && greeting.hindi.trim() ? greeting.hindi : fallbackGreeting.hindi,
  };
}
