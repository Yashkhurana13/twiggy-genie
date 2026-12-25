'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, TouchEvent, UIEvent, WheelEvent } from 'react';

function alignReply(log: HTMLDivElement | null, reply: HTMLDivElement | null) {
  if (!log || !reply) return;
  const previews = reply.querySelectorAll<HTMLElement>('.preview-card');
  const target = previews.item(previews.length - 1) ?? reply.querySelector<HTMLElement>('.order-card') ?? reply;
  const bounds = target.getBoundingClientRect();
  if (!bounds.height) { log.scrollTop = log.scrollHeight; return; }
  const style = getComputedStyle(log);
  const topInset = parseFloat(style.paddingTop) || 0;
  const bottomInset = parseFloat(style.paddingBottom) || 0;
  const top = bounds.top - log.getBoundingClientRect().top + log.scrollTop;
  const available = log.clientHeight - topInset - bottomInset;
  // Tall replies start with their text and first option; fitting bills show every action.
  log.scrollTop = Math.max(0, bounds.height > available ? top - topInset : top + bounds.height - log.clientHeight + bottomInset);
}
export default function useChatScroll(enabled = true) {
  const log = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const reply = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const direction = useRef<'up' | 'down' | null>(null);
  const touchY = useRef<number | null>(null);
  const dragY = useRef<number | null>(null);
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const arrival = useCallback(() => { if (!following.current) setHasNewMessages(true); }, []);
  const followReply = useCallback(() => {
    following.current = true; direction.current = null; setHasNewMessages(false);
  }, []);
  const isFollowing = useCallback(() => following.current, []);
  useLayoutEffect(() => { if (following.current) alignReply(log.current, reply.current); });
  useEffect(() => {
    if (!enabled || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { if (following.current) alignReply(log.current, reply.current); });
    if (log.current) observer.observe(log.current);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [enabled]);
  function gesture(next: 'up' | 'down') {
    direction.current = next;
    if (next === 'up') following.current = false;
  }
  function onScroll(event: UIEvent<HTMLDivElement>) {
    const element = event.currentTarget;
    // A scroll event alone may be caused by layout or by our own scrollTop write.
    if (direction.current === 'down' && element.scrollHeight - element.clientHeight - element.scrollTop < 48) followReply();
  }
  function onWheel(event: WheelEvent<HTMLDivElement>) {
    if (event.deltaY) gesture(event.deltaY < 0 ? 'up' : 'down');
  }
  function onTouchStart(event: TouchEvent<HTMLDivElement>) { touchY.current = event.touches[0]?.clientY ?? null; }
  function onTouchMove(event: TouchEvent<HTMLDivElement>) {
    const next = event.touches[0]?.clientY;
    if (next !== undefined && touchY.current !== null && next !== touchY.current) gesture(next > touchY.current ? 'up' : 'down');
    touchY.current = next ?? null;
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) gesture('up');
    if (['ArrowDown', 'PageDown', 'End'].includes(event.key) || (event.key === ' ' && !event.shiftKey)) gesture('down');
  }
  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget && event.clientX >= event.currentTarget.getBoundingClientRect().right - 18) dragY.current = event.clientY;
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (dragY.current !== null && event.clientY !== dragY.current) gesture(event.clientY < dragY.current ? 'up' : 'down');
    if (dragY.current !== null) dragY.current = event.clientY;
  }
  function onPointerUp() { dragY.current = null; }
  function scrollToNewest() {
    followReply(); alignReply(log.current, reply.current); log.current?.focus({ preventScroll: true });
  }
  return { log, content, reply, arrival, isFollowing, followReply, hasNewMessages, scrollToNewest,
    handlers: { onScroll, onWheel, onTouchStart, onTouchMove, onKeyDown, onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp } };
}
