// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Chat from '@/components/chat';
import { StoreProvider, useStore } from '@/components/store';
import type { GenieEvent } from '@/genie/events';
import { cart, order, profile } from './fixtures';
import { installDialogSupport } from './dialog-support';

vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ replace: vi.fn() }) }));

class Microphone {
  static latest: Microphone;
  lang = ''; interimResults = false; continuous = false;
  onresult: ((event: { results: { transcript: string }[][] }) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  abort = vi.fn();
  constructor() { Microphone.latest = this; }
}
class Utterance {
  lang = ''; onend: (() => void) | null = null; onerror: (() => void) | null = null;
  constructor(public text: string) {}
}
let emit: (event: GenieEvent) => void;
let streamSignal: AbortSignal | null | undefined;
let account: typeof profile | null;
const synthesis = {
  speaking: false, pending: false,
  speak: vi.fn<(utterance: Utterance) => void>(() => { synthesis.speaking = true; }),
  cancel: vi.fn(() => { synthesis.speaking = false; synthesis.pending = false; }),
};
function Controls() {
  const { openGenie, closeGenie, refreshUser, user } = useStore();
  return <><button onClick={() => openGenie()}>Open panel</button><button onClick={closeGenie}>Close elsewhere</button><button onClick={() => void refreshUser()}>Refresh account</button><span aria-label="Current account">{user?.userId ?? 'signed out'}</span></>;
}
async function mount() {
  const view = render(<StoreProvider><Controls /><Chat /></StoreProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  await screen.findByRole('textbox', { name: 'Message Genie' });
  return view;
}
async function send() {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Dosa please' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(emit).toBeTypeOf('function'));
}
async function reply(...events: GenieEvent[]) { await act(async () => events.forEach(event => emit(event))); }
const routes = ['close button', 'Escape', 'another component', 'phone cart link'] as const;
function close(route: typeof routes[number]) {
  if (route === 'Escape') fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  else if (route === 'another component') fireEvent.click(screen.getByRole('button', { name: 'Close elsewhere' }));
  else if (route === 'phone cart link') {
    // Observe the panel close without asking jsdom to navigate.
    const link = screen.getByRole('link', { name: /View cart,/ });
    link.addEventListener('click', event => event.preventDefault());
    fireEvent.click(link);
  } else fireEvent.click(screen.getByRole('button', { name: 'Close Genie' }));
}
beforeEach(() => {
  installDialogSupport();
  localStorage.setItem('twiggy:voice-consent-v3', 'accepted');
  vi.clearAllMocks(); synthesis.speaking = false; synthesis.pending = false;
  emit = undefined!; streamSignal = undefined;
  account = profile;
  vi.stubGlobal('SpeechRecognition', Microphone);
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
  vi.stubGlobal('speechSynthesis', synthesis);
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/voice/speak') return Response.json({ text: 'First sentence.', language: 'en-IN' });
    if (url === '/api/me') return account ? Response.json(account) : Response.json({ error: { message: 'Sign in.' } }, { status: 401 });
    if (url === '/api/cart') return Response.json(cart);
    if (url === '/api/chat' && init?.method === 'POST') {
      streamSignal = init.signal;
      return new Response(new ReadableStream({ start(controller) {
        emit = event => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
      } }));
    }
    if (url === '/api/chat') return Response.json({ messages: [], options: [], question: null, preview: null, order: null, cart });
    throw new Error(`Unexpected fetch: ${url}`);
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function resetResponses(respond: (init: RequestInit) => Response | Promise<Response>) {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((url, init) => url === '/api/chat' && init?.method === 'DELETE' ? Promise.resolve(respond(init)) : original(url, init));
}
function conflict() { return Response.json({ error: { message: 'Genie is still finishing your last message.', next_step: 'Try again in a moment.' } }, { status: 409 }); }
async function advance(ms = 0) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function confirmOrder(kind: 'button' | 'second button' | 'text' | 'choice' | 'text without preview' = 'button') {
  if (kind !== 'text without preview') {
    await send();
    await reply({ type: 'preview', stage: kind === 'second button' ? 'second' : 'first', bill: 'bill-1', preview: {
      ...cart, address: 'MG Road', confirmation_id: 'private-confirmation', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: kind === 'second button', reasons: [],
    } }, ...(kind === 'choice' ? [{ type: 'question' as const, question: 'Ready to order?', choices: ['Yes', 'No'] }] : []), { type: 'done' });
  }
  emit = undefined!;
  if (kind === 'button' || kind === 'second button') fireEvent.click(screen.getByRole('button', { name: kind === 'button' ? 'Place order · ₹343' : 'Yes, order for ₹343' }));
  else if (kind === 'choice') fireEvent.click(screen.getByRole('button', { name: /^Yes$/ }));
  else {
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'haan ji' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  }
  await waitFor(() => expect(emit).toBeTypeOf('function'));
}

it.each(routes.flatMap(route => (['retry', 'order', 'DELETE'] as const).map(phase => [phase, route] as const)))('cancels a pending %s reset via %s and ignores late work after reopening', async (phase, route) => {
  await mount();
  if (phase === 'order') await confirmOrder(); else { await send(); await reply({ type: 'text', text: 'Keep this conversation.' }); }
  vi.useFakeTimers();
  const deletion = deferred<Response>();
  const deleteRequest = vi.fn<(init: RequestInit) => Response | Promise<Response>>(() => phase === 'retry' ? conflict() : deletion.promise);
  resetResponses(deleteRequest);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  await advance();
  const lateReply = emit;
  const changed = vi.spyOn(window, 'dispatchEvent');
  const deleteSignal = deleteRequest.mock.calls[0]?.[0]?.signal;
  close(route);
  expect(streamSignal?.aborted).toBe(true);
  if (deleteSignal) expect(deleteSignal.aborted).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
  expect((screen.getByRole('button', { name: 'New chat' }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.queryByText('Finishing your order first…')).toBeNull();
  await act(async () => {
    lateReply({ type: 'order', order }); lateReply({ type: 'done' });
    deletion.resolve(new Response(null, { status: 204 }));
  });
  await advance(40_000);
  expect(deleteRequest).toHaveBeenCalledTimes(phase === 'order' ? 0 : 1);
  expect(changed.mock.calls.some(([event]) => event.type === 'twiggy:orders-changed')).toBe(false);
  expect(screen.getByText('Dosa please')).toBeTruthy();
  expect(screen.queryByText('What do you feel like eating?')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each((['sign out', 'account change'] as const).flatMap(identity => (['retry', 'order', 'DELETE'] as const).map(phase => [identity, phase] as const)))('cancels on %s during %s without applying late results or errors', async (identity, phase) => {
  await mount();
  if (phase === 'order') await confirmOrder(); else await send();
  vi.useFakeTimers();
  const deletion = deferred<Response>();
  const deleteRequest = vi.fn<(init: RequestInit) => Response | Promise<Response>>(() => phase === 'retry' ? conflict() : deletion.promise);
  resetResponses(deleteRequest);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  await advance();
  const changed = vi.spyOn(window, 'dispatchEvent');
  account = identity === 'sign out' ? null : { ...profile, userId: 'another-account', name: 'Another person' };
  if (identity === 'sign out') act(() => window.dispatchEvent(new Event('twiggy:identity')));
  else fireEvent.click(screen.getByRole('button', { name: 'Refresh account' }));
  await advance();
  expect(screen.getByLabelText('Current account').textContent).toBe(identity === 'sign out' ? 'signed out' : 'another-account');
  expect(streamSignal?.aborted).toBe(true);
  const deleteSignal = deleteRequest.mock.calls[0]?.[0]?.signal;
  if (deleteSignal) expect(deleteSignal.aborted).toBe(true);
  await act(async () => {
    emit({ type: 'order', order }); emit({ type: 'done' });
    if (phase === 'DELETE') deletion.reject(new Error('Late reset error'));
  });
  await advance(40_000);
  expect(deleteRequest).toHaveBeenCalledTimes(phase === 'order' ? 0 : 1);
  expect(changed.mock.calls.some(([event]) => event.type === 'twiggy:orders-changed')).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
  if (identity === 'account change') {
    expect(screen.getByText('Dosa please')).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'New chat' }) as HTMLButtonElement).disabled).toBe(false);
  }
});

it('does not let a cancelled DELETE clear a newer turn or release its busy state', async () => {
  await mount(); await send();
  const abandonedReply = emit;
  vi.useFakeTimers();
  const deletion = deferred<Response>(); resetResponses(() => deletion.promise);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  close('another component');
  fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Idli instead' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await act(async () => { abandonedReply({ type: 'done' }); deletion.resolve(new Response(null, { status: 204 })); });
  expect(screen.getByText('Idli instead')).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true);
  await reply({ type: 'text', text: 'Fresh idli.' }, { type: 'done' });
  expect(screen.getByText('Fresh idli.')).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
});

it('stops reset retries on unmount', async () => {
  const view = await mount(); await send();
  vi.useFakeTimers();
  const deleteRequest = vi.fn(() => conflict()); resetResponses(deleteRequest);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' })); await advance();
  view.unmount(); await advance(40_000);
  expect(deleteRequest).toHaveBeenCalledOnce();
});

it('stops waiting for an unfinished order after 20 seconds, then gives the reset its retry budget', async () => {
  await mount(); await confirmOrder();
  vi.useFakeTimers();
  const deleteRequest = vi.fn(() => conflict()); resetResponses(deleteRequest);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  await advance(19_999);
  expect(deleteRequest).not.toHaveBeenCalled(); expect(streamSignal?.aborted).toBe(false);
  await advance(1);
  expect(deleteRequest).toHaveBeenCalledOnce(); expect(streamSignal?.aborted).toBe(true);
  expect(screen.queryByText('Finishing your order first…')).toBeNull();
  await advance(14_699);
  expect(screen.queryByRole('alert')).toBeNull();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true);
  await advance(1);
  expect(screen.getByRole('alert').textContent).toContain('still finishing your last message');
  expect(screen.getByText('Dosa please')).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
  expect((screen.getByRole('button', { name: 'New chat' }) as HTMLButtonElement).disabled).toBe(false);
  expect(deleteRequest).toHaveBeenCalledTimes(12);
  await advance(40_000); expect(deleteRequest).toHaveBeenCalledTimes(12);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Check my order' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await reply({ type: 'text', text: 'Your chat still works.' }, { type: 'done' });
  expect(screen.getByText('Your chat still works.')).toBeTruthy();
});

it('keeps a finished order visible and actionable if the subsequent reset fails', async () => {
  class Events extends EventTarget { close = vi.fn(); }
  vi.stubGlobal('EventSource', Events);
  await mount(); await confirmOrder();
  vi.useFakeTimers();
  resetResponses(() => Response.json({ error: { message: 'Reset failed.' } }, { status: 500 }));
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  await reply({ type: 'order', order }, { type: 'done' });
  expect(screen.getByRole('alert').textContent).toContain('Reset failed.');
  expect((screen.getByRole('button', { name: 'Cancel order' }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByText('Dosa please')).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
  expect(screen.queryByText('Finishing your order first…')).toBeNull();
});

it('can try New chat again after an order wait times out and reset fails, without waiting for the aborted turn again', async () => {
  await mount(); await confirmOrder();
  vi.useFakeTimers();
  const deleteRequest = vi.fn(() => Response.json({ error: { message: 'Reset failed.' } }, { status: 500 }));
  resetResponses(deleteRequest);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  await advance(20_000);
  expect(screen.getByRole('alert').textContent).toContain('Reset failed.');
  expect(streamSignal?.aborted).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  await advance();
  expect(deleteRequest).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('Finishing your order first…')).toBeNull();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
});

it.each(([401, 403, 429, 500, 'network'] as const).flatMap(failure => [false, true].map(afterConflict => [failure, afterConflict] as const)))('shows reset failure %s immediately (after conflict: %s) and keeps the conversation usable', async (failure, afterConflict) => {
  await mount(); await send(); await reply({ type: 'text', text: 'Keep the reply.' }, { type: 'done' });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep my draft' } });
  vi.useFakeTimers();
  let first = true;
  const deleteRequest = vi.fn(() => {
    if (afterConflict && first) { first = false; return conflict(); }
    return failure === 'network' ? Promise.reject(new TypeError('Connection lost')) : Response.json({ error: { message: 'Reset was refused.' } }, { status: failure });
  });
  resetResponses(deleteRequest);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' })); await advance();
  if (afterConflict) { expect(screen.queryByRole('alert')).toBeNull(); await advance(400); }
  expect(screen.getByRole('alert').textContent).toContain(failure === 401 ? 'Your session expired.' : failure === 'network' ? 'Connection lost' : 'Reset was refused.');
  expect(screen.getByText('Keep the reply.')).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Keep my draft');
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
  expect((screen.getByRole('button', { name: 'New chat' }) as HTMLButtonElement).disabled).toBe(false);
  await advance(40_000); expect(deleteRequest).toHaveBeenCalledTimes(afterConflict ? 2 : 1);
});

it.each(['microphone', 'speech'] as const)('stops %s immediately when New chat is pressed, before reset finishes', async voice => {
  await mount();
  if (voice === 'microphone') fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
  else {
    fireEvent.click(screen.getByText('Voice settings')); fireEvent.click(screen.getByRole('checkbox', { name: 'Read replies aloud' }));
    await send(); await reply({ type: 'text', text: 'First sentence.' }, { type: 'done' });
    expect(synthesis.speak).toHaveBeenCalledOnce(); synthesis.cancel.mockClear();
  }
  vi.useFakeTimers();
  const deletion = deferred<Response>(); resetResponses(() => deletion.promise);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  if (voice === 'microphone') expect(Microphone.latest.abort).toHaveBeenCalledOnce();
  else expect(synthesis.cancel).toHaveBeenCalledOnce();
  expect(screen.queryByText(/Listening…|Genie is speaking/)).toBeNull();
  await act(async () => {
    if (voice === 'microphone') Microphone.latest.onresult?.({ results: [[{ transcript: 'Late dictation' }]] });
    else synthesis.speak.mock.calls[0][0].onend?.();
  });
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  expect((screen.getByRole('button', { name: 'New chat' }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => deletion.resolve(new Response(null, { status: 204 })));
  expect(screen.getByText(fallbackGreeting)).toBeTruthy();
});

it('does not read the abandoned confirmation reply aloud while finishing the order', async () => {
  await mount();
  fireEvent.click(screen.getByText('Voice settings')); fireEvent.click(screen.getByRole('checkbox', { name: 'Read replies aloud' }));
  await confirmOrder();
  synthesis.speak.mockClear();
  vi.useFakeTimers();
  const deletion = deferred<Response>(); resetResponses(() => deletion.promise);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(screen.getByText('Finishing your order first…')).toBeTruthy();
  await reply({ type: 'text', text: 'Order finished.' }, { type: 'done' });
  expect(synthesis.speak).not.toHaveBeenCalled();
  await act(async () => deletion.resolve(new Response(null, { status: 204 })));
});

it.each(['button', 'second button', 'text', 'choice', 'text without preview'] as const)('finishes an order confirmation sent by %s and updates cart and orders before resetting', async kind => {
  class Events extends EventTarget { close = vi.fn(); }
  vi.stubGlobal('EventSource', Events);
  await mount(); await confirmOrder(kind);
  vi.useFakeTimers();
  const changed = vi.spyOn(window, 'dispatchEvent');
  const deletion = deferred<Response>();
  const deleteRequest = vi.fn(() => deletion.promise);
  resetResponses(deleteRequest);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(streamSignal?.aborted).toBe(false);
  expect(screen.getByText('Finishing your order first…').getAttribute('role')).toBe('status');
  expect((screen.getByRole('button', { name: 'New chat' }) as HTMLButtonElement).disabled).toBe(true);
  await advance(19_999);
  expect(deleteRequest).not.toHaveBeenCalled();
  await reply({ type: 'order', order }, { type: 'cart', cart: { ...cart, items: [], total: 0 } });
  expect(changed.mock.calls.some(([event]) => event.type === 'twiggy:orders-changed')).toBe(true);
  expect(screen.getByRole('button', { name: 'Cancel order' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: /View cart,/ })).toBeNull();
  expect(deleteRequest).not.toHaveBeenCalled();
  await reply({ type: 'done' });
  expect(deleteRequest).toHaveBeenCalledOnce();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true);
  await act(async () => deletion.resolve(new Response(null, { status: 204 })));
  expect(screen.queryByText('Finishing your order first…')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull();
  expect(screen.getByText(fallbackGreeting)).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
});

it('keeps New chat available during a reply, then stays busy and retries a locked reset at short intervals', async () => {
  await mount(); await send();
  await reply({ type: 'text', text: 'Finding your dosa.' });
  vi.useFakeTimers();
  const attempts: number[] = [];
  const started = Date.now();
  resetResponses(() => { attempts.push(Date.now() - started); return attempts.length < 4 ? conflict() : new Response(null, { status: 204 }); });
  const reset = screen.getByRole('button', { name: 'New chat' }) as HTMLButtonElement;
  expect(reset.disabled).toBe(false);
  fireEvent.click(reset);
  expect(streamSignal?.aborted).toBe(true);
  expect(reset.disabled).toBe(true);
  fireEvent.click(reset);
  await advance();
  expect(attempts).toEqual([0]);
  expect(screen.getByText('Genie is looking…')).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Finding your dosa.')).toBeTruthy();
  await advance(399); expect(attempts).toEqual([0]);
  await advance(1); expect(attempts).toEqual([0, 400]);
  await advance(799); expect(attempts).toEqual([0, 400]);
  await advance(1); expect(attempts).toEqual([0, 400, 1200]);
  await advance(1499); expect(attempts).toHaveLength(3);
  await advance(1); expect(attempts).toEqual([0, 400, 1200, 2700]);
  expect(screen.queryByText('Dosa please')).toBeNull();
  expect(screen.getByText(fallbackGreeting)).toBeTruthy();
  expect(reset.disabled).toBe(false);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(false);
});

it.each([
  ['Something spicy under ₹300', 'mysore-masala-dosa'],
  ['Quick South Indian breakfast', 'idli-sambar'],
  ['Light and healthy lunch', 'quinoa-salad'],
  ['Sweet after dinner', 'gulab-jamun'],
])('sends the suggestion text from the %s photo card', async (text, photo) => {
  await mount();
  expect(screen.getByText('Speaks English, हिन्दी and Hinglish')).toBeTruthy();
  const suggestion = screen.getByRole('button', { name: text });
  expect(suggestion.querySelector('img')?.getAttribute('src')).toBe(`/food/${photo}-800.webp`);
  fireEvent.click(suggestion);
  await waitFor(() => expect(emit).toBeTypeOf('function'));
  const request = vi.mocked(fetch).mock.calls.find(([url, init]) => url === '/api/chat' && init?.method === 'POST');
  expect(JSON.parse(request![1]!.body as string)).toEqual({ text, via: 'typed' });
  expect(screen.getByRole('log').textContent).toContain(text);
  await reply({ type: 'done' });
});

it('answers no and closes only the order cancellation dialog on the first Escape, then closes Genie on the second', async () => {
  class Events extends EventTarget { close = vi.fn(); }
  vi.stubGlobal('EventSource', Events);
  await mount(); await send();
  await reply({ type: 'order', order }, { type: 'done' });
  const opener = await screen.findByRole('button', { name: 'Cancel order' });
  fireEvent.click(opener);
  const dialog = await screen.findByRole('dialog', { name: 'Cancel order?' });
  fireEvent.keyDown(within(dialog).getByRole('button', { name: 'Keep order' }), { key: 'Escape' });
  expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
  expect(screen.getByRole('complementary', { name: 'Genie' })).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/cancel'))).toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(opener));
  fireEvent.keyDown(opener, { key: 'Escape' });
  expect(screen.queryByRole('complementary', { name: 'Genie' })).toBeNull();
  // Asking again proves Escape resolved the pending question as "no".
  fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  fireEvent.click(opener);
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Keep order' }));
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

it.each(routes)('stops the microphone via %s, ignores its late result, and keeps the typed draft', async route => {
  await mount();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My unsent draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
  const mic = Microphone.latest;
  expect(mic.start).toHaveBeenCalledOnce();
  close(route);
  expect(mic.abort).toHaveBeenCalledOnce();
  await act(async () => mic.onresult?.({ results: [[{ transcript: 'late private words' }]] }));
  fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  await act(async () => mic.onresult?.({ results: [[{ transcript: 'late words after reopening' }]] }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('My unsent draft');
  expect(screen.queryByText(/Heard:/)).toBeNull();
  expect(screen.queryByText(/Listening…/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Start microphone' }).getAttribute('aria-pressed')).toBe('false');
});

it('stops the microphone when the page becomes hidden and ignores a late result', async () => {
  await mount();
  fireEvent.click(screen.getByRole('button', { name: 'Start microphone' }));
  const mic = Microphone.latest;
  vi.mocked(Object.getOwnPropertyDescriptor(document, 'visibilityState')!.get!).mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  expect(mic.abort).toHaveBeenCalledOnce();
  await act(async () => mic.onresult?.({ results: [[{ transcript: 'hidden words' }]] }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  expect(screen.queryByText(/Listening…/)).toBeNull();
});

it.each(routes)('stops completed reply speech via %s and ignores late playback completion', async route => {
  await mount();
  fireEvent.click(screen.getByText('Voice settings'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Read replies aloud' }));
  await send();
  await reply({ type: 'text', text: 'First sentence.' });
  expect(synthesis.speak).not.toHaveBeenCalled();
  await reply({ type: 'done' });
  expect(synthesis.speak).toHaveBeenCalledOnce();
  const spoken = synthesis.speak.mock.calls[0][0];
  synthesis.cancel.mockClear();
  close(route);
  expect(synthesis.cancel).toHaveBeenCalledOnce();
  expect(screen.queryByText(/Genie is speaking/)).toBeNull();
  expect(streamSignal?.aborted).toBe(false);
  // Browsers may dispatch the cancelled utterance's completion callback late.
  await act(async () => spoken.onend?.());
  expect(synthesis.speak).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  expect(screen.getByText('Dosa please')).toBeTruthy();
  expect(screen.getByText('First sentence.')).toBeTruthy();
  expect(screen.queryByText(/Genie is speaking/)).toBeNull();
  expect((screen.getByRole('button', { name: 'Start microphone' }) as HTMLButtonElement).disabled).toBe(false);
});

it.each(routes)('keeps a typed turn streaming after %s without reading its hidden reply', async route => {
  await mount();
  fireEvent.click(screen.getByText('Voice settings'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Read replies aloud' }));
  await send();
  await reply({ type: 'text', text: 'First sentence.' });
  close(route);
  expect(streamSignal?.aborted).toBe(false);
  await reply({ type: 'text', text: ' Finished while closed.' }, { type: 'question', question: 'Anything else?', choices: ['Yes', 'No'] }, { type: 'done' });
  expect(synthesis.speak).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  expect(screen.getByText('Dosa please')).toBeTruthy();
  expect(screen.getByText('First sentence. Finished while closed.')).toBeTruthy();
  expect(screen.getByText('Anything else?')).toBeTruthy();
});

const fallbackGreeting = "Hi, I'm Genie, Twiggy's AI food assistant. How can I help you today?";
function chatResponse(value: object | Promise<Response>) {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((url, init) => url === '/api/chat' && !init?.method ? Promise.resolve(value instanceof Promise ? value : Response.json({ messages: [], options: [], question: null, preview: null, order: null, cart, ...value })) : original(url, init));
}
it('opens with a display-only Genie greeting first in the log, keeps it above turns, and refetches after New chat', async () => {
  chatResponse({ greeting: { english: 'Hello Asha, what sounds good?', hindi: 'नमस्ते आशा' } });
  await mount();
  const greeting = await screen.findByText('Hello Asha, what sounds good?');
  expect(greeting.closest('.genie-message')).toBeTruthy();
  expect(screen.queryByText('What do you feel like eating?')).toBeNull();
  expect(screen.getByRole('log').querySelector('.message')).toBe(greeting.closest('.message'));
  await send(); await reply({ type: 'text', text: 'Try a dosa.' }, { type: 'done' });
  expect(screen.getByText('Hello Asha, what sounds good?')).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  chatResponse({ greeting: { english: 'Welcome back Asha!', hindi: 'नमस्ते' } });
  resetResponses(() => new Response(null, { status: 204 }));
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(await screen.findByText('Welcome back Asha!')).toBeTruthy();
  expect(screen.queryByText('Hello Asha, what sounds good?')).toBeNull();
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/chat/end')).toHaveLength(0);
});
it.each(['older server', 'slow', 'failed'])('shows a fallback greeting without blocking typing: %s', async kind => {
  if (kind === 'slow') chatResponse(new Promise(() => {}));
  if (kind === 'failed') { const failed = Promise.reject<Response>(new TypeError('offline')); void failed.catch(() => {}); chatResponse(failed); }
  await mount();
  expect(screen.getByText(fallbackGreeting)).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My words' } });
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('My words');
  await send(); expect(screen.getByText(fallbackGreeting)).toBeTruthy();
  await reply({ type: 'done' });
});
it('does not add an introduction to a restored conversation', async () => {
  chatResponse({ messages: [{ role: 'user', text: 'Earlier question' }, { role: 'assistant', text: 'Earlier answer' }] });
  await mount(); await screen.findByText('Earlier answer');
  expect(screen.queryByText(fallbackGreeting)).toBeNull();
});
function endCalls() { return vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/chat/end'); }
it.each(['close', 'pagehide'])('ends only completed batches on %s and waits for the running turn', async route => {
  await mount();
  const end = () => route === 'close' ? fireEvent.click(screen.getByRole('button', { name: 'Close elsewhere' })) : fireEvent(window, new Event('pagehide'));
  end(); expect(endCalls()).toHaveLength(0);
  if (route === 'close') fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  await send(); end(); await act(async () => {});
  expect(endCalls()).toHaveLength(0); expect(streamSignal?.aborted).toBe(false);
  await reply({ type: 'done' });
  await waitFor(() => expect(endCalls()).toHaveLength(1));
  expect(endCalls()[0][1]).toEqual(expect.objectContaining({ method: 'POST', keepalive: true }));
  expect(endCalls()[0][1]?.body).toBeUndefined();
  fireEvent(window, new Event('pagehide')); await act(async () => {}); expect(endCalls()).toHaveLength(1);
  fireEvent(window, new Event('pageshow'));
  if (route === 'close') fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  await send(); await reply({ type: 'done' }); end();
  await waitFor(() => expect(endCalls()).toHaveLength(2));
});
it('does not hand off memory in mock mode', async () => {
  render(<StoreProvider><Controls /><Chat mock /></StoreProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Open panel' }));
  await screen.findByRole('textbox', { name: 'Message Genie' });
  await send(); await reply({ type: 'done' });
  fireEvent.click(screen.getByRole('button', { name: 'Close elsewhere' })); fireEvent(window, new Event('pagehide'));
  await act(async () => {}); expect(endCalls()).toHaveLength(0);
});
it.each(['slow', 'failed'])('keeps New chat available for typing while its greeting fetch is %s', async kind => {
  await mount(); await send(); await reply({ type: 'done' });
  const pending = deferred<Response>();
  chatResponse(pending.promise); resetResponses(() => new Response(null, { status: 204 }));
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  await waitFor(() => expect((screen.getByRole('button', { name: 'New chat' }) as HTMLButtonElement).disabled).toBe(false));
  expect(screen.getByText(fallbackGreeting)).toBeTruthy();
  await send();
  if (kind === 'slow') pending.resolve(Response.json({ greeting: { english: 'A late greeting', hindi: 'नमस्ते' } }));
  else pending.reject(new TypeError('offline'));
  await act(async () => {});
  expect(screen.getByText(fallbackGreeting)).toBeTruthy(); expect(screen.queryByText('A late greeting')).toBeNull();
  await reply({ type: 'done' });
});

const sentenceReply = 'Urban Junction 109 se Pav Bhaji (Special) add kar di hai. Total 138 rupaye hai aur 35 minutes mein aa jayegi. Confirm karein?';
const billEvent: GenieEvent = { type: 'preview', stage: 'first', bill: 'bill-text', preview: {
  ...cart, address: 'MG Road', confirmation_id: 'private', expires_at: new Date(Date.now() + 600_000).toISOString(), needs_acknowledgement: false, reasons: [],
} };
it.each([
  billEvent,
  { type: 'options', options: [{ dish: cart.items[0].dish, restaurant: cart.restaurant!, eta_minutes: 25, reason: 'Quick' }] },
  { type: 'question', question: 'Choose a dish?', choices: ['Dosa'] },
  { type: 'tool_start', id: 'lookup', label: 'Finding your dish' },
  { type: 'tool_end', id: 'lookup', label: 'Found your dish', ok: true, detail: {} },
  { type: 'order', order },
] satisfies GenieEvent[])('joins streamed sentences around invisible events, preserving the $type boundary and earlier nodes', async visible => {
  class Events extends EventTarget { close = vi.fn(); }
  vi.stubGlobal('EventSource', Events);
  await mount(); await send();
  await reply({ type: 'text', text: '  Before the card.' }, visible);
  const group = screen.getByRole('group', { name: 'Genie reply' });
  const before = group.querySelector('.genie-text')!;
  const boundary = group.querySelector('.preview-card, .option-list, .question, .tool-line, .order-card')!;
  expect(boundary).toBeTruthy();
  await reply({ type: 'text', text: ' Urban Junction 109 se Pav Bhaji (Special) add kar di hai.' });
  const bubble = group.querySelectorAll('.genie-text')[1];
  const avatar = bubble.querySelector('.genie-badge');
  await reply({ type: 'cart', cart }, { type: 'mode', mode: 'ai', model: null });
  await reply({ type: 'text', text: ' Total 138 rupaye hai aur 35 minutes mein aa jayegi.' });
  expect(bubble.textContent).toBe('Genie: Urban Junction 109 se Pav Bhaji (Special) add kar di hai. Total 138 rupaye hai aur 35 minutes mein aa jayegi.');
  await reply({ type: 'text', text: ' Confirm karein?' }, { type: 'done' });
  expect(Array.from(group.querySelectorAll('.genie-text'), node => node.textContent)).toEqual(['Genie: Before the card.', `Genie: ${sentenceReply}`]);
  expect(group.querySelectorAll('.genie-badge')).toHaveLength(2);
  expect(within(group).getAllByText('Genie:')).toHaveLength(2);
  expect(group.querySelectorAll('.genie-text')[0]).toBe(before);
  expect(group.querySelectorAll('.genie-text')[1]).toBe(bubble);
  expect(bubble.querySelector('.genie-badge')).toBe(avatar);
  expect(before.textContent).toBe('Genie: Before the card.');
  expect(before.compareDocumentPosition(boundary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(boundary.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
it('restores sentence events as one trimmed bubble per turn, with the saved bill after its text', async () => {
  chatResponse({ messages: [
    { role: 'user', text: 'Earlier question' },
    { role: 'assistant', text: 'Urban Junction 109 se Pav Bhaji (Special) add kar di hai.' },
    { role: 'assistant', text: 'Total 138 rupaye hai aur 35 minutes mein aa jayegi.' },
    { role: 'assistant', text: 'Confirm karein?' },
    { role: 'user', text: 'Another question' },
    { role: 'assistant', text: 'Another answer.' },
    { role: 'assistant', text: 'Still here.' },
  ], preview: { preview: billEvent.preview, stage: 'first', bill: 'saved-bill' } });
  await mount(); await screen.findByRole('region', { name: 'Check your order' });
  const groups = screen.getAllByRole('group', { name: 'Genie reply' });
  expect(Array.from(groups[0].querySelectorAll('.genie-text'), node => node.textContent)).toEqual([`Genie: ${sentenceReply}`]);
  expect(Array.from(groups[1].querySelectorAll('.genie-text'), node => node.textContent)).toEqual(['Genie: Another answer. Still here.']);
  expect(within(groups[0]).getAllByText('Genie:')).toHaveLength(1);
  expect(within(groups[1]).getAllByText('Genie:')).toHaveLength(1);
  expect(groups[1].querySelector('.genie-text')!.compareDocumentPosition(screen.getByRole('region', { name: 'Check your order' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it.each([
  ['First.', 'Second.'], ['First. ', 'Second.'], ['First.', ' Second.'],
])('restores a single sentence boundary space for %j and %j', async (first, second) => {
  chatResponse({ messages: [{ role: 'user', text: 'Earlier question' }, { role: 'assistant', text: first }, { role: 'assistant', text: second }] });
  await mount();
  const group = await screen.findByRole('group', { name: 'Genie reply' });
  expect(group.querySelector('.genie-text')?.textContent).toBe('Genie: First. Second.');
});
