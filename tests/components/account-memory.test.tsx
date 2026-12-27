// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Settings from '@/components/settings';
import { StoreProvider } from '@/components/store';
import { cart, profile } from './fixtures';
import { installDialogSupport } from './dialog-support';

vi.mock('next/navigation', () => ({ usePathname: () => '/account', useRouter: () => navigation }));
const navigation = { replace: vi.fn(), push: vi.fn() };
const saved = {
  items: [
    { id: 'name/1', kind: 'name', text: 'Asha' },
    { id: 'like', kind: 'like', text: '<b>Spicy dosa</b>' },
    { id: 'dislike', kind: 'dislike', text: 'Cold rice' },
    { id: 'person', kind: 'person', text: 'Ravi likes idli' },
    { id: 'note', kind: 'note', text: 'Lunch at noon' },
  ],
  last_chats: [{ at: '2026-12-26T12:00:00Z', text: 'Picked a dosa for lunch.' }],
};
let memory: typeof saved;
let failure: boolean;
let remove: (() => Promise<Response>) | undefined;
beforeEach(() => {
  installDialogSupport(); vi.clearAllMocks(); memory = structuredClone(saved); failure = false; remove = undefined;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/me') return Response.json(profile);
    if (url === '/api/cart') return Response.json(cart);
    if (url === '/api/tokens') return Response.json([]);
    if (url.startsWith('/api/chat/memory')) {
      if (failure) return Response.json({ error: { message: 'Memory unavailable.' } }, { status: 503 });
      if (init?.method === 'DELETE') return remove ? remove() : new Response(null, { status: 204 });
      return Response.json(memory);
    }
    throw new Error('Unexpected request: ' + url);
  }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function mount() { return render(<StoreProvider><Settings /></StoreProvider>); }
function panel() { return screen.getByRole('region', { name: 'What Genie remembers' }); }
it('lists grouped text, last chats and the memory link without interpreting HTML', async () => {
  const { container } = mount(); await screen.findByText('Ravi likes idli');
  expect(screen.getByRole('link', { name: 'What Genie remembers' }).getAttribute('href')).toBe('#memory');
  for (const name of ['Name', 'Likes', 'Dislikes', 'People', 'Notes', 'Last chats']) expect(within(panel()).getByRole('heading', { name })).toBeTruthy();
  expect(within(panel()).getByText('<b>Spicy dosa</b>')).toBeTruthy();
  expect(container.querySelector('#memory b')).toBeNull();
  expect(within(panel()).getByText('Picked a dosa for lunch.')).toBeTruthy();
  expect(panel().querySelector('time')?.dateTime).toBe('2026-12-26T12:00:00Z');
  expect(panel().textContent).toContain("Genie saves a short summary after each chat, so you don't have to repeat yourself. Diet and allergies always come from your food preferences.");
});
it('shows removing, encodes IDs and focuses the next Remove button', async () => {
  let resolve!: (value: Response) => void;
  remove = () => new Promise(r => { resolve = r; });
  mount(); const button = await screen.findByRole('button', { name: 'Remove Asha' }); button.focus(); fireEvent.click(button);
  expect((button as HTMLButtonElement).disabled).toBe(true); expect(within(panel()).getByText('Removing…')).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith('/api/chat/memory/name%2F1', expect.objectContaining({ method: 'DELETE' }));
  await act(async () => resolve(new Response(null, { status: 204 })));
  expect(screen.queryByRole('button', { name: 'Remove Asha' })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove <b>Spicy dosa</b>' })));
});
it('moves focus to the heading after removing the last memory item', async () => {
  memory = { items: [saved.items[0]], last_chats: [] }; mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Asha' }));
  await screen.findByText('Nothing saved yet. Chat with Genie and it will remember what matters.');
  expect(document.activeElement).toBe(within(panel()).getByRole('heading', { name: 'What Genie remembers' }));
});
it('confirms Forget everything, supports cancel, then clears items and last chats', async () => {
  mount(); await screen.findByText('Ravi likes idli');
  const button = screen.getByRole('button', { name: 'Forget everything' });
  button.focus(); fireEvent.click(button);
  let dialog = await screen.findByRole('dialog', { name: 'Forget everything?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Keep memories' }));
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  fireEvent.click(button); dialog = await screen.findByRole('dialog', { name: 'Forget everything?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Forget everything' }));
  await screen.findByText('Nothing saved yet. Chat with Genie and it will remember what matters.');
  expect(fetch).toHaveBeenCalledWith('/api/chat/memory', expect.objectContaining({ method: 'DELETE' }));
  expect(screen.queryByText('Picked a dosa for lunch.')).toBeNull();
});
it('shows loading and the empty state', async () => {
  memory = { items: [], last_chats: [] }; mount();
  expect(screen.getByText('Getting Genie’s memories…')).toBeTruthy();
  expect(await screen.findByText('Nothing saved yet. Chat with Genie and it will remember what matters.')).toBeTruthy();
});
it('retries load errors and keeps items when removing fails', async () => {
  failure = true; mount(); await screen.findByText('Memory unavailable.');
  failure = false; fireEvent.click(within(panel()).getByRole('button', { name: 'Try again' }));
  const button = await screen.findByRole('button', { name: 'Remove Asha' });
  failure = true; fireEvent.click(button); await screen.findByText('Memory unavailable.');
  expect((screen.getByRole('button', { name: 'Remove Asha' }) as HTMLButtonElement).disabled).toBe(false);
});
