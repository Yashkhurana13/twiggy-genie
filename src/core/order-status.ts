import type { OrderStatus } from './types';

export const ORDER_STATUS_THRESHOLDS = [
  { seconds: 0, status: 'PLACED' },
  { seconds: 20, status: 'ACCEPTED' },
  { seconds: 60, status: 'PREPARING' },
  { seconds: 120, status: 'OUT_FOR_DELIVERY' },
  { seconds: 240, status: 'DELIVERED' },
] as const;

export function statusAt(placedAt: Date, cancelledAt: Date | null, now: Date): OrderStatus {
  if (cancelledAt !== null && cancelledAt.getTime() <= now.getTime()) return 'CANCELLED';
  const elapsedSeconds = (now.getTime() - placedAt.getTime()) / 1000;
  let status: OrderStatus = 'PLACED';
  for (const threshold of ORDER_STATUS_THRESHOLDS) {
    if (elapsedSeconds < threshold.seconds) break;
    status = threshold.status;
  }
  return status;
}

export function timeline(
  placedAt: Date,
  cancelledAt: Date | null,
  now: Date,
): { status: OrderStatus; at: string }[] {
  const end = Math.min(now.getTime(), cancelledAt?.getTime() ?? Infinity);
  const events: { status: OrderStatus; at: string }[] = [];
  for (const { seconds, status } of ORDER_STATUS_THRESHOLDS) {
    const time = placedAt.getTime() + seconds * 1000;
    if (time > end) break;
    events.push({ status, at: new Date(time).toISOString() });
  }
  if (cancelledAt !== null && cancelledAt.getTime() <= now.getTime()) {
    events.push({ status: 'CANCELLED', at: cancelledAt.toISOString() });
  }
  return events;
}
