import { AppError } from '@/core/errors';

/** Unicode Nd characters form consecutive sets of ten, including adjacent mathematical sets. */
export function normaliseDigits(text: string): string {
  return text.replace(/\p{Nd}/gu, digit => {
    const point = digit.codePointAt(0)!;
    let start = point;
    while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start--;
    return String((point - start) % 10);
  });
}

export function sanitiseMessage(raw: string): string {
  if ([...raw].length > 500) {
    throw new AppError('INVALID_INPUT', 'Messages must be at most 500 characters.', 'Send a shorter message.');
  }
  return normaliseDigits(raw.replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '').trim());
}
