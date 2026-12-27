// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import useChatScroll from '@/components/use-chat-scroll';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function setup({ tall = true, card = '' } = {}) {
  let api!: ReturnType<typeof useChatScroll>;
  let resize!: () => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe() {} disconnect() {}
  });
  let height = 1600, viewport = 400, replyHeight = tall ? 1000 : 120, top = 0;
  const writes = vi.fn();
  const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, this.dataset.testid === 'reply' ? 300 - top : 0, 300, this.dataset.testid === 'reply' ? replyHeight : viewport);
  });
  function Harness({ turn = 1, tick = 0 }) {
    api = useChatScroll();
    return <div ref={api.log} data-testid="log" tabIndex={0} {...api.handlers}>
      <div ref={api.content}><div ref={api.reply} data-testid="reply" key={turn}>
        <button className={card}>Option {tick}</button><p>Last line after the card</p>
      </div></div>
    </div>;
  }
  const view = render(<Harness />), log = view.getByTestId('log');
  Object.defineProperties(log, {
    scrollHeight: { get: () => height }, clientHeight: { get: () => viewport },
    scrollTop: { get: () => top, set: value => { writes(value); top = Math.max(0, Math.min(value, height - viewport)); } },
  });
  act(() => resize()); writes.mockClear();
  return { log, writes, bounds, api: () => api,
    rerender(tick = 0, turn = 1) { view.rerender(<Harness tick={tick} turn={turn} />); },
    resize(nextHeight = height, nextViewport = viewport, nextReplyHeight = replyHeight) {
      height = nextHeight; viewport = nextViewport; replyHeight = nextReplyHeight; act(() => resize());
    },
    scroll(value: number) { log.scrollTop = value; fireEvent.scroll(log); writes.mockClear(); },
  };
}
it('aligns a tall list once, lets the user reach the end, and never writes on twenty mic renders', () => {
  const s = setup(); expect(s.log.scrollTop).toBe(300);
  fireEvent.wheel(s.log, { deltaY: 100 }); s.scroll(1200);
  for (let i = 0; i < 20; i++) s.rerender(i);
  expect(s.log.scrollTop).toBe(1200); expect(s.writes).not.toHaveBeenCalled();
});
it.each(['preview-card', 'order-card'])('aligns to the entire log end including text after a %s', card => {
  const s = setup({ card }); expect(s.log.scrollTop).toBe(1200);
});
it('aligns short replies to the log end', () => {
  const s = setup({ tall: false }); expect(s.log.scrollTop).toBe(1200);
});
it('sticks to the end through content growth and composer/voice/keyboard viewport changes', () => {
  const s = setup(); fireEvent.keyDown(s.log, { key: 'End' }); s.scroll(1200);
  s.resize(1900); expect(s.log.scrollTop).toBe(1500);
  s.resize(1900, 200); expect(s.log.scrollTop).toBe(1700);
  s.resize(1900, 500); expect(s.log.scrollTop).toBe(1400);
  s.writes.mockClear(); s.resize(); s.rerender(); expect(s.writes).not.toHaveBeenCalled();
});
it('keeps following the end when a downward wheel at the end produces no scroll event', () => {
  const s = setup({ tall: false });
  fireEvent.wheel(s.log, { deltaY: 100 }); s.resize(1900);
  expect(s.log.scrollTop).toBe(1500);
});
it('cancels alignment before scrolling and does not snap the last 48 pixels to the end', () => {
  const s = setup(); fireEvent.wheel(s.log, { deltaY: 100 });
  s.resize(1700); expect(s.writes).not.toHaveBeenCalled();
  s.scroll(1270); s.rerender(); s.resize(1800);
  expect(s.log.scrollTop).toBe(1270); expect(s.writes).not.toHaveBeenCalled();
});
it.each(['wheel down', 'wheel up', 'touch momentum', 'keyboard', 'scrollbar', 'focus'])('ends reply alignment immediately for %s and never moves a reader in the middle', gesture => {
  const s = setup();
  if (gesture === 'wheel down') fireEvent.wheel(s.log, { deltaY: 100 });
  if (gesture === 'wheel up') fireEvent.wheel(s.log, { deltaY: -100 });
  if (gesture === 'keyboard') fireEvent.keyDown(s.log, { key: 'PageDown' });
  if (gesture === 'touch momentum') {
    fireEvent.touchStart(s.log, { touches: [{ clientY: 300 }] });
    fireEvent.touchMove(s.log, { touches: [{ clientY: 200 }] }); fireEvent.touchEnd(s.log);
  }
  if (gesture === 'scrollbar') {
    fireEvent.pointerDown(s.log, { clientX: 295, clientY: 100 });
    fireEvent.pointerMove(s.log, { clientX: 295, clientY: 200 }); fireEvent.pointerUp(s.log);
  }
  if (gesture === 'focus') fireEvent.focus(s.log.querySelector('button')!);
  s.scroll(600); s.rerender(1); s.resize(1800); act(() => s.api().arrival()); s.rerender(2);
  expect(s.log.scrollTop).toBe(600); expect(s.writes).not.toHaveBeenCalled(); expect(s.api().hasNewMessages).toBe(true);
});
it('recognises classic native scrollbar scrolling even without pointer events', () => {
  const s = setup(); s.scroll(700); s.rerender(); s.resize(1800);
  expect(s.log.scrollTop).toBe(700); expect(s.writes).not.toHaveBeenCalled();
});
it('the new messages button goes to the end and stays there through another arrival', () => {
  const s = setup(); fireEvent.wheel(s.log, { deltaY: -100 }); s.scroll(100);
  act(() => s.api().arrival()); expect(s.api().hasNewMessages).toBe(true);
  act(() => s.api().scrollToNewest()); expect(s.log.scrollTop).toBe(1200);
  s.resize(2000); expect(s.log.scrollTop).toBe(1600);
});
it('aligns a new tall turn while following, but gestures cancel that turn alignment', () => {
  const s = setup({ tall: false });
  act(() => s.api().followReply()); s.rerender(0, 2); s.resize(2000, 400, 1100);
  expect(s.log.scrollTop).toBe(300);
  fireEvent.wheel(s.log, { deltaY: 100 }); s.scroll(800); s.resize(2200);
  expect(s.log.scrollTop).toBe(800);
});

