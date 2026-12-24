import { describe, expect, it } from 'vitest';
import { ORDER_STATUS_THRESHOLDS, statusAt, timeline } from '@/core/order-status';

const placedAt = new Date('2026-12-25T12:00:00.000Z');
const at = (seconds: number) => new Date(placedAt.getTime() + seconds * 1000);

describe('statusAt', () => {
  it.each([
    [0, 'PLACED'], [19, 'PLACED'], [20, 'ACCEPTED'], [59, 'ACCEPTED'],
    [60, 'PREPARING'], [119, 'PREPARING'], [120, 'OUT_FOR_DELIVERY'],
    [239, 'OUT_FOR_DELIVERY'], [240, 'DELIVERED'], [1000, 'DELIVERED'],
  ] as const)('at %s seconds returns %s', (seconds, status) => {
    expect(statusAt(placedAt, null, at(seconds))).toBe(status);
  });

  it('uses the exported thresholds for each transition', () => {
    expect(ORDER_STATUS_THRESHOLDS).toHaveLength(5);
    for (const { seconds, status } of ORDER_STATUS_THRESHOLDS) {
      expect(statusAt(placedAt, null, at(seconds))).toBe(status);
      if (seconds > 0) expect(statusAt(placedAt, null, at(seconds - 0.001))).not.toBe(status);
    }
  });

  it('keeps cancellation final and respects the supplied time', () => {
    expect(statusAt(placedAt, at(59), at(59))).toBe('CANCELLED');
    expect(statusAt(placedAt, at(59), at(240))).toBe('CANCELLED');
    expect(statusAt(placedAt, at(59), at(20))).toBe('ACCEPTED');
  });
});

describe('timeline', () => {
  const full = [
    { status: 'PLACED', at: '2026-12-25T12:00:00.000Z' },
    { status: 'ACCEPTED', at: '2026-12-25T12:00:20.000Z' },
    { status: 'PREPARING', at: '2026-12-25T12:01:00.000Z' },
    { status: 'OUT_FOR_DELIVERY', at: '2026-12-25T12:02:00.000Z' },
    { status: 'DELIVERED', at: '2026-12-25T12:04:00.000Z' },
  ];

  it.each([[0, 1], [19, 1], [20, 2], [59, 2], [60, 3], [119, 3], [120, 4], [239, 4], [240, 5]])(
    'at %s seconds includes only %s reached transitions with their scheduled times', (seconds, count) => {
      expect(timeline(placedAt, null, at(seconds))).toEqual(full.slice(0, count));
    },
  );

  it('ends at cancellation without later status transitions', () => {
    expect(timeline(placedAt, at(59), at(240))).toEqual([
      ...full.slice(0, 2), { status: 'CANCELLED', at: '2026-12-25T12:00:59.000Z' },
    ]);
    expect(timeline(placedAt, at(0), at(240))).toEqual([
      full[0], { status: 'CANCELLED', at: '2026-12-25T12:00:00.000Z' },
    ]);
  });

  it('does not include a future cancellation or change input dates', () => {
    const cancelledAt = at(59);
    const now = at(20);
    const before = [placedAt, cancelledAt, now].map((date) => date.toISOString());
    expect(timeline(placedAt, cancelledAt, now)).toEqual(full.slice(0, 2));
    expect([placedAt, cancelledAt, now].map((date) => date.toISOString())).toEqual(before);
  });
});
