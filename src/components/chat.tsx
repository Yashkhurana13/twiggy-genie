'use client';
import { useCallback, useEffect, useRef, useState, useLayoutEffect } from 'react';
import Link from 'next/link';
import type { OrderOut } from '@/core/schemas';
import { readAnswer } from '@/genie/confirm';
import { api, ApiError, requiresSignIn, streamTurn, type Turn, type VisibleConversation } from '@/lib/chat-client';
import { chatGreeting, fallbackGreeting } from '@/lib/chat-greeting';
import { createChatSessionEnd } from '@/lib/chat-session-end';
import type { VoiceTurnResult } from '@/lib/voice-loop';
import useVoice from './use-voice';
import VoiceBar, { VoiceNote } from './voice-bar';
import { Button, ErrorNotice, Price, Skeleton } from './ui';
import { Icon } from './icons';
import { FoodPhoto } from './food-photo';
import { announceOrderChange, useStore, useGenieSession } from './store';
import styles from './chat.module.css';
import OrderCard from './order-card';

import ChatMessage, { type Message } from './chat-message';
import useChatScroll from './use-chat-scroll';
const starters = [
  { text: 'Something spicy under ₹300', food: 'Mysore Masala Dosa' },
  { text: 'Quick South Indian breakfast', food: 'Idli Sambar' },
  { text: 'Light and healthy lunch', food: 'Quinoa Salad' },
  { text: 'Sweet after dinner', food: 'Gulab Jamun' },
];
function appendMessage(messages: Message[], message: Message, restoring = false): Message[] {
  if (message.event?.type === 'text') {
    const last = messages.at(-1);
    if (last?.turn === message.turn && last.event?.type === 'text') {
      return [...messages.slice(0, -1), { ...last, event: { type: 'text', text: last.event.text + (restoring && !/\s$/u.test(last.event.text) && !/^\s/u.test(message.event.text) ? ' ' : '') + message.event.text } }];
    }
    const text = message.event.text.trimStart();
    if (!text) return messages;
    message = { ...message, event: { type: 'text', text } };
  }
  return [...messages, message];
}
function waitForReset(ms: number, signal: AbortSignal, finished?: Promise<void>) {
  return new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    void finished?.then(done);
    if (signal.aborted) done();
  });
}
export default function Chat({ mock = false }: { mock?: boolean }) {
  const { user, ready, cart, setCart, refreshCart, genieOpen, closeGenie, signInPath } = useStore();
  const { prompt, cartVersion } = useGenieSession();
  const scrolling = useChatScroll(genieOpen && ready && (!!user || mock));
  const { log, content, reply, arrival, followReply, isFollowing, handlers, hasNewMessages, scrollToNewest } = scrolling;
  const [messages, setMessages] = useState<Message[]>([]);
  const [greeting, setGreeting] = useState<string | null>(fallbackGreeting.english);
  const [sessionEnd] = useState(() => createChatSessionEnd((...args) => fetch(...args)));
  const [text, setText] = useState(prompt?.text ?? '');
  const [appliedPrompt, setAppliedPrompt] = useState(prompt);
  const [order, setOrder] = useState<OrderOut | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [finishingOrder, setFinishingOrder] = useState(false);
  const [error, setError] = useState('');
  const [signInNeeded, setSignInNeeded] = useState(false);
  const [unavailableDishes, setUnavailableDishes] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [mode, setMode] = useState<'ai' | 'basic'>('ai');
  const [activeTurn, setActiveTurn] = useState(0);
  const via = useRef<'typed' | 'voice'>('typed');
  const [dictatedDraft, setDictatedDraft] = useState(false);
  if (appliedPrompt !== prompt) { setAppliedPrompt(prompt); if (prompt) setText(prompt.text); }
  const currentTurn = useRef(0);
  const nextId = useRef(0);
  const running = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const resetController = useRef<AbortController | null>(null);
  const pendingTurn = useRef<{ mayConfirm: boolean; finished: Promise<void> } | null>(null);
  const endSession = useCallback(() => {
    if (!mock && !resetController.current) sessionEnd.end(pendingTurn.current?.finished);
  }, [mock, sessionEnd]);
  const cancelReset = useCallback(() => {
    if (!resetController.current) return;
    resetController.current.abort(); resetController.current = null;
    controller.current?.abort(); controller.current = null;
    pendingTurn.current = null;
    running.current = false; setBusy(false); setResetting(false); setFinishingOrder(false);
  }, []);
  const app = useRef<HTMLDivElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const wasVoiceActive = useRef(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const loaded = useRef(false);
  const restoreController = useRef<AbortController | null>(null);
  const showSignIn = useCallback(() => setSignInNeeded(true), []);
  const latestPreview = messages.reduce<Message | undefined>((latest, message) => message.event?.type === 'preview' ? message : latest, undefined);
  const confirmation = latestPreview?.turn === activeTurn && latestPreview.event?.type === 'preview' ? latestPreview.event : null;
  const voice = useVoice({ enabled: genieOpen && ready && (!!user || mock), identity: user?.userId,
    bill: confirmation?.bill,
    send: runTurn, onSignIn: showSignIn, onDraft: value => { setText(value); setDictatedDraft(true); via.current = 'voice'; },
  });
  useLayoutEffect(() => {
    if (wasVoiceActive.current && !voice.active && genieOpen) composerInput.current?.focus({ preventScroll: true });
    if (wasVoiceActive.current && !voice.active) endSession();
    wasVoiceActive.current = voice.active;
  }, [voice.active, genieOpen, endSession]);
  const updateOrder = useCallback((value: OrderOut, placed = false) => {
    setOrder(value);
    arrival();
    if (!mock) void refreshCart({ clearOnError: placed }).catch(() => {});
  }, [arrival, mock, refreshCart]);

  useEffect(() => {
    if (!genieOpen || !ready || (!user && !mock) || loaded.current) return;
    loaded.current = true;
    const abort = new AbortController();
    restoreController.current = abort;
    const revision = cartVersion();
    if (!mock) {
      api<VisibleConversation & { greeting?: unknown }>('/api/chat', { signal: abort.signal })
        .then(value => {
          if (abort.signal.aborted || currentTurn.current !== 0) return;
          let restored: Message[] = [];
          let turn = 0;
          const ensureTurn = () => {
            if (!turn) { turn = 1; restored.push({ id: nextId.current++, turn, user: 'Your saved chat' }); }
          };
          for (const [index, message] of value.messages.entries()) {
            if (message.role === 'user') restored.push({ id: nextId.current++, turn: ++turn, user: message.text });
            else if (message.role === 'assistant' && !(index === value.messages.length - 1 && message.text === value.question?.question)) { ensureTurn(); restored = appendMessage(restored, { id: nextId.current++, turn, event: { type: 'text', text: message.text } }, true); }
          }
          if (value.options.length) { ensureTurn(); restored.push({ id: nextId.current++, turn, event: { type: 'options', options: value.options } }); }
          if (value.question) { ensureTurn(); restored.push({ id: nextId.current++, turn, event: { type: 'question', ...value.question } }); }
          if (value.preview && 'bill' in value.preview && typeof value.preview.bill === 'string') { ensureTurn(); restored.push({ id: nextId.current++, turn, event: { type: 'preview', ...value.preview, bill: value.preview.bill } }); }
          if (value.order) { ensureTurn(); setOrder(value.order); restored.push({ id: nextId.current++, turn, event: { type: 'order', order: value.order } }); }
          currentTurn.current = turn; setActiveTurn(turn);
          setGreeting(turn ? null : chatGreeting(value.greeting).english);
          setMessages(restored); if (revision === cartVersion()) setCart(value.cart);
        })
        .catch(e => {
          if (abort.signal.aborted) return;
          if (requiresSignIn(e)) { setSignInNeeded(true); return; }
          if (currentTurn.current === 0) setNotice(e instanceof Error ? e.message : 'Couldn’t restore your chat. Reload to try again.');
        });
    }
  }, [mock, genieOpen, ready, user, setCart, cartVersion]);
  useEffect(() => () => {
    loaded.current = false; restoreController.current?.abort(); controller.current?.abort(); cancelReset();
  }, [cancelReset]);
  useEffect(() => { if (!genieOpen) cancelReset(); }, [genieOpen, cancelReset]);
  useEffect(() => { if (!genieOpen) endSession(); }, [genieOpen, endSession]);
  useEffect(() => {
    const leave = () => { sessionEnd.leave(); endSession(); };
    const resume = () => sessionEnd.resume();
    window.addEventListener('pagehide', leave); window.addEventListener('pageshow', resume);
    return () => { window.removeEventListener('pagehide', leave); window.removeEventListener('pageshow', resume); };
  }, [sessionEnd, endSession]);
  useEffect(() => {
    const cancel = () => {
      sessionEnd.reset();
      cancelReset();
      controller.current?.abort(); controller.current = null;
      running.current = false; setBusy(false);
    };
    window.addEventListener('twiggy:identity', cancel);
    return () => { window.removeEventListener('twiggy:identity', cancel); cancel(); };
  }, [user?.userId, cancelReset, sessionEnd]);
  const stopVoice = voice.stop;
  useEffect(() => { via.current = 'typed'; stopVoice(); }, [prompt, stopVoice]);
  useLayoutEffect(() => {
    if (genieOpen && app.current) app.current.dataset.keyboardOpen = String(document.activeElement?.matches(':focus-visible') ?? false);
  }, [genieOpen]);
  useEffect(() => {
    if (!genieOpen) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButton.current?.focus({ preventScroll: true });
    const previousOverflow = document.body.style.overflow;
    const phone = window.matchMedia?.('(max-width: 760px)').matches;
    if (phone) document.body.style.overflow = 'hidden';
    return () => {
      if (phone) document.body.style.overflow = previousOverflow;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [genieOpen]);
  useEffect(() => {
    if (genieOpen && !busy && activeTurn > 0 && isFollowing()) composerInput.current?.focus({ preventScroll: true });
  }, [busy, activeTurn, isFollowing, genieOpen]);
  useLayoutEffect(() => {
    const input = composerInput.current;
    if (!input) return;
    input.style.height = '0px';
    const style = getComputedStyle(input);
    const limit = 4 * (parseFloat(style.lineHeight) || 24) + (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    input.style.height = `${Math.max(44, Math.min(input.scrollHeight, limit))}px`;
    input.style.overflowY = input.scrollHeight > limit ? 'auto' : 'hidden';
  }, [text, ready, genieOpen]);
  useEffect(() => {
    const viewport = window.visualViewport;
    const element = app.current;
    if (!viewport || !element) return;
    const resize = () => {
      if (viewport.scale !== 1) return;
      element.style.setProperty('--chat-height', `${viewport.height}px`);
      element.style.setProperty('--chat-top', `${viewport.offsetTop}px`);
    };
    // Mobile keyboards can shrink the visual viewport without resizing 100dvh.
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
    };
  }, []);

  function send(input: Turn) {
    if (voice.active) { voice.turn(input); return; }
    const ticket = voice.prepareTyped();
    void runTurn(input, undefined, ticket).catch(() => {});
  }
  async function runTurn(input: Turn, signal?: AbortSignal, readTicket?: number): Promise<VoiceTurnResult> {
    if (running.current || signal?.aborted) return { done: false };
    if (confirmation?.stage === 'second' && !input.action && readAnswer(input.text ?? '') === 'yes') {
      voice.stop();
      setError('Tap the button to confirm this total. A typed or spoken yes won’t place this order.');
      return { done: false, secondConfirmation: true };
    }
    if (input.text && confirmation) input = { ...input, bill: confirmation.bill };
    let confirmedPreview = confirmation && input.bill === confirmation.bill && (input.action === 'confirm' || (!input.action && readAnswer(input.text ?? '') === 'yes')) ? confirmation.preview : null;
    running.current = true; setBusy(true); setError(''); setNotice(''); setSignInNeeded(false);
    followReply();
    const draft = input.text ?? text;
    const draftVia = input.text ? input.via : via.current;
    setText(''); via.current = 'typed';
    const turn = ++currentTurn.current;
    setActiveTurn(turn);
    const label = input.text ?? (input.choose_dish_id ? 'Let’s try this one.' : input.action === 'confirm' ? 'Confirm' : 'Cancel');
    const userMessage = { id: nextId.current++, turn, user: label };
    setMessages(previous => [...previous, userMessage]);
    const abort = new AbortController(); controller.current = abort;
    let finish!: () => void;
    const pending = { mayConfirm: input.action === 'confirm' || (!input.action && readAnswer(input.text ?? '') === 'yes'), finished: new Promise<void>(resolve => { finish = resolve; }) };
    pendingTurn.current = pending;
    // Once sent, the turn belongs to Chat. Ending voice only drops its audio
    // continuation; an order result must still reach the conversation.
    const result: VoiceTurnResult = { done: false };
    let failed = false;
    function restoreDraft() {
      if (draft) { setText(draft); via.current = draftVia; }
    }
    function showError(message: string) {
      if (message.includes('still finishing your last message')) setActiveTurn(activeTurn);
      const dishId = input.choose_dish_id;
      if (dishId && /dish (?:was not offered|is no longer offered)/i.test(message)) {
        setUnavailableDishes(ids => [...ids, dishId]);
        setError('That pick is no longer available. Choose one of Genie’s latest options, or ask for fresh picks.');
      } else setError(message);
      restoreDraft();
    }
    try {
      for await (const event of streamTurn(input, { signal: abort.signal, mock })) {
        if (abort.signal.aborted) break;
        if (event.type === 'done') result.done = !failed;
        if (event.type === 'cart') { setCart(event.cart); confirmedPreview = null; result.secondConfirmation = false; }
        else if (event.type === 'preview') { setCart(event.preview); confirmedPreview = null; result.secondConfirmation = event.stage === 'second'; }
        else if (event.type === 'order') {
          result.orderPlaced = event.order.status === 'PLACED';
          const placed = confirmedPreview && event.order.id !== order?.id && event.order.status === 'PLACED'
            && event.order.total === confirmedPreview.total && event.order.address === confirmedPreview.address
            && event.order.items.length === confirmedPreview.items.length
            && confirmedPreview.items.every(item => event.order.items.some(ordered => ordered.dish_id === item.dish.id && ordered.quantity === item.quantity && ordered.unit_price === item.dish.price && ordered.line_total === item.line_total));
          if (!mock) announceOrderChange();
          updateOrder(event.order, Boolean(placed));
          confirmedPreview = null;
        }
        else if (event.type === 'mode') setMode(event.mode);
        else if (event.type === 'options') setUnavailableDishes([]);
        else if (event.type === 'error') { failed = true; showError(event.message); }
        if (['cart', 'mode', 'error', 'done'].includes(event.type)) continue;
        arrival();
        const message = { id: nextId.current++, turn, event };
        setMessages(previous => {
          if (event.type === 'tool_end') {
            const start = previous.findIndex(message => message.turn === turn && message.event?.type === 'tool_start' && message.event.id === event.id);
            if (start !== -1) return previous.map((message, index) => index === start ? { ...message, event } : message);
          }
          return appendMessage(previous, message);
        });
      }
    } catch (e) {
      if (!abort.signal.aborted) {
        if (requiresSignIn(e)) { restoreDraft(); setActiveTurn(activeTurn); setSignInNeeded(true); throw e; }
        const disconnected = e instanceof TypeError || (e instanceof Error && e.name === 'NetworkError');
        showError(e instanceof Error && !disconnected ? e.message : 'Genie lost the connection. Check your cart before trying again.');
        throw e;
      }
    } finally {
      if (result.done && !abort.signal.aborted) sessionEnd.completed();
      finish();
      if (pendingTurn.current === pending) pendingTurn.current = null;
      if (controller.current === abort) {
        controller.current = null;
        if (!resetController.current) { running.current = false; setBusy(false); }
      }
    }
    if (result.done && !abort.signal.aborted && readTicket !== undefined) voice.readReply(readTicket);
    return result;
  }
  async function newChat() {
    if (resetController.current) return;
    const abort = new AbortController(); resetController.current = abort;
    sessionEnd.reset();
    voice.stop();
    restoreController.current?.abort();
    const pending = controller.current ? pendingTurn.current : null;
    running.current = true; setBusy(true); setResetting(true);
    ++currentTurn.current;
    followReply();
    try {
      if (pending?.mayConfirm) {
        setFinishingOrder(true);
        await waitForReset(20_000, abort.signal, pending.finished);
        if (abort.signal.aborted) return;
        setFinishingOrder(false);
      }
      controller.current?.abort(); controller.current = null;
      const deadline = Date.now() + 15_000;
      let delay = 400;
      if (!mock) while (true) {
        try { await api('/api/chat', { method: 'DELETE', signal: abort.signal }); break; }
        catch (e) {
          if (abort.signal.aborted) return;
          if (!(e instanceof ApiError) || e.status !== 409 || Date.now() + delay > deadline) throw e;
          await waitForReset(delay, abort.signal);
          if (abort.signal.aborted) return;
          delay = delay === 400 ? 800 : 1500;
        }
      }
      if (abort.signal.aborted) return;
      sessionEnd.reset();
      setActiveTurn(currentTurn.current);
      setMessages([]); setOrder(null); setText(''); setError(''); setNotice(''); setSignInNeeded(false); setUnavailableDishes([]);
      setGreeting(fallbackGreeting.english);
      if (!mock) {
        const revision = currentTurn.current;
        const greetingAbort = new AbortController(); restoreController.current = greetingAbort;
        void api<{ greeting?: unknown }>('/api/chat', { signal: greetingAbort.signal }).then(value => {
          if (!greetingAbort.signal.aborted && currentTurn.current === revision) setGreeting(chatGreeting(value.greeting).english);
        }).catch(() => {});
      }
    } catch (e) {
      if (abort.signal.aborted) return;
      if (requiresSignIn(e)) { setActiveTurn(activeTurn); showSignIn(); return; }
      setError(e instanceof Error ? e.message : 'Couldn’t start a new chat. Try again.');
    }
    finally {
      if (resetController.current === abort) {
        resetController.current = null; running.current = false; setBusy(false); setResetting(false); setFinishingOrder(false);
      }
    }
  }
  const latestOrder = messages.reduce<Message | undefined>((latest, message) => message.event?.type === 'order' ? message : latest, undefined);
  const latestOptions = messages.reduce<Message | undefined>((latest, message) => message.event?.type === 'options' ? message : latest, undefined);
  const offeredDishIds = latestOptions?.event?.type === 'options'
    ? latestOptions.event.options.map(option => option.dish.id).filter(id => !unavailableDishes.includes(id)) : [];
  const turns: { id: number; user: Message; replies: Message[] }[] = [];
  for (const message of messages) {
    if (message.user !== undefined) turns.push({ id: message.turn, user: message, replies: [] });
    else turns[turns.length - 1]?.replies.push(message);
  }
  const cartCount = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  return <aside ref={app} className={styles.panel} hidden={!genieOpen} aria-label="Genie" onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); if (voice.active || voice.dictating || voice.typedSpeaking || voice.consent) voice.stop(); else closeGenie(); }
    if (event.key === 'Tab' && window.matchMedia?.('(max-width: 760px)').matches) {
      const controls = Array.from(app.current?.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), textarea:not(:disabled), select:not(:disabled), input:not(:disabled), [tabindex="0"]') ?? []).filter(element => !element.closest('[hidden]'));
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  }}>
      <section className="chat-room" aria-label="Chat with Genie">
        <header className="chat-heading">
          <button ref={closeButton} className="text-button icon-button" aria-label="Close Genie" title="Close Genie" onClick={closeGenie}><Icon name="close" /></button>
          <span className="genie-badge"><Icon name="spark" /></span>
          <div className="chat-heading-title"><div className="genie-title"><h1>Genie</h1>{mode === 'basic' && <strong className="basic-mode-label">Basic mode</strong>}</div>
            <p>Helps you choose and order</p>
            {(mode === 'basic' || mock) && <p className="mode-note">{mode === 'basic' ? 'Simple matching. Same safety checks.' : 'Development fixture'}</p>}
          </div>
          <Button variant="text" className="icon-button new-chat" aria-label="New chat" title="New chat" disabled={resetting || (!user && !mock)} onClick={newChat}><Icon name="plus" /></Button>
        </header>
        {!ready && !mock ? <div className="account-loading"><Skeleton label="Getting your account…" /></div> : !user && !mock ? <div className="notice"><p>Sign in to ask Genie for food that fits your preferences and manage your cart.</p><Link className="button primary" href={signInPath()} onClick={closeGenie}>Sign in</Link></div> : <>
        {notice && <p className="connection-notice" role="status">{notice} {!mock && <Link href={signInPath()}>Sign in</Link>}</p>}
        <div className="conversation">
        <div className="chat-log" tabIndex={0} role="log" aria-label="Conversation" aria-live={voice.active ? 'off' : 'polite'} aria-relevant="additions text" ref={log} {...handlers}>
          <div className="chat-log-content" ref={content}>
          {greeting && <ChatMessage message={{ id: -1, turn: 0, event: { type: 'text', text: greeting } }} disabled={busy} onSend={send} />}
          {messages.length === 0 && <div className="genie-welcome"><div className="starter-list">{starters.map(starter => <Button variant="secondary" key={starter.text} disabled={busy} onClick={() => send({ text: starter.text, via: 'typed' })}><FoodPhoto food={starter.food} ratio="1 / 1" sizes="48px" priority /><span>{starter.text}</span><Icon name="chevron-right" /></Button>)}</div><p className="welcome-footnote">Speaks English, हिन्दी and Hinglish</p></div>}
          {turns.map(turn => <div className="conversation-turn" key={turn.id}>
            <ChatMessage message={turn.user} disabled={busy} onSend={send} />
            <div className="genie-reply" role="group" aria-label="Genie reply" ref={turn.id === activeTurn ? reply : null}>
              {turn.replies.map(message => message.event?.type === 'order'
                ? order && message.id === latestOrder?.id && <OrderCard key={message.id} order={order} onChange={updateOrder} disabled={busy || mock} track={!mock && !signInNeeded} onSignInRequired={showSignIn} />
                : <ChatMessage key={message.id} message={message} disabled={busy} previous={turn.id !== activeTurn || (message.event?.type === 'options' && message.id !== latestOptions?.id) || (message.event?.type === 'preview' && message.id !== latestPreview?.id)} offeredDishIds={offeredDishIds} onSend={send} />)}
              {busy && turn.id === activeTurn && <div className="waiting-message" role="status"><span className="waiting-dots" aria-hidden="true"><i /><i /><i /></span><span className="sr-only">Genie is looking…</span></div>}
            </div>
          </div>)}
          </div>
        </div>
        {hasNewMessages && <button className="new-messages button secondary" onClick={scrollToNewest}>New messages</button>}
        </div>
        {cartCount > 0 && <Link className="cart-line" href="/cart" onClick={() => { if (window.matchMedia?.('(max-width: 760px)').matches) closeGenie(); }} aria-label={`View cart, ${cartCount} ${cartCount === 1 ? 'item' : 'items'}`}>Cart · {cartCount} {cartCount === 1 ? 'item' : 'items'} · <Price value={cart?.total ?? 0} /> · View cart</Link>}
        <div className="composer-area"><ErrorNotice message={error} />
          {finishingOrder && <p className="activity" role="status">Finishing your order first…</p>}
          {signInNeeded && <p className="error-notice" role="alert">Your session expired. <Link href={signInPath()} target="_blank" rel="noreferrer">Sign in (new tab)</Link>, then send your message again. Your draft is still here.</p>}
          {voice.message && <p className="activity" role="status">{voice.message}</p>}
          {voice.consent && <VoiceNote onStart={voice.accept} onDecline={voice.decline} />}
          {voice.active ? <VoiceBar state={voice.state} level={voice.level} heard={voice.heard} live={voice.live} connecting={voice.connecting} muted={voice.muted} onTap={voice.tap} onEnd={voice.stop} /> : <>
          {voice.heard && dictatedDraft && text && <p className="heard-text">Heard: “{voice.heard}” <span>Check it before sending.</span></p>}
          {(voice.dictating || voice.typedSpeaking) && <p className="activity" role="status">{voice.dictating ? 'Listening…' : 'Genie is speaking · microphone off'}</p>}
          <form className="composer" onSubmit={e => { e.preventDefault(); if (text.trim()) send({ text: text.trim(), via: via.current }); }}>
            {(voice.canListen || voice.canSpeak) && <details className="voice-settings"><summary tabIndex={0} title="Voice settings"><Icon name="sliders" /><span className="sr-only">Voice settings</span></summary><div className="voice-options"><label className="language-label"><span className="sr-only">Voice language</span><select aria-label="Voice language" value={voice.language} disabled={busy || voice.dictating || voice.typedSpeaking} onChange={e => voice.setLanguage(e.target.value)}><option value="en-IN">English and Hinglish</option><option value="hi-IN">हिन्दी</option></select></label>{voice.canSpeak && <label className="speech-toggle"><input type="checkbox" checked={voice.readAloud} disabled={busy} onChange={e => voice.setReadAloud(e.target.checked)} />Read replies aloud</label>}</div></details>}
            <div className="composer-field">
            <label className="sr-only" htmlFor="message">Message Genie</label><textarea ref={composerInput} id="message" rows={1} maxLength={500} placeholder="Ask Genie…" value={text} disabled={busy} onChange={e => { voice.stop(); setText(e.target.value); setDictatedDraft(false); via.current = 'typed'; }} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
            {voice.canListen && <Button variant="text" className="icon-button mic-button" disabled={busy} onClick={voice.requestStart} aria-label={voice.dictating ? 'Stop microphone' : 'Start microphone'} aria-pressed={voice.dictating}><Icon name="mic" /></Button>}
            <Button type="submit" className="icon-button send-button" disabled={busy || !text.trim()} aria-label="Send message"><Icon name="send" /></Button>
            </div>
          </form>
          {text.length >= 400 && <div className="composer-meta"><span>{text.length}/500</span></div>}
          </>}
        </div>
        </>}
      </section>
  </aside>;
}
