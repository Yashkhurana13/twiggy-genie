// USD per million tokens. Null entries are intentionally excluded from estimates.
export const prices: Record<string, { input: number | null; output: number | null; source: string; checked: string; note?: string }> = {
  'google:gemini-3.5-flash-lite': { input: 0.30, output: 2.50, source: 'https://ai.google.dev/gemini-api/docs/pricing', checked: '2026-12-25' },
  'google:gemini-3.1-flash-lite': { input: 0.25, output: 1.50, source: 'https://ai.google.dev/gemini-api/docs/pricing', checked: '2026-12-25' },
  'groq:openai/gpt-oss-120b': { input: null, output: null, source: 'https://groq.com/pricing', checked: '2026-12-25', note: 'official pages disagree' },
  'groq:openai/gpt-oss-20b': { input: null, output: null, source: 'https://groq.com/pricing', checked: '2026-12-25', note: 'official pages disagree' },
  'groq:qwen/qwen3.8-27b': { input: null, output: null, source: 'https://groq.com/pricing', checked: '2026-12-25', note: 'no price found' },
};
export function paidEstimate(model: string, input: number, output: number): number | 'price not set' {
  const price = prices[model];
  return price?.input == null || price.output == null ? 'price not set' : (price.input * input + price.output * output) / 1_000_000;
}
