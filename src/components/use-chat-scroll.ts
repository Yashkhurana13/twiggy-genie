'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FocusEvent, KeyboardEvent, PointerEvent, TouchEvent, UIEvent, WheelEvent } from 'react';

function replyTop(log: HTMLDivElement, reply: HTMLDivElement | null) {
  if (!reply || reply.querySelector('.preview-card, .order-card')) return log.scrollHeight - log.clientHeight;
  const bounds = reply.getBoundingClientRect();
  const style = getComputedStyle(log);
  const topInset = parseFloat(style.paddingTop) || 0;
  const bottomInset = parseFloat(style.paddingBottom) || 0;
  // A new tall list starts with its text and first option. Everything else
  // includes the entire tail of the log, even content after a card.
  return bounds.height > log.clientHeight - topInset - bottomInset
    ? bounds.top - log.getBoundingClientRect().top + log.scrollTop - topInset
    : log.scrollHeight - log.clientHeight;
}
export default function useChatScroll(enabled = true) {
  const log = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const reply = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const alignment = useRef<'reply' | 'end'>('reply');
  const revision = useRef(0);
  const touchY = useRef<number | null>(null);
  const lastTop = useRef(0);
  const measured = useRef<{ log: HTMLDivElement; reply: HTMLDivElement | null; height: number; viewport: number; width: number; replyHeight: number; card: boolean; revision: number } | null>(null);
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const arrival = useCallback(() => {
    revision.current++;
    if (!following.current) setHasNewMessages(true);
  }, []);
  const followReply = useCallback(() => {
    following.current = true; alignment.current = 'reply'; revision.current++; setHasNewMessages(false);
  }, []);
  const isFollowing = useCallback(() => following.current, []);
  const writeTop = useCallback((element: HTMLDivElement, top: number) => {
    const target = Math.max(0, Math.min(top, element.scrollHeight - element.clientHeight));
    if (element.scrollTop !== target) element.scrollTop = target;
    lastTop.current = element.scrollTop;
  }, []);
  const sync = useCallback(() => {
    const element = log.current;
    if (!enabled || !element) return;
    const next = { log: element, reply: reply.current, height: element.scrollHeight, viewport: element.clientHeight, width: element.clientWidth,
      replyHeight: reply.current?.getBoundingClientRect().height ?? 0, card: !!reply.current?.querySelector('.preview-card, .order-card'), revision: revision.current };
    const previous = measured.current;
    measured.current = next;
    if (previous && (Object.keys(next) as (keyof typeof next)[]).every(key => next[key] === previous[key])) return;
    if (following.current) writeTop(element, alignment.current === 'reply' ? replyTop(element, reply.current) : element.scrollHeight - element.clientHeight);
    else lastTop.current = element.scrollTop;
  }, [enabled, writeTop]);
  useLayoutEffect(sync);
  useEffect(() => {
    if (!enabled || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(sync);
    if (log.current) observer.observe(log.current);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [enabled, sync]);
  function gesture(towardsEnd = false) {
    const element = log.current;
    following.current = !!(towardsEnd && element && element.scrollHeight - element.clientHeight - element.scrollTop <= 1);
    alignment.current = 'end';
    if (following.current) setHasNewMessages(false);
  }
  function onScroll(event: UIEvent<HTMLDivElement>) {
    const element = event.currentTarget;
    // Layout can clamp scrollTop as the viewport changes. A native scrollbar
    // scroll with unchanged geometry still counts, even without pointer events.
    if (element.scrollHeight !== measured.current?.height || element.clientHeight !== measured.current?.viewport) return;
    if (element.scrollTop === lastTop.current) return;
    lastTop.current = element.scrollTop;
    alignment.current = 'end';
    following.current = element.scrollHeight - element.clientHeight - element.scrollTop <= 1;
    if (following.current) setHasNewMessages(false);
  }
  function onWheel(event: WheelEvent<HTMLDivElement>) { if (event.deltaY) gesture(event.deltaY > 0); }
  function onTouchStart(event: TouchEvent<HTMLDivElement>) { touchY.current = event.touches[0]?.clientY ?? null; gesture(); }
  function onTouchMove(event: TouchEvent<HTMLDivElement>) {
    const next = event.touches[0]?.clientY;
    if (next !== undefined && touchY.current !== null && next !== touchY.current) gesture(next < touchY.current);
    touchY.current = next ?? null;
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (['ArrowUp', 'PageUp', 'Home', 'ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) {
      gesture(['ArrowDown', 'PageDown', 'End'].includes(event.key) || event.key === ' ' && !event.shiftKey);
    }
  }
  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    // Native scrollbars may be overlay or consume layout width. Also stop on
    // blank-log dragging; no direction inference is needed to relinquish control.
    if (event.target === event.currentTarget) gesture();
  }
  function onFocusCapture(event: FocusEvent<HTMLDivElement>) { if (event.target !== event.currentTarget) gesture(); }
  function scrollToNewest() {
    following.current = true; alignment.current = 'end'; setHasNewMessages(false);
    if (log.current) writeTop(log.current, log.current.scrollHeight - log.current.clientHeight);
    log.current?.focus({ preventScroll: true });
  }
  return { log, content, reply, arrival, isFollowing, followReply, hasNewMessages, scrollToNewest,
    handlers: { onScroll, onWheel, onTouchStart, onTouchMove, onKeyDown, onPointerDown, onFocusCapture } };
}
