'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import type { Profile } from '@/core/types';
import type { CartOut } from '@/core/schemas';
import { api, ApiError, requiresSignIn } from '@/lib/chat-client';

// GET /api/me returns requireUser's Profile, including its camelCase fields.
export type MeOut = Profile;
export type Store = {
  user: MeOut | null;
  ready: boolean;
  cart: CartOut | null;
  setCart(cart: CartOut | null): void;
  readCart(): Promise<CartOut>;
  refreshCart(options?: { clearOnError?: boolean }): Promise<void>;
  refreshUser(): Promise<void>;
  setQuantity(dishId: string, quantity: number, options?: { replaceCart?: boolean }): Promise<CartOut>;
  genieOpen: boolean;
  openGenie(prompt?: string): void;
  closeGenie(): void;
  signInPath(next?: string): string;
};

export function safeNext(next?: string | null): string {
  // Reject escapes as well as their decoded forms; the router must see a local path.
  if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//') || /[\\%\s\u0000-\u001f\u007f]/.test(next)) return '/';
  return next;
}
const StoreContext = createContext<Store | null>(null);
const SessionContext = createContext<{
  epoch: number; prompt: { text: string; id: number } | null;
  mock: boolean; setMock(value: boolean): void; cartVersion(): number;
} | null>(null);

