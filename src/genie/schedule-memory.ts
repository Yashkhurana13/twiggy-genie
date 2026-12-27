import { after } from 'next/server';

export function scheduleMemory(task: () => Promise<void>): void {
  try { after(task); } catch { /* Pending memory can retry next time. */ }
}
