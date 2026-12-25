'use client';
import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/chat-client';
import { Button, ErrorNotice, toast } from './ui';
import { FoodPhoto } from './food-photo';
import { Icon } from './icons';
import { useStore, safeNext } from './store';
import styles from './signin.module.css';
import ProfileForm, { defaultProfile, profileInput } from './profile-form';

export default function Landing({ pleaseSignIn = false, next, demoAccount }: { pleaseSignIn?: boolean; next?: string; demoAccount?: { email: string; password: string } }) {
  const router = useRouter();
  const { refreshUser } = useStore();
  const [signup, setSignup] = useState(false);
  const [step, setStep] = useState(0);
  const [profile, setProfile] = useState(defaultProfile);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const active = useRef(true);
  const [error, setError] = useState('');
  const [copyError, setCopyError] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const focusStep = useRef(false);
  const id = useId();
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => { if (focusStep.current) { heading.current?.focus(); focusStep.current = false; } }, [step]);
  function selectTab(create: boolean) { if (locked.current) return; focusStep.current = false; setSignup(create); setStep(0); setError(''); setCopyError(''); }
  async function enter(path: string, body: unknown) {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError('');
    try {
      await api(path, { method: 'POST', body: JSON.stringify(body) });
      if (!active.current) return;
      await refreshUser();
      if (active.current) router.push(safeNext(next));
    } catch (e) {
      if (active.current) { setError(e instanceof Error ? e.message : 'Couldn’t sign in. Try again.'); locked.current = false; setBusy(false); }
    }
  }
  async function copy(value: string, label: string) {
    setCopyError('');
    try { await navigator.clipboard.writeText(value); if (active.current) toast(`${label} copied`); }
    catch { if (active.current) setCopyError('Couldn’t copy. Select the text and copy it manually.'); }
  }
  return <main id="main" className={styles.signin}>
    <div className={styles.hero}>
      <FoodPhoto food="Mysore Masala Dosa" ratio="1 / 1" sizes="(max-width: 760px) 100vw, 50vw" priority />
      <div className={styles.heroCopy}><Link href="/" className={`wordmark ${styles.wordmark}`}>twiggy</Link><p>Good food,<br />checked for you.</p></div>
    </div>
    <div className={styles.formSide}>
      <div className={styles.formContent}>
        {pleaseSignIn && <p className="notice" role="status">Please sign in to continue.</p>}
        <div ref={tabs} className={styles.tabs} role="tablist" aria-label="Your account" onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || busy) return;
          event.preventDefault();
          const create = event.key === 'End' || (event.key !== 'Home' && !signup);
          selectTab(create); tabs.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[create ? 1 : 0]?.focus();
        }}>
          <button type="button" role="tab" id={`${id}-signin`} aria-controls={`${id}-panel`} aria-selected={!signup} tabIndex={signup ? -1 : 0} disabled={busy} onClick={() => selectTab(false)}>Sign in</button>
          <button type="button" role="tab" id={`${id}-signup`} aria-controls={`${id}-panel`} aria-selected={signup} tabIndex={signup ? 0 : -1} disabled={busy} onClick={() => selectTab(true)}>Create account</button>
        </div>
        <section role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${signup ? 'signup' : 'signin'}`}>
          <h1 ref={heading} tabIndex={-1}>{signup ? 'Create account' : 'Sign in'}</h1>
          <p className={styles.intro}>{signup ? (step === 0 ? 'Step 1 of 2 · Your details' : 'Step 2 of 2 · Your food, your way') : 'Your next good meal starts here.'}</p>
          <form onSubmit={e => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const enteredEmail = String(form.get('email') ?? email);
            const enteredPassword = String(form.get('password') ?? password);
            if (signup && step === 0) { setEmail(enteredEmail); setPassword(enteredPassword); focusStep.current = true; setStep(1); return; }
            void enter(`/api/auth/${signup ? 'signup' : 'login'}`, { email: enteredEmail, password: enteredPassword, ...(signup ? profileInput(profile) : {}) });
          }}>
            <fieldset disabled={busy} className={styles.fields}>
              {(!signup || step === 0) && <>
                {signup && <label>Name<input autoComplete="name" required maxLength={100} value={profile.name} onChange={e => setProfile({ ...profile, name: e.target.value })} /></label>}
                <label>Email<input name="email" type="email" value={email} onChange={e => setEmail(e.target.value)} maxLength={254} autoComplete="email" required placeholder="you@example.com" /></label>
                <div><label htmlFor={`${id}-password`}>Password</label><div className={styles.password}><input id={`${id}-password`} name="password" type={showPassword ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} maxLength={1024} autoComplete={signup ? 'new-password' : 'current-password'} required minLength={signup ? 8 : undefined} /><Button variant="text" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} aria-controls={`${id}-password`} onClick={() => setShowPassword(value => !value)}>{showPassword ? 'Hide' : 'Show'}</Button></div></div>
              </>}
              {signup && step === 1 && <ProfileForm value={profile} onChange={setProfile} disabled={busy} />}
              <ErrorNotice message={error} />
              <div className={styles.actions}>
                {signup && step === 1 && <Button variant="text" disabled={busy} onClick={() => { focusStep.current = true; setStep(0); }}><Icon name="arrow-left" size={16} />Back</Button>}
                <Button className="full" type="submit" busy={busy}>{signup ? (step === 0 ? 'Continue' : 'Create account') : 'Sign in'}</Button>
              </div>
            </fieldset>
          </form>
        </section>
        {!signup && demoAccount && <section className={styles.demo} aria-label="Just looking around? Use the demo account.">
          <p>Just looking around? Use the demo account.</p>
          <dl>{(['email', 'password'] as const).map(key => <div key={key}><dt>{key === 'email' ? 'Email' : 'Password'}</dt><dd>{demoAccount[key]}</dd><Button variant="text" className={styles.copy} disabled={busy} aria-label={`Copy demo ${key}`} onClick={() => void copy(demoAccount[key], key === 'email' ? 'Email' : 'Password')}>Copy</Button></div>)}</dl>
          <ErrorNotice message={copyError} />
          <Button variant="secondary" className="full" disabled={busy} onClick={() => { setEmail(demoAccount.email); setPassword(demoAccount.password); }}>Fill in for me</Button>
        </section>}
      </div>
    </div>
  </main>;
}
