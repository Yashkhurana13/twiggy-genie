// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import ChatMessage from '@/components/chat-message';
import type { GenieEvent } from '@/genie/events';
import { cart, dish, restaurant } from './fixtures';

afterEach(cleanup);

it('numbers food options in spoken order and keeps each Choose action tied to its dish', () => {
  const onSend = vi.fn();
  render(<ChatMessage disabled={false} onSend={onSend} message={{ id: 1, turn: 1, event: {
    type: 'options', options: ['First dosa', 'Second dosa', 'Third dosa'].map((name, index) => ({
      dish: { ...dish, id: `D${index}`, name }, restaurant, eta_minutes: 25, reason: 'Quick and spicy',
    })),
  } }} />);
  const options = within(screen.getByRole('list', { name: 'Food options' })).getAllByRole('listitem');
  expect(options).toHaveLength(3);
  options.forEach((option, index) => {
    expect(within(option).getByText(`${index + 1}`)).toBeTruthy();
    expect(within(option).getByRole('img', { name: 'Vegetarian' })).toBeTruthy();
    expect(within(option).getByLabelText('4.5 out of 5')).toBeTruthy();
    expect(within(option).getByText('Contains gluten')).toBeTruthy();
    fireEvent.click(within(option).getByRole('button', { name: /Choose .* from Dosa stall, ₹343, 25 minutes/ }));
    expect(onSend).toHaveBeenLastCalledWith({ choose_dish_id: `D${index}`, via: 'typed' });
  });
});

it.each([272, 2340])('shows the actual ₹%s bill amount and sends only its bill token', total => {
  const onSend = vi.fn();
  render(<ChatMessage disabled={false} onSend={onSend} message={{ id: 1, turn: 1, event: {
    type: 'preview', stage: 'first', bill: 'visible-bill', preview: { ...cart,
      items: [{ dish: { ...dish, price: total }, quantity: 1, line_total: total }], total,
      address: 'MG Road', confirmation_id: 'private-id', expires_at: new Date(Date.now() + 600000).toISOString(),
      needs_acknowledgement: total > 2000, reasons: total > 2000 ? ['ABOVE_2000'] : [],
    },
  } }} />);
  const bill = screen.getByRole('region', { name: 'Check your order' });
  const amount = total === 272 ? '₹272' : '₹2,340';
  expect(within(bill).getByText('To pay').parentElement?.textContent).toBe(`To pay${amount}`);
  expect(within(bill).getByText('To: MG Road')).toBeTruthy();
  expect(bill.querySelector('img')?.getAttribute('src')).toBe('/food/mysore-masala-dosa-800.webp');
  expect(within(bill).getByText('Preview release. Payments and deliveries are simulated.')).toBeTruthy();
  fireEvent.click(within(bill).getByRole('button', { name: `Place order · ${amount}` }));
  expect(onSend).toHaveBeenLastCalledWith({ action: 'confirm', bill: 'visible-bill', via: 'typed' });
  fireEvent.click(within(bill).getByRole('button', { name: 'Cancel preview' }));
  expect(within(bill).getByRole('button', { name: 'Cancel preview' }).textContent).toBe('Not now');
  expect(onSend).toHaveBeenLastCalledWith({ action: 'reject', bill: 'visible-bill', via: 'typed' });
  expect(bill.textContent).not.toContain('private-id');
});

it('keeps the exact amount and button-only warning on the second confirmation', () => {
  render(<ChatMessage disabled={false} onSend={vi.fn()} message={{ id: 1, turn: 1, event: {
    type: 'preview', stage: 'second', bill: 'bill', preview: { ...cart, total: 2340,
      address: 'MG Road', confirmation_id: 'private', expires_at: new Date(Date.now() + 600000).toISOString(),
      needs_acknowledgement: true, reasons: ['ABOVE_2000'],
    },
  } }} />);
  expect(screen.getByRole('button', { name: 'Yes, order for ₹2,340' })).toBeTruthy();
  expect(screen.getByText('One more yes for ₹2,340')).toBeTruthy();
  expect(screen.getByText('Tap the button to confirm. A spoken yes won’t place this order.')).toBeTruthy();
});

it.each([
  { label: 'Found 8 places', detail: { count: 8, private: 'secret' }, expected: '8 dishes' },
  { label: 'Updated your cart', detail: { items: 2, total: 272 }, expected: '2 items, ₹272' },
])('keeps $label as one quiet expandable summary with the existing safe details', ({ label, detail, expected }) => {
  const event: GenieEvent = { type: 'tool_end', id: 'tool', ok: true, label, detail };
  render(<ChatMessage disabled={false} onSend={vi.fn()} message={{ id: 1, turn: 1, event }} />);
  const summary = screen.getByText(label).closest('summary')!;
  expect(summary.querySelector('svg path')?.getAttribute('d')).toBe('m5 12 4 4L19 6');
  const disclosure = summary.closest('details')!;
  expect(disclosure.open).toBe(false);
  fireEvent.click(summary);
  expect(disclosure.open).toBe(true);
  expect(within(disclosure).getByText(expected)).toBeTruthy();
  expect(disclosure.textContent).not.toContain('secret');
});
