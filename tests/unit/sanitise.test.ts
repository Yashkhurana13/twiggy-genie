import { expect, it } from 'vitest';
import { normaliseDigits, sanitiseMessage } from '@/genie/sanitise';

it.each([
  '0123456789', '०१२३४५६७८९', '٠١٢٣٤٥٦٧٨٩', '۰۱۲۳۴۵۶۷۸۹',
  '০১২৩৪৫৬৭৮৯', '௦௧௨௩௪௫௬௭௮௯', '๐๑๒๓๔๕๖๗๘๙', '０１２３４５６７８９',
  '𐒠𐒡𐒢𐒣𐒤𐒥𐒦𐒧𐒨𐒩', '𝟎𝟏𝟐𝟑𝟒𝟓𝟔𝟕𝟖𝟗', '𝟘𝟙𝟚𝟛𝟜𝟝𝟞𝟟𝟠𝟡',
  '𝟢𝟣𝟤𝟥𝟦𝟧𝟨𝟩𝟪𝟫', '𝟬𝟭𝟮𝟯𝟰𝟱𝟲𝟳𝟴𝟵', '𝟶𝟷𝟸𝟹𝟺𝟻𝟼𝟽𝟾𝟿',
])('normalises every decimal digit in %s', digits => {
  expect(normaliseDigits(digits)).toBe('0123456789');
});

it('leaves all non-decimal characters alone, including other kinds of numbers', () => {
  expect(normaliseDigits('  हाँ, नहीं। ₹३०० ² ② Ⅳ ½ 三 🍛\nＡ\u200b'))
    .toBe('  हाँ, नहीं। ₹300 ² ② Ⅳ ½ 三 🍛\nＡ\u200b');
});

it('normalises mixed-script incoming digits after checking the raw character limit', () => {
  expect(sanitiseMessage('  ₹३٠𝟘 के अंदर  ')).toBe('₹300 के अंदर');
  expect(sanitiseMessage('𝟘'.repeat(500))).toBe('0'.repeat(500));
  expect(() => sanitiseMessage('𝟘'.repeat(501))).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
});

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
