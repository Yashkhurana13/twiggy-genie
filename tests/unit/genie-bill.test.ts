import { describe, expect, it, vi } from 'vitest';
import { confirmationGate } from '@/genie/confirm-gate';
import { AppError } from '@/core/errors';
import { freshConversation, visibleConversation } from '@/genie/conversation';
import type { GenieEvent } from '@/genie/events';
import type { Turn } from '@/lib/chat-client';
import { cart, order } from '../components/fixtures';

function setup(needsAcknowledgement = false) {
  const state = freshConversation();
  state.pending = {
    bill: 'bill-A', stage: 'first',
    preview: { ...cart, total: needsAcknowledgement ? 2500 : cart.total, address: 'MG Road', confirmation_id: 'mcp-secret', expires_at: '2099-01-01T00:00:00.000Z', needs_acknowledgement: needsAcknowledgement, reasons: needsAcknowledgement ? ['ABOVE_2000'] : [] },
  };
  const events: GenieEvent[] = [];
  const call = vi.fn(async () => order);
  const renew = vi.fn(async () => {});
  const ctx = { state, call, renew, language: 'english' as const, emit: (event: GenieEvent) => events.push(event) };
  return { ctx, state, events, call, renew };
}

describe('confirmation belongs to the bill the customer saw', () => {
  it.each([
    { action: 'confirm', via: 'typed' },
    { text: 'yes', via: 'typed' },
    { text: 'haan', via: 'voice' },
    { action: 'confirm', via: 'typed', bill: 'old-tab' },
    { text: 'yes', via: 'typed', bill: 'old-tab' },
    { text: 'haan', via: 'voice', bill: 'old-tab' },
    { action: 'reject', via: 'typed', bill: 'old-tab' },
    { text: 'no', via: 'typed', bill: 'old-tab' },
  ] satisfies Turn[])('refreshes a missing or stale bill without accepting $text $action ($via)', async input => {
    const s = setup();
    expect(await confirmationGate(s.ctx, input)).toBe(true);
    expect(s.call).not.toHaveBeenCalled(); expect(s.renew).not.toHaveBeenCalled();
    const shown = s.events.find(event => event.type === 'preview');
    expect(shown).toMatchObject({ stage: 'first', preview: s.state.pending!.preview, bill: expect.any(String) });
    expect(shown!.bill).not.toBe('bill-A'); expect(shown!.bill).not.toBe('mcp-secret');
    expect(s.state.pending!.bill).toBe(shown!.bill);
    expect(s.events).toContainEqual({ type: 'text', text: expect.stringMatching(/bill.*changed|check.*bill/i) });
  });
  it('an old tab cannot approve a new bill, even after refreshing the old tab once', async () => {
    const s = setup(); s.state.pending!.bill = 'bill-B';
    await confirmationGate(s.ctx, { action: 'confirm', bill: 'bill-A', via: 'typed' });
    const refreshed = s.state.pending!.bill;
    await confirmationGate(s.ctx, { action: 'confirm', bill: 'bill-B', via: 'typed' });
    expect(s.call).not.toHaveBeenCalled(); expect(s.state.pending!.bill).not.toBe(refreshed);
    await confirmationGate(s.ctx, { action: 'confirm', bill: s.state.pending!.bill, via: 'typed' });
    expect(s.call).toHaveBeenCalledTimes(1);
  });
  it('replaying the first yes cannot supply the second yes for a ₹2,500 bill', async () => {
    const s = setup(true);
    await confirmationGate(s.ctx, { action: 'confirm', bill: 'bill-A', via: 'typed' });
    const second = s.state.pending!.bill;
    expect(s.state.pending!.stage).toBe('second'); expect(second).not.toBe('bill-A');
    expect(s.events).toContainEqual({ type: 'text', text: expect.stringContaining('₹2500') });
    await confirmationGate(s.ctx, { action: 'confirm', bill: 'bill-A', via: 'typed' });
    expect(s.call).not.toHaveBeenCalled(); expect(s.state.pending!.stage).toBe('second');
    expect(s.state.pending!.bill).not.toBe(second);
    await confirmationGate(s.ctx, { action: 'confirm', bill: s.state.pending!.bill, via: 'typed' });
    expect(s.call).toHaveBeenCalledWith('place_order', { confirmation_id: 'mcp-secret', acknowledge_total: 2500 });
  });
  it('a refused spoken second yes consumes its code; its replay cannot order', async () => {
    const s = setup(true);
    await confirmationGate(s.ctx, { text: 'yes', bill: 'bill-A', via: 'typed' });
    const spoken = s.state.pending!.bill;
    await confirmationGate(s.ctx, { text: 'yes', bill: spoken, via: 'voice' });
    expect(s.call).not.toHaveBeenCalled(); expect(s.state.pending!.bill).not.toBe(spoken);
    expect(s.events).toContainEqual({ type: 'text', text: expect.stringContaining('tap') });
    await confirmationGate(s.ctx, { action: 'confirm', bill: spoken, via: 'voice' });
    expect(s.call).not.toHaveBeenCalled();
    await confirmationGate(s.ctx, { action: 'confirm', bill: s.state.pending!.bill, via: 'voice' });
    expect(s.call).toHaveBeenCalledTimes(1);
  });
  it.each(['typed', 'voice'] as const)('accepts a matching first yes by %s and places only once on a double tap', async via => {
    const s = setup(); const input = { text: 'yes', bill: 'bill-A', via };
    await confirmationGate(s.ctx, input); await confirmationGate(s.ctx, input);
    expect(s.call).toHaveBeenCalledTimes(1); expect(s.state.pending).toBeNull();
    expect(s.events).toContainEqual({ type: 'text', text: expect.stringContaining('already have') });
  });
  it('a matching typed second yes still works', async () => {
    const s = setup(true);
    await confirmationGate(s.ctx, { text: 'yes', bill: 'bill-A', via: 'typed' });
    await confirmationGate(s.ctx, { text: 'yes', bill: s.state.pending!.bill, via: 'typed' });
    expect(s.call).toHaveBeenCalledTimes(1);
  });
  it('consumes a valid code even if the placement attempt fails', async () => {
    const s = setup(); s.call.mockRejectedValueOnce(new AppError('OVER_MAX_TOTAL'));
    await expect(confirmationGate(s.ctx, { action: 'confirm', bill: 'bill-A', via: 'typed' })).rejects.toMatchObject({ code: 'OVER_MAX_TOTAL' });
    expect(s.state.pending!.bill).not.toBe('bill-A');
    await confirmationGate(s.ctx, { action: 'confirm', bill: 'bill-A', via: 'typed' });
    expect(s.call).toHaveBeenCalledTimes(1);
    expect(s.events).toContainEqual({ type: 'preview', ...s.state.pending! });
  });
  it.each([undefined, 'bill-A'])('a typed no can safely dismiss the bill (code=%s)', async bill => {
    const s = setup();
    await confirmationGate(s.ctx, { text: 'no', bill, via: 'typed' });
    expect(s.state.pending).toBeNull(); expect(s.call).not.toHaveBeenCalled();
  });
  it('an edit with an old code is still an edit', async () => {
    const s = setup();
    expect(await confirmationGate(s.ctx, { text: 'yes but make it two', bill: 'old-tab', via: 'typed' })).toBe(false);
    expect(s.state.pending).toBeNull(); expect(s.call).not.toHaveBeenCalled();
  });
  it('restores the waiting code without putting it in message history', () => {
    const s = setup(); const restored = visibleConversation(s.state, cart);
    expect(restored.preview!.bill).toBe('bill-A'); expect(JSON.stringify(restored.messages)).not.toContain('bill-A');
  });
  it.each(['hinglish', 'hindi'] as const)('asks to check the changed bill in %s', async language => {
    const s = setup();
    await confirmationGate({ ...s.ctx, language }, { text: 'yes', via: 'typed' });
    expect(s.events).toContainEqual({ type: 'text', text: expect.stringMatching(language === 'hindi' ? /बिल.*देख/ : /Bill.*dekh/) });
    expect(s.call).not.toHaveBeenCalled();
  });
});
