'use client';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import type { CartOut, OrderOut } from '@/core/schemas';
import { api, rupees, streamTurn, type Turn } from '@/lib/chat-client';
import { createRecognition, recognitionAvailable, speak, speechAvailable, stopSpeech, type Recognition } from '@/lib/voice';
import Shell, { ErrorNotice } from './shell';
import Cart from './cart';
import OrderCard from './order-card';

import ChatMessage, { type Message } from './chat-message';
import type { Confirmation } from './confirmation';
const subscribeCapabilities = () => () => {};
const unavailableOnServer = () => false;
const starters = ['Something spicy under ₹300', 'Quick South Indian breakfast', 'Help me pick dinner'];
export default function Chat({ mock = false }: { mock?: boolean }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState('');
  const [cart, setCart] = useState<CartOut | null>(null);
  const [order, setOrder] = useState<OrderOut | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [mode, setMode] = useState<'ai' | 'basic'>('ai');
  const [drawer, setDrawer] = useState(false);
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const micAvailable = useSyncExternalStore(subscribeCapabilities, recognitionAvailable, unavailableOnServer);
  const outputAvailable = useSyncExternalStore(subscribeCapabilities, speechAvailable, unavailableOnServer);
  const [activeTurn, setActiveTurn] = useState(0);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [readAloud, setReadAloud] = useState(false);
  const [language, setLanguage] = useState('en-IN');
  const [heard, setHeard] = useState('');
  const via = useRef<'typed' | 'voice'>('typed');
  const currentTurn = useRef(0);
  const nextId = useRef(0);
  const running = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const app = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const cartButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const updateOrder = useCallback((value: OrderOut) => {
    setOrder(value);
    if (!following.current) setHasNewMessages(true);
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    if (!mock) {
      api<CartOut>('/api/cart', { signal: abort.signal }).then(value => { if (!abort.signal.aborted && currentTurn.current === 0) setCart(value); }).catch(e => { if (!abort.signal.aborted && currentTurn.current === 0) setNotice(e instanceof Error ? e.message : 'Sign in to load your cart.'); });
    }
    return () => { abort.abort(); controller.current?.abort(); recognition.current?.abort(); stopSpeech(); };
  }, [mock]);
  useEffect(() => {
    if (!busy && activeTurn > 0 && following.current) composerInput.current?.focus({ preventScroll: true });
  }, [busy, activeTurn]);
  useEffect(() => {
    if (following.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, order, busy]);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (following.current && log.current) log.current.scrollTop = log.current.scrollHeight;
    });
    if (log.current) observer.observe(log.current);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, []);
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
  useEffect(() => {
    if (!drawer || !dialog.current) return;
    const element = dialog.current;
    const opener = cartButton.current;
    if (element.showModal) element.showModal(); else element.setAttribute('open', '');
    closeButton.current?.focus();
    return () => { element.close?.(); opener?.focus(); };
  }, [drawer]);

  function stopListening() { const mic = recognition.current; recognition.current = null; mic?.abort(); setListening(false); }
  async function send(input: Turn) {
    if (running.current) return;
    running.current = true; setBusy(true); setError(''); setNotice('');
    if (!following.current) setHasNewMessages(true);
    stopListening(); stopSpeech(); setSpeaking(false);
    setText(''); setHeard(''); via.current = 'typed';
    const turn = ++currentTurn.current;
    setActiveTurn(turn);
    const label = input.text ?? (input.choose_dish_id ? 'Let’s try this one.' : input.action === 'confirm' ? 'Confirm' : 'Cancel');
    const userMessage = { id: nextId.current++, turn, user: label };
    setMessages(previous => [...previous, userMessage]);
    const abort = new AbortController(); controller.current = abort;
    try {
      for await (const event of streamTurn(input, { signal: abort.signal, mock })) {
        if (abort.signal.aborted) break;
        if (event.type === 'cart') setCart(event.cart);
        else if (event.type === 'preview') setCart(event.preview);
        else if (event.type === 'order') { updateOrder(event.order); setCart(null); }
        else if (event.type === 'mode') setMode(event.mode);
        else if (event.type === 'error') setError(event.message);
        if (event.type === 'text' && readAloud) {
          speak(event.text, language, () => { stopListening(); setSpeaking(true); }, () => setSpeaking(Boolean(window.speechSynthesis?.speaking || window.speechSynthesis?.pending)));
        }
        if (['cart', 'order', 'mode', 'error', 'done'].includes(event.type)) continue;
        if (!following.current) setHasNewMessages(true);
        const message = { id: nextId.current++, turn, event };
        setMessages(previous => {
          if (event.type === 'tool_end') {
            const start = previous.findIndex(message => message.turn === turn && message.event?.type === 'tool_start' && message.event.id === event.id);
            if (start !== -1) return previous.map((message, index) => index === start ? { ...message, event } : message);
          }
          return [...previous, message];
        });
      }
    } catch (e) {
      if (!abort.signal.aborted) setError(e instanceof Error ? e.message : 'Genie lost the connection. Try again.');
    } finally {
      if (!abort.signal.aborted) { running.current = false; setBusy(false); }
    }
  }
  function startListening() {
    if (running.current || speaking || window.speechSynthesis?.speaking || window.speechSynthesis?.pending) return;
    if (listening) { stopListening(); return; }
    const mic = createRecognition(language);
    if (!mic) return;
    recognition.current = mic;
    mic.onresult = event => {
      if (recognition.current !== mic) return;
      const transcript = Array.from(event.results).map(result => result[0]?.transcript ?? '').join(' ').trim();
      setHeard(transcript); setText(transcript); via.current = 'voice';
      stopListening();
    };
    mic.onerror = () => { if (recognition.current !== mic) return; setError('Couldn’t hear you. Allow microphone access or type your message.'); stopListening(); };
    mic.onend = () => { if (recognition.current === mic) { recognition.current = null; setListening(false); } };
    try { mic.start(); setListening(true); setError(''); } catch { setError('Microphone unavailable. Type your message instead.'); }
  }
  async function newChat() {
    if (running.current) return;
    running.current = true; setBusy(true); stopListening(); stopSpeech(); setSpeaking(false);
    setActiveTurn(++currentTurn.current);
    following.current = true; setHasNewMessages(false);
    try {
      if (!mock) await api('/api/chat', { method: 'DELETE' });
      setMessages([]); setCart(null); setOrder(null); setHeard(''); setText(''); setError(''); setNotice('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Couldn’t start a new chat. Try again.'); }
    finally { running.current = false; setBusy(false); }
  }
  function scrollToNewest() {
    following.current = true; setHasNewMessages(false);
    if (log.current) { log.current.scrollTop = log.current.scrollHeight; log.current.focus({ preventScroll: true }); }
  }
  function cartAction(action: 'confirm' | 'reject') {
    setDrawer(false);
    void send({ action, via: 'typed' });
  }
  const confirmation = messages.reduce<Confirmation | null>((latest, message) =>
    message.turn === activeTurn && message.event?.type === 'preview' ? message.event : latest, null);
  const cartCount = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  return <Shell active="chat" mock={mock} containerRef={app}>
    <main id="main" className="chat-layout">
      <section className="chat-room" aria-label="Chat with Genie">
        <header className="chat-heading"><div className="genie-avatar" aria-hidden="true">g<span>✳</span></div><div><h1>Genie</h1><p>{mock ? 'Fixture demo · no server actions' : 'A little help. A good meal.'}</p></div><button className="text-button new-chat" disabled={busy} onClick={newChat}>New chat</button></header>
        {mock && <p className="mock-notice">Development fixture · sample food and orders</p>}
        {mode === 'basic' && <p className="basic-mode"><strong>Basic mode</strong><span>Simple matching. Same safety checks.</span></p>}
        {notice && <p className="connection-notice" role="status">{notice} {!mock && <Link href="/">Sign in</Link>}</p>}
        <div className="conversation">
        <div className="chat-log" tabIndex={0} role="log" aria-label="Conversation" aria-live="polite" aria-relevant="additions text" ref={log} onScroll={e => {
          const element = e.currentTarget;
          following.current = element.scrollHeight - element.clientHeight - element.scrollTop < 48;
          if (following.current) setHasNewMessages(false);
        }}>
          <div className="chat-log-content" ref={content}>
          {messages.length === 0 && <div className="genie-welcome"><span className="eyebrow">HELLO, HUNGRY FRIEND</span><h2>Good food.<br /><span>Less figuring out.</span></h2><p>Tell me what you’re craving.<br />A dish, a budget, or just a mood.</p><div className="starter-list">{starters.map(starter => <button key={starter} disabled={busy} onClick={() => send({ text: starter, via: 'typed' })}>{starter}</button>)}</div><p className="welcome-footnote">Your diet and allergies stay with every order.</p></div>}
          {messages.map(message => <ChatMessage key={message.id} message={message} disabled={busy || message.turn !== activeTurn} onSend={send} />)}
          {order && <OrderCard order={order} onChange={updateOrder} disabled={busy || mock} track={!mock} />}
          {busy && <div className="waiting-message" role="status"><span className="waiting-dots" aria-hidden="true"><i /><i /><i /></span><span>Genie is on it…</span></div>}
          </div>
        </div>
        {hasNewMessages && <button className="new-messages button secondary" onClick={scrollToNewest}>New messages</button>}
        </div>
        <button ref={cartButton} className="mobile-cart-button" disabled={busy} aria-label={`Open cart, ${cartCount} items`} onClick={() => setDrawer(true)}><span>Your cart <b>{cartCount}</b></span><span>{rupees(cart?.total ?? 0)} · View cart</span></button>
        <div className="composer-area"><ErrorNotice message={error} />
          {heard && <p className="heard-text">Heard: “{heard}” <span>Check it before sending.</span></p>}
          {(listening || speaking) && <p className="activity" role="status">{listening ? 'Listening… say what sounds good.' : 'Genie is speaking · microphone off'}</p>}
          <form className="composer" onSubmit={e => { e.preventDefault(); if (text.trim()) void send({ text: text.trim(), via: via.current }); }}>
            <label className="sr-only" htmlFor="message">Message Genie</label><textarea ref={composerInput} id="message" rows={1} maxLength={500} placeholder="Craving something? Ask Genie…" value={text} disabled={busy} onChange={e => { setText(e.target.value); via.current = 'typed'; }} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
            {micAvailable && <button type="button" className={`mic-button ${listening ? 'listening' : ''}`} disabled={busy || speaking} onClick={startListening} aria-label={listening ? 'Stop microphone' : 'Start microphone'} aria-pressed={listening}><MicIcon /></button>}
            <button className="send-button" disabled={busy || !text.trim()} aria-label="Send message"><span aria-hidden="true">↑</span></button>
          </form>
          <div className="composer-meta"><span>{text.length}/500 · Enter to send</span><div>{(micAvailable || outputAvailable) && <label className="language-label"><span className="sr-only">Voice language</span><select aria-label="Voice language" value={language} disabled={busy || listening || speaking} onChange={e => setLanguage(e.target.value)}><option value="en-IN">English (India)</option><option value="hi-IN">हिन्दी</option></select></label>}{outputAvailable && <label className="speech-toggle"><input type="checkbox" checked={readAloud} disabled={busy} onChange={e => { setReadAloud(e.target.checked); if (!e.target.checked) { stopSpeech(); setSpeaking(false); } }} />Read replies aloud</label>}</div></div>
        </div>
      </section>
      <aside className="desktop-cart" aria-label="Live cart"><Cart cart={cart} confirmation={confirmation} disabled={busy} onAction={cartAction} /></aside>
    </main>
    {drawer && <dialog ref={dialog} className="cart-drawer" aria-label="Your cart" aria-modal="true" onCancel={e => { e.preventDefault(); setDrawer(false); }} onKeyDown={e => { if (e.key === 'Escape') setDrawer(false); }}><button ref={closeButton} className="drawer-close button secondary" onClick={() => setDrawer(false)} aria-label="Close cart">Close <span aria-hidden="true">×</span></button><Cart cart={cart} confirmation={confirmation} disabled={busy} onAction={cartAction} /></dialog>}
  </Shell>;
}
function MicIcon() { return <svg width="21" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8" /></svg>; }
