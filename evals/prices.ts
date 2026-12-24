// Source URLs identify the pricing pages; offline on 2026-12-25, so no paid
// prices or exchange rate could be confirmed. Null means "price not set".
// Values, when confirmed, are INR per million tokens. Actual demo cost is ₹0.
export const prices: Record<string, { input: number | null; output: number | null; source: string; checked: string }> = {
  'gemini-flash-lite': { input: null, output: null, source: 'https://ai.google.dev/gemini-api/docs/pricing', checked: '2026-12-25 (offline; unverified)' },
  'openai/gpt-oss-120b': { input: null, output: null, source: 'https://groq.com/pricing', checked: '2026-12-25 (offline; unverified)' },
  'openrouter/free': { input: null, output: null, source: 'https://openrouter.ai/pricing', checked: '2026-12-25 (offline; unverified)' },
};
export function paidEstimate(model: string, input: number, output: number): number | 'price not set' {
  const price = prices[model];
  return price?.input == null || price.output == null ? 'price not set' : (price.input * input + price.output * output) / 1_000_000;
}
