'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/chat-client';
import { ErrorNotice } from './ui';
import { useStore, safeNext } from './store';
import styles from './signin.module.css';
import ProfileForm, { defaultProfile, profileInput } from './profile-form';

const profiles = [
  { id: 'veg-peanut', title: 'Vegetarian, no peanuts' },
  { id: 'jain', title: 'Jain' },
  { id: 'nonveg-shellfish', title: 'Non-vegetarian, no shellfish' },
] as const;
export default function Landing({ pleaseSignIn = false, next }: { pleaseSignIn?: boolean; next?: string }) {
  const router = useRouter();
  const { refreshUser } = useStore();
  const [signup, setSignup] = useState(false);
  const [profile, setProfile] = useState(defaultProfile);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function enter(path: string, body: unknown) {
    if (busy) return;
    setBusy(true); setError('');
    try { await api(path, { method: 'POST', body: JSON.stringify(body) }); await refreshUser(); router.push(safeNext(next)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Couldn’t sign in. Try again.'); setBusy(false); }
  }
  return <main id="main" className={styles.signin}>
      {pleaseSignIn && <p className="notice" role="status">Please sign in to continue.</p>}
      <h1>{signup ? 'Create account' : 'Sign in'}</h1>
      <section aria-label="Ready-made profiles"><h2>Look around with a ready-made profile</h2>
      <div className={styles.profiles}>{profiles.map(profile => <button className="button secondary" key={profile.id} disabled={busy} onClick={() => enter('/api/demo', { profile: profile.id })}>{profile.title}</button>)}</div></section>
      <p className="muted">Or use your own account.</p>
      <form onSubmit={e => { e.preventDefault(); const form = new FormData(e.currentTarget); void enter(`/api/auth/${signup ? 'signup' : 'login'}`, { email: form.get('email'), password: form.get('password'), ...(signup ? profileInput(profile) : {}) }); }}>
        <fieldset disabled={busy} className="form-fields"><label>Email<input name="email" type="email" maxLength={254} autoComplete="email" required placeholder="you@example.com" /></label><label>Password<input name="password" type="password" maxLength={1024} autoComplete={signup ? 'new-password' : 'current-password'} required minLength={signup ? 8 : undefined} /></label>
          {signup && <ProfileForm value={profile} onChange={setProfile} disabled={busy} />}
          <button className="button primary full" type="submit">{signup ? 'Create account' : 'Sign in'}</button>
        </fieldset>
      </form><ErrorNotice message={error} />
      <button className="text-button" disabled={busy} onClick={() => { setSignup(!signup); setError(''); }}>{signup ? 'Already have an account? Sign in' : 'New here? Create an account'}</button>
  </main>;
}
