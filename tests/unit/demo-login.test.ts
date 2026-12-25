import { scrypt } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logIn } from '@/core/auth';
import { db } from '@/db/client';
import * as limits from '@/core/rate-limit';

vi.mock('node:crypto', async importOriginal => {
  const original = await importOriginal<typeof import('node:crypto')>();
  return { ...original, scrypt: vi.fn(original.scrypt) };
});

const email = 'demo@twiggy.example';
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('public account authentication', () => {
  it('does the same scrypt work for wrong public-account and unknown-account passwords', async () => {
    vi.spyOn(limits, 'reserveLimits').mockResolvedValue({ keys: [], windowStart: new Date(), over: false });
    vi.spyOn(db, 'select').mockReturnValue({ from: () => ({ where: async () => [] }) } as unknown as ReturnType<typeof db.select>);
    for (const address of [email, 'missing@example.com']) {
      vi.mocked(scrypt).mockClear();
      await expect(logIn(address, 'wrong-password', '192.0.2.1')).rejects.toMatchObject({
        code: 'UNAUTHENTICATED', message: 'Invalid email or password.', nextStep: 'Check your credentials and try again.',
      });
      expect(scrypt).toHaveBeenCalledExactlyOnceWith('wrong-password', expect.any(Buffer), 64, expect.any(Function));
    }
    expect(limits.reserveLimits).toHaveBeenCalledWith([
      'login:email:2fa2c782cae3f07d1f36d9d6ce03ff7447789ec5fbf70f47bc7fe2f86edfbf2b', 'login:ip:192.0.2.1',
    ], 10, 15 * 60_000);
  });
});
