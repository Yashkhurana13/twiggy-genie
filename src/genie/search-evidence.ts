import type { RecentMessage } from './conversation';

const spice = new Set('spice spicy spicier spiciest hot mild milder mildest bland teekha teekhi teekhe tikha tikhi chatpata chatpati halka halki light masaledar मसालेदार तीखा तीखी तीखे हल्का हल्की फीका कमतीखा'.split(' '));
const time = new Set('time minute minutes min mins hour hours hr hrs hurry quick quickly fast faster fastest soon asap rush urgent now early jaldi fatafat turant abhi जल्दी फटाफट तुरंत अभी मिनट घंटे घंटा समय'.split(' '));
const rating = new Set('best top rated rating ratings highest good great excellent accha achha acha achhi acchi badhiya badiya अच्छा अच्छी अच्छे बढ़िया बेहतरीन रेटिंग टॉप'.split(' '));
const supportedBy = { min_spice: spice, max_spice: spice, max_eta_minutes: time, min_rating: rating };

/** Provider examples, assistant replies and tool data cannot supply a user's preference. */
export function dropInventedFilters(args: Record<string, unknown>, messages: RecentMessage[]): void {
  const words = new Set(messages.filter(message => message.role === 'user').flatMap(message => message.text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []));
  for (const [field, evidence] of Object.entries(supportedBy)) {
    if (![...evidence].some(word => words.has(word))) delete args[field];
  }
}