export function announceOrderChange() {
  window.dispatchEvent(new Event('twiggy:orders-changed'));
  if (typeof window.BroadcastChannel === 'function') {
    const channel = new window.BroadcastChannel('twiggy:orders');
    channel.postMessage(null); channel.close();
  }
}
export function useOrderChanges(onChange: () => void) {
  useEffect(() => {
    const channel = typeof window.BroadcastChannel === 'function' ? new window.BroadcastChannel('twiggy:orders') : null;
    window.addEventListener('twiggy:orders-changed', onChange);
    channel?.addEventListener('message', onChange);
    return () => {
      window.removeEventListener('twiggy:orders-changed', onChange);
      channel?.removeEventListener('message', onChange); channel?.close();
    };
  }, [onChange]);
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [user, setUser] = useState<MeOut | null>(null);
  const [ready, setReady] = useState(false);
  const [cart, updateCart] = useState<CartOut | null>(null);
  const [genieOpen, setGenieOpen] = useState(false);
  const [prompt, setPrompt] = useState<{ text: string; id: number } | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [mock, setMock] = useState(false);
  const identity = useRef(0);
  const userRef = useRef<MeOut | null>(null);
  const cartRef = useRef<CartOut | null>(null);
  const cartRevision = useRef(0);
  // Reads invalidate older reads without discarding a queued write's result.
  const cartReadRevision = useRef(0);
  const userRevision = useRef(0);
  const userLoaded = useRef(false);
  const promptId = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const cartChannel = useRef<BroadcastChannel | null>(null);
  const setCart = useCallback((value: CartOut | null, broadcast = true) => {
    ++cartRevision.current;
    cartRef.current = value; updateCart(value);
    window.dispatchEvent(new Event('twiggy:cart-changed'));
    if (broadcast) cartChannel.current?.postMessage(null);
  }, []);
  const clearIdentity = useCallback(() => {
    ++identity.current;
    setCart(null); setPrompt(null); setMock(false); setEpoch(value => value + 1);
  }, [setCart]);
  const refreshCart = useCallback(async ({ clearOnError = false } = {}) => {
    const session = identity.current;
    let pending;
    do { pending = queue.current; await pending.catch(() => {}); } while (pending !== queue.current);
    if (session !== identity.current || !userRef.current) return;
    const revision = cartRevision.current;
    const read = ++cartReadRevision.current;
    try {
      const value = await api<CartOut>('/api/cart');
      if (session === identity.current && revision === cartRevision.current && read === cartReadRevision.current) {
        if (JSON.stringify(value) !== JSON.stringify(cartRef.current)) setCart(value, false);
      }
    } catch (error) {
      if (requiresSignIn(error) || clearOnError) {
        if (session === identity.current && revision === cartRevision.current && read === cartReadRevision.current) setCart(null);
      }
      throw error;
    }
  }, [setCart]);
  const refreshUser = useCallback(async () => {
    const revision = ++userRevision.current;
    let value: MeOut | null;
    try { value = await api<MeOut>('/api/me'); }
    catch (error) { if (requiresSignIn(error)) value = null; else throw error; }
    if (revision !== userRevision.current) return;
    const changed = JSON.stringify(userRef.current) !== JSON.stringify(value);
    if (changed && userLoaded.current) clearIdentity();
    userLoaded.current = true;
    userRef.current = value; setUser(value); setReady(true);
    if (changed && value) await refreshCart();
  }, [clearIdentity, refreshCart]);
  useEffect(() => {
    const changed = () => {
      // Invalidate in-flight requests immediately, even when signing back into the same account.
      ++userRevision.current; clearIdentity(); userRef.current = null; setUser(null); setReady(false);
      void refreshUser().catch(() => setReady(true));
    };
    const focus = () => { void refreshUser().then(() => refreshCart()).catch(() => {}); };
    const cartChanged = () => {
      ++cartReadRevision.current;
      window.dispatchEvent(new Event('twiggy:cart-changed'));
      void refreshCart().catch(() => {});
    };
    const cartUpdates = typeof window.BroadcastChannel === 'function' ? new window.BroadcastChannel('twiggy:cart') : null;
    cartChannel.current = cartUpdates;
    cartUpdates?.addEventListener('message', cartChanged);
    const channel = typeof window.BroadcastChannel === 'function' ? new window.BroadcastChannel('twiggy:identity') : null;
    channel?.addEventListener('message', changed);
    window.addEventListener('twiggy:identity', changed);
    window.addEventListener('focus', focus);
    void refreshUser().catch(() => setReady(true));
    const requests = { userRevision, identity, cartRevision };
    return () => {
      ++requests.userRevision.current; ++requests.identity.current; ++requests.cartRevision.current;
      window.removeEventListener('twiggy:identity', changed); window.removeEventListener('focus', focus);
      channel?.close();
      cartChannel.current = null; cartUpdates?.close();
    };
  }, [clearIdentity, refreshUser, refreshCart]);
  const readCartNow = useCallback(async (session: number): Promise<CartOut> => {
    if (session !== identity.current || !userRef.current) throw new ApiError('Sign in to change your cart.', 401, 'UNAUTHENTICATED');
    const revision = cartRevision.current;
    const read = ++cartReadRevision.current;
    const value = await api<CartOut>('/api/cart');
    if (session !== identity.current) throw new ApiError('Sign in to change your cart.', 401, 'UNAUTHENTICATED');
    if (revision === cartRevision.current && read === cartReadRevision.current && JSON.stringify(value) !== JSON.stringify(cartRef.current)) setCart(value, false);
    return value;
  }, [setCart]);
  const readCart = useCallback((): Promise<CartOut> => {
    const session = identity.current;
    const read = queue.current.catch(() => {}).then(() => readCartNow(session));
    queue.current = read;
    return read;
  }, [readCartNow]);
  const setQuantity = useCallback((dishId: string, quantity: number, options?: { replaceCart?: boolean }): Promise<CartOut> => {
    window.dispatchEvent(new Event('twiggy:cart-changed'));
    cartChannel.current?.postMessage(null);
    const session = identity.current;
    const change = queue.current.catch(() => {}).then(async () => {
      if (session !== identity.current || !userRef.current) throw new ApiError('Sign in to change your cart.', 401, 'UNAUTHENTICATED');
      const shouldAdd = (current: CartOut | null) => quantity !== 0 && !current?.items.some(item => item.dish.id === dishId);
      const current = !cartRef.current || shouldAdd(cartRef.current) ? await readCartNow(session) : cartRef.current;
      const add = shouldAdd(current);
      const write = async (add: boolean) => {
        const revision = ++cartRevision.current;
        const value = await api<CartOut>(add ? '/api/cart/items' : `/api/cart/items/${encodeURIComponent(dishId)}`, {
          method: add ? 'POST' : 'PATCH',
          body: JSON.stringify(add ? { dish_id: dishId, quantity, ...(options?.replaceCart !== undefined ? { replace_cart: options.replaceCart } : {}) } : { quantity }),
        });
        if (session === identity.current && revision === cartRevision.current) setCart(value);
        return value;
      };
      try { return await write(add); }
      catch (error) {
        if (add || !(error instanceof ApiError) || error.code !== 'NOT_FOUND') throw error;
        return write(shouldAdd(await readCartNow(session)));
      }
    });
    queue.current = change;
    return change;
  }, [readCartNow, setCart]);
  const openGenie = useCallback((text?: string) => {
    if (text !== undefined) setPrompt({ text, id: ++promptId.current });
    setGenieOpen(true);
  }, []);
  const closeGenie = useCallback(() => setGenieOpen(false), []);
  const signInPath = useCallback((next?: string) => {
    const path = safeNext(next ?? pathname);
    return `/signin?next=${encodeURIComponent(path)}`;
  }, [pathname]);
  const cartVersion = useCallback(() => cartRevision.current, []);
  return <StoreContext.Provider value={{ user, ready, cart, setCart, readCart, refreshCart, refreshUser, setQuantity, genieOpen, openGenie, closeGenie, signInPath }}>
    <SessionContext.Provider value={{ epoch, prompt, mock, setMock, cartVersion }}>{children}</SessionContext.Provider>
  </StoreContext.Provider>;
}
export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useStore must be used inside StoreProvider.');
  return store;
}
export function useGenieSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error('Genie must be used inside StoreProvider.');
  return session;
}
