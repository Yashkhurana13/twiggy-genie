import { AppError } from '@/core/errors';

export function sanitiseMessage(raw: string): string {
  if ([...raw].length > 500) {
    throw new AppError('INVALID_INPUT', 'Messages must be at most 500 characters.', 'Send a shorter message.');
  }
  return raw.replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '').trim();
}
