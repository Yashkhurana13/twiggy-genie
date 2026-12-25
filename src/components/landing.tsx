'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/chat-client';
import Shell, { ErrorNotice } from './shell';
import ProfileForm, { defaultProfile, profileInput } from './profile-form';

const demos = [
  { id: 'veg-peanut', title: 'Try vegetarian', note: 'No peanuts, please.', mark: 'V' },
  { id: 'jain', title: 'Try Jain', note: 'Jain food, all the way.', mark: 'J' },
  { id: 'nonveg-shellfish', title: 'Try non-vegetarian', note: 'Keep shellfish off the menu.', mark: 'N' },
] as const;
export default function Landing({ pleaseSignIn = false }: { pleaseSignIn?: boolean }) {
  const router = useRouter();
  const [signup, setSignup] = useState(false);
  const [profile, setProfile] = useState(defaultProfile);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function enter(path: string, body: unknown) {
    if (busy) return;
    setBusy(true); setError('');
    try { await api(path, { method: 'POST', body: JSON.stringify(body) }); router.push('/chat'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Couldn’t sign in. Try again.'); setBusy(false); }
  }
  return <Shell active="welcome"><main id="main" className="welcome-layout">
    <section className="welcome-board" aria-labelledby="welcome-title">
      <div className="board-top"><span>TWIGGY SPECIAL</span><span>नमस्ते / HELLO</span></div>
      <p className="eyebrow">Your cravings have company</p>
      <h1 id="welcome-title"><span className="desktop-hero-title">Hungry?<br />Genie’s<br /><span>on it.</span></span><span className="mobile-hero-title">Hungry? Sorted.</span></h1>
      <p className="board-copy"><span className="desktop-hero-copy">Tell Genie what sounds good. Get a few good picks, check your cart, and give the final yes.</span><span className="mobile-hero-copy">Tell Genie what sounds good.</span></p>
      <div className="board-rule" />
      <div className="board-bottom"><span>YOUR DIET.<br />YOUR BUDGET.<br />YOUR KIND OF FOOD.</span><span className="round-seal">FULL<br />ON<br />FLAVOUR</span></div>
    </section>
    <section className="welcome-entry" aria-label="Sign in or try a demo">
      {pleaseSignIn && <p className="connection-notice" role="status">Please sign in to continue.</p>}
      <span className="eyebrow">Pull up a seat</span><h2>What are you having?</h2><p className="muted">Take Genie for a spin. Each demo starts fresh.</p>
      <div className="demo-profiles">{demos.map(demo => <button className="demo-profile" key={demo.id} disabled={busy} onClick={() => enter('/api/demo', { profile: demo.id })}><span className={`diet-mark diet-${demo.mark}`}>{demo.mark}</span><span><strong>{demo.title}</strong><small>{demo.note}</small></span><span aria-hidden="true">↗</span></button>)}</div>
      <div className="or-rule"><span>or use your own account</span></div>
      <form onSubmit={e => { e.preventDefault(); const form = new FormData(e.currentTarget); void enter(`/api/auth/${signup ? 'signup' : 'login'}`, { email: form.get('email'), password: form.get('password'), ...(signup ? profileInput(profile) : {}) }); }}>
        <fieldset disabled={busy} className="form-fields"><label>Email<input name="email" type="email" maxLength={254} autoComplete="email" required placeholder="you@example.com" /></label><label>Password<input name="password" type="password" maxLength={1024} autoComplete={signup ? 'new-password' : 'current-password'} required minLength={signup ? 8 : undefined} /></label>
          {signup && <ProfileForm value={profile} onChange={setProfile} disabled={busy} />}
          <button className="button primary full" type="submit">{busy ? 'Getting your seat…' : signup ? 'Create account' : 'Sign in'}</button>
        </fieldset>
      </form><ErrorNotice message={error} />
      <button className="text-button" disabled={busy} onClick={() => { setSignup(!signup); setError(''); }}>{signup ? 'Already have an account? Sign in' : 'New here? Create an account'}</button>
      <p className="fine-print">Demo only. No payment and no real deliveries.</p>
    </section>
  </main></Shell>;
}
