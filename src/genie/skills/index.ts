import { voice } from './voice';
import { findFood } from './find-food';
import { changeCart } from './change-cart';
import { afterOrder } from './after-order';
import { nothingFound } from './nothing-found';

export const SKILLS = {
  voice, 'find-food': findFood, 'change-cart': changeCart,
  'after-order': afterOrder, 'nothing-found': nothingFound,
} as const;
