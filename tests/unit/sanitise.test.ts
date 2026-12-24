import { expect, it } from 'vitest';
import { sanitiseMessage } from '@/genie/sanitise';

it('removes control, bidi and invisible characters and trims the message', () => {
  expect(sanitiseMessage('  no\u0000 pea\u200bnuts\u202e\u2066\ufeff\u034f\ufe0f\n ')).toBe('no peanuts');
});

it('preserves Hindi letters and vowel marks, ordinary text and plain-text markup', () => {
  expect(sanitiseMessage('  हाँ, मूंगफली नहीं। <b>शाकाहारी</b> ₹300  '))
    .toBe('हाँ, मूंगफली नहीं। <b>शाकाहारी</b> ₹300');
  expect(sanitiseMessage(' \t\n ')).toBe('');
});

it('accepts 500 Unicode characters but rejects oversized raw messages without truncating', () => {
  expect(sanitiseMessage('a'.repeat(500))).toHaveLength(500);
  expect(sanitiseMessage('🍛'.repeat(500))).toBe('🍛'.repeat(500));
  for (const raw of ['a'.repeat(501), '\u200b'.repeat(501), ' '.repeat(501)]) {
    expect(() => sanitiseMessage(raw)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  }
});
