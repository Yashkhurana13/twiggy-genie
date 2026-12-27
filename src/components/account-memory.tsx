'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, requiresSignIn } from '@/lib/chat-client';
import { Button, ErrorNotice, Skeleton } from './ui';
import { useConfirmDialog } from './confirm-dialog';
import { orderDate } from './order-card';
import styles from './settings.module.css';

const groups = [['name', 'Name'], ['like', 'Likes'], ['dislike', 'Dislikes'], ['person', 'People'], ['note', 'Notes']] as const;
type Memory = { items: { id: string; kind: typeof groups[number][0]; text: string }[]; last_chats: { at: string; text: string }[] };

export default function AccountMemory({ onSignIn }: { onSignIn(): void }) {
  const [memory, setMemory] = useState<Memory | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [removing, setRemoving] = useState<string | null>(null);
  const locked = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  const focusAfter = useRef<number | null>(null);
  const { ask, dialog } = useConfirmDialog();
  useEffect(() => {
    const abort = new AbortController();
    api<Memory>('/api/chat/memory', { signal: abort.signal }).then(value => {
      if (!Array.isArray(value.items) || !Array.isArray(value.last_chats)) throw new Error('Couldn’t load Genie’s memories.');
      if (!abort.signal.aborted) setMemory(value);
    }).catch(e => {
      if (abort.signal.aborted) return;
      if (requiresSignIn(e)) { onSignIn(); return; }
      setError(e instanceof Error ? e.message : 'Couldn’t load Genie’s memories.');
    });
    return () => abort.abort();
  }, [retry, onSignIn]);
  useLayoutEffect(() => {
    if (focusAfter.current === null || removing !== null) return;
    const buttons = panel.current?.querySelectorAll<HTMLButtonElement>('[data-remove-memory]');
    const next = buttons?.[Math.min(focusAfter.current, buttons.length - 1)];
    (next ?? heading.current)?.focus({ preventScroll: true });
    focusAfter.current = null;
  }, [memory, removing]);
  async function remove(id?: string) {
    if (locked.current || !memory) return;
    locked.current = true;
    setRemoving(id ?? 'all'); setError('');
    const buttons = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('[data-remove-memory]') ?? []);
    const index = buttons.findIndex(button => button.dataset.removeMemory === id);
    try {
      await api(id === undefined ? '/api/chat/memory' : `/api/chat/memory/${encodeURIComponent(id)}`, { method: 'DELETE' });
      focusAfter.current = id === undefined ? -1 : index;
      setMemory(value => id === undefined ? { items: [], last_chats: [] } : value && { ...value, items: value.items.filter(item => item.id !== id) });
    } catch (e) {
      if (requiresSignIn(e)) { onSignIn(); return; }
      setError(e instanceof Error ? e.message : 'Couldn’t remove that memory. Try again.');
    } finally { locked.current = false; setRemoving(null); }
  }
  async function forget() {
    if (await ask({ heading: 'Forget everything?', message: 'This removes everything Genie remembers and all saved chat summaries.', action: 'Forget everything', safe: 'Keep memories' })) await remove();
  }
  const empty = memory && !memory.items.length && !memory.last_chats.length;
  return <section ref={panel} id="memory" className={styles.panel} aria-labelledby="memory-title" aria-busy={removing !== null}>
    <h2 ref={heading} tabIndex={-1} id="memory-title">What Genie remembers</h2>
    <p className="muted">Genie saves a short summary after each chat, so you don&apos;t have to repeat yourself. Diet and allergies always come from your food preferences.</p>
    <ErrorNotice message={error} />
    {memory === null ? error ? <Button variant="secondary" onClick={() => { setError(''); setRetry(n => n + 1); }}>Try again</Button> : <Skeleton label="Getting Genie’s memories…" />
      : empty ? <p>Nothing saved yet. Chat with Genie and it will remember what matters.</p>
        : <>
          {groups.map(([kind, label]) => {
            const items = memory.items.filter(item => item.kind === kind);
            return items.length > 0 && <div key={kind} className={styles.memoryGroup}>
              <h3>{label}</h3>
              <ul className={styles.memoryList}>{items.map(item => <li key={item.id}>
                <span>{item.text}</span><Button variant="text" data-remove-memory={item.id} aria-label={`Remove ${item.text}`} disabled={removing !== null} onClick={() => void remove(item.id)}>{removing === item.id ? 'Removing…' : 'Remove'}</Button>
              </li>)}</ul>
            </div>;
          })}
          {memory.last_chats.length > 0 && <div className={styles.memoryGroup}><h3>Last chats</h3><ul className={styles.memoryList}>{memory.last_chats.map((chat, index) => <li key={`${chat.at}-${index}`}><div><time dateTime={chat.at}>{orderDate(chat.at)}</time><p>{chat.text}</p></div></li>)}</ul></div>}
          <Button variant="secondary" disabled={removing !== null} busy={removing === 'all'} onClick={() => void forget()}>Forget everything</Button>
        </>}
    {dialog}
  </section>;
}