it.each(['touch', 'pointer', 'focus'])('keeps following after a plain %s at the end', interaction => {
  const s = setup({ tall: false });
  if (interaction === 'touch') { fireEvent.touchStart(s.log, { touches: [{ clientY: 300 }] }); fireEvent.touchEnd(s.log); }
  if (interaction === 'pointer') { fireEvent.pointerDown(s.log); fireEvent.pointerUp(s.log); }
  if (interaction === 'focus') fireEvent.focus(s.log.querySelector('button')!);
  expect(s.api().isFollowing()).toBe(true);
  s.rerender(1); expect(s.writes).not.toHaveBeenCalled();
  s.resize(1900); expect(s.log.scrollTop).toBe(1500);
  act(() => s.api().arrival()); expect(s.api().hasNewMessages).toBe(false);
  s.scroll(900); s.resize(2100);
  expect(s.log.scrollTop).toBe(900); expect(s.writes).not.toHaveBeenCalled();
});
it.each([0.25, 3.99, 4, 4.01])('uses a four pixel end tolerance: %s', gap => {
  const s = setup({ tall: false }); s.scroll(1200 - gap);
  fireEvent.touchStart(s.log, { touches: [{ clientY: 300 }] });
  expect(s.api().isFollowing()).toBe(gap <= 4);
  s.resize(1900);
  expect(s.log.scrollTop).toBe(gap <= 4 ? 1500 : 1200 - gap);
});

it.each(['wheel', 'keyboard', 'touch move'])('waits for actual scrolling before leaving the end after %s', interaction => {
  const s = setup({ tall: false });
  if (interaction === 'wheel') fireEvent.wheel(s.log, { deltaY: -100 });
  if (interaction === 'keyboard') fireEvent.keyDown(s.log, { key: 'ArrowUp' });
  if (interaction === 'touch move') {
    fireEvent.touchStart(s.log, { touches: [{ clientY: 300 }] });
    fireEvent.touchMove(s.log, { touches: [{ clientY: 400 }] });
  }
  expect(s.api().isFollowing()).toBe(true);
  s.resize(1900); expect(s.log.scrollTop).toBe(1500);
  s.scroll(900); s.resize(2100);
  expect(s.log.scrollTop).toBe(900); expect(s.writes).not.toHaveBeenCalled();
});
