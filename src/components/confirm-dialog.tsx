'use client';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import styles from './confirm-dialog.module.css';
import { Button } from './ui';

type Question = { heading: string; message: string; action: string; safe: string; opener?: HTMLElement | null };
type Request = Question & { answer: (approved: boolean) => void };

export function ConfirmDialog({ request }: { request: Request }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const safe = useRef<HTMLButtonElement>(null);
  const answered = useRef(false);
  const title = useId();
  const description = useId();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    safe.current?.focus();
    return () => { element.close(); };
  }, []);
  function answer(approved: boolean) {
    if (answered.current) return;
    answered.current = true;
    dialog.current?.close();
    request.answer(approved);
    setTimeout(() => { if (request.opener?.isConnected) request.opener.focus(); }, 0);
  }
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={title} aria-describedby={description}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); answer(false); } }}
    onCancel={event => { event.preventDefault(); answer(false); }}>
    <h2 id={title}>{request.heading}</h2><p id={description}>{request.message}</p>
    <div className={styles.actions}>
      <button ref={safe} type="button" className="button secondary" onClick={() => answer(false)}>{request.safe}</button>
      <Button className={styles.danger} onClick={() => answer(true)}>{request.action}</Button>
    </div>
  </dialog>;
}

export function useConfirmDialog() {
  const [request, setRequest] = useState<Request | null>(null);
  const pending = useRef<((approved: boolean) => void) | null>(null);
  useEffect(() => () => { pending.current?.(false); }, []);
  const ask = useCallback((question: Question): Promise<boolean> => {
    if (pending.current) return Promise.resolve(false);
    return new Promise(resolve => {
      pending.current = resolve;
      setRequest({ ...question, opener: question.opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null), answer: approved => {
        pending.current = null; setRequest(null); resolve(approved);
      } });
    });
  }, []);
  return { ask, dialog: request ? <ConfirmDialog request={request} /> : null };
}
