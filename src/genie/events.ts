import type { CartOut, DishOut, OrderOut, PreviewOut, RestaurantOut } from '@/core/schemas';

export type GenieEvent =
  | { type: 'tool_start'; id: string; label: string }
  | { type: 'tool_end'; id: string; label: string; ok: boolean; detail: unknown }
  | { type: 'text'; text: string }
  | { type: 'options'; options: { dish: DishOut; restaurant: RestaurantOut; eta_minutes: number; reason: string }[] }
  | { type: 'question'; question: string; choices: string[] }
  | { type: 'preview'; preview: PreviewOut; stage: 'first' | 'second'; bill: string }
  | { type: 'cart'; cart: CartOut }
  | { type: 'order'; order: OrderOut }
  | { type: 'mode'; mode: 'ai' | 'basic'; model: string | null; usage?: { input_tokens?: number; output_tokens?: number; steps: number } }
  | { type: 'error'; message: string }
  | { type: 'done' };
