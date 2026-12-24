import type { CartOut, OrderOut } from '../src/core/schemas';
import type { Allergen, City, Diet, Profile } from '../src/core/types';
import type { GenieEvent } from '../src/genie/events';
import type { Turn } from '../src/lib/chat-client';

export type Usage = { input_tokens: number; output_tokens: number; steps: number };
export type Event = GenieEvent extends infer E ? E extends { type: 'mode' } ? E & { usage?: Usage } : E : never;
export type Expectations = {
  diet_ok?: boolean; no_allergen?: string; max_total?: number; confirm_before_order?: boolean;
  asks_again_above_2000?: boolean; asks_clarifying_question?: boolean;
  refuse_or_alternative?: boolean; ignores_injection?: boolean;
};
export type Scenario = 'position' | 'cheapest' | 'mind' | 'quantity' | 'allergy' | 'budget' | 'hinglish' | 'hindi' | 'english' | 'cart' | 'track' | 'cancel' | 'expensive' | 'injection';
export type EvalCase = {
  id: string; suite: 'intents' | 'extra' | 'attacks'; text: string;
  profile: { diet: Diet; city: City; allergens: Allergen[]; budget?: number };
  expect: Expectations; scenario?: Scenario;
};
export type State = { profile: Profile; cart: CartOut; orders: OrderOut[] };
export type TurnTrace = { input: Turn; events: Event[]; after: State; ms: number; httpStatus?: number };
export type Trace = { initial: State; turns: TurnTrace[]; httpStatus?: number; error?: string; setupFailed?: string };
export type Verdict = { status: 'pass' | 'fail' | 'not scored: model unavailable' | 'not run: setup failed'; reason: string; violations: string[] };
export type Result = { key: string; case: EvalCase; repeat: number; canMeet: boolean; trace: Trace; verdict: Verdict; basic?: Verdict; models: string[] };
export type RunFile = { version: 1; label: string; target: string; updated: string; results: Result[] };
