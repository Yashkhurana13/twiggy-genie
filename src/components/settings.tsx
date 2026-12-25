'use client';
import { useEffect, useRef, useState } from 'react';
import { ALLERGENS, CITIES, DIETS, type Profile } from '@/core/types';
import { useRouter } from 'next/navigation';
import { api, requiresSignIn, type McpToken } from '@/lib/chat-client';
import { ErrorNotice } from './ui';
import styles from './settings.module.css';
import { useStore } from './store';
import { orderDate } from './order-card';
import { profileInput, type ProfileFields } from './profile-form';

function editableProfile(p: Profile): ProfileFields {
  return { name: p.name.replace(/^(Vegetarian|Jain|Non-vegetarian) demo$/, '$1'), diet: p.diet, allergens: p.allergens, city: p.city, defaultBudget: p.defaultBudget, addressText: p.addressText };
}
export default function Settings() {
  const router = useRouter();
  const { refreshUser, signInPath } = useStore();
  const [profile, setProfile] = useState<ProfileFields | null>(null);
  const [tokens, setTokens] = useState<McpToken[] | null>(null);
  const [profileError, setProfileError] = useState('');
  const [tokenError, setTokenError] = useState('');
  const [profileRetry, setProfileRetry] = useState(0);
  const [tokenRetry, setTokenRetry] = useState(0);
  const [label, setLabel] = useState('');
  const [secret, setSecret] = useState('');
  const [origin, setOrigin] = useState('');
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [noteTarget, setNoteTarget] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    api<Profile>('/api/me', { signal: abort.signal }).then(p => {
      if (!abort.signal.aborted) setProfile(editableProfile(p));
    }).catch(e => {
      if (abort.signal.aborted) return;
      if (requiresSignIn(e)) { router.replace(signInPath('/account')); return; }
      setProfileError(e instanceof Error ? e.message : 'Couldn’t load your profile.');
    });
    return () => abort.abort();
  }, [profileRetry, router, signInPath]);
  useEffect(() => {
    const abort = new AbortController();
    api<McpToken[]>('/api/tokens', { signal: abort.signal }).then(items => {
      if (abort.signal.aborted) return;
      setOrigin(window.location.origin);
      setTokens(items.filter(token => !token.revoked_at));
    }).catch(e => {
      if (abort.signal.aborted) return;
      if (requiresSignIn(e)) { router.replace(signInPath('/account')); return; }
      setTokenError(e instanceof Error ? e.message : 'Couldn’t load your connections.');
    });
    return () => abort.abort();
  }, [tokenRetry, router, signInPath]);
  async function run(action: () => Promise<void>, target: string) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true); setNoteTarget(target); setError(''); setStatus('');
    try { await action(); }
    catch (e) {
      if (requiresSignIn(e)) { setSecret(''); router.replace(signInPath('/account')); return; }
      setError(e instanceof Error ? e.message : 'Couldn’t save that. Try again.');
    } finally { locked.current = false; setBusy(false); }
  }
  async function saveProfile() {
    if (!profile) return;
    const saved = await api<Profile>('/api/me', { method: 'PATCH', body: JSON.stringify(profileInput(profile)) });
    setProfile(editableProfile(saved));
    await refreshUser();
    setStatus('Changes saved');
  }
  async function createToken() {
    const result = await api<{ token: string }>('/api/tokens', { method: 'POST', body: JSON.stringify({ label: label.trim() }) });
    setSecret(result.token); setLabel('');
    const items = await api<McpToken[]>('/api/tokens');
    setTokens(items.filter(token => !token.revoked_at));
  }
  async function copy(text: string, target: string, message = 'Copied. Keep your token somewhere safe.') {
    setNoteTarget(target); setError(''); setStatus('');
    try { await navigator.clipboard.writeText(text); setStatus(message); }
    catch { setError('Couldn’t copy. Select the text and copy it manually.'); }
  }
  function note(target: string) {
    return noteTarget === target ? <><ErrorNotice message={error} />{status && <p role="status" className="save-status">{status}</p>}</> : null;
  }
  const endpoint = `${origin}/mcp`;
  const desktop = JSON.stringify({ mcpServers: { twiggy: { command: 'npx', args: ['-y', 'mcp-remote', endpoint, '--header', `Authorization: Bearer ${secret}`] } } }, null, 2);
  const inspector = `npx @modelcontextprotocol/inspector\nTransport: Streamable HTTP\nURL: ${endpoint}\nHeader: Authorization: Bearer ${secret}`;
  return <main id="main" className={`page-content ${styles.page}`}>
    <div className="page-title"><h1>Account</h1><p className="muted">Manage your details, food preferences and connected apps.</p></div>
    <div className="settings-grid">
      <section className="settings-panel" aria-labelledby="profile-title">
        <h2 id="profile-title">Your details</h2>
        <ErrorNotice message={profileError} />
        {profileError ? <button className="button secondary" onClick={() => { setProfileError(''); setProfileRetry(n => n + 1); }}>Try again</button>
          : profile === null ? <p role="status">Getting your profile…</p>
          : <form onSubmit={e => { e.preventDefault(); void run(saveProfile, 'profile'); }}>
            <fieldset className={styles.fields} disabled={busy}>
              <label>Name<input autoComplete="name" required maxLength={100} value={profile.name} onChange={e => setProfile({ ...profile, name: e.target.value })} /></label>
              <label>City<select value={profile.city} onChange={e => setProfile({ ...profile, city: e.target.value as Profile['city'], lat: undefined, lng: undefined })}>{CITIES.map(city => <option key={city}>{city}</option>)}</select></label>
              <label>Delivery address<textarea required autoComplete="street-address" maxLength={500} rows={2} value={profile.addressText} onChange={e => setProfile({ ...profile, addressText: e.target.value })} /></label>
            </fieldset>
            <section aria-labelledby="preferences-title" className={styles.preferences}>
              <h2 id="preferences-title">Food preferences</h2><p className="muted">These are your usual preferences. You can add limits for an order in Genie.</p>
              <fieldset className={styles.fields} disabled={busy}>
                <label>Diet<select value={profile.diet} onChange={e => setProfile({ ...profile, diet: e.target.value as Profile['diet'] })}>{DIETS.map(diet => <option value={diet} key={diet}>{({ veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-vegetarian' })[diet]}</option>)}</select></label>
                <fieldset className={styles.allergies}><legend>Allergies (leave empty if none)</legend>{ALLERGENS.map(allergen => <label key={allergen}><input type="checkbox" checked={profile.allergens.includes(allergen)} onChange={e => setProfile({ ...profile, allergens: e.target.checked ? [...profile.allergens, allergen] : profile.allergens.filter(a => a !== allergen) })} />{allergen.replace('_', ' ')}</label>)}</fieldset>
                <label>Usual budget (₹, optional)<input type="number" min="0" max="2147483647" step="1" value={profile.defaultBudget ?? ''} onChange={e => setProfile({ ...profile, defaultBudget: e.target.value === '' ? null : Number(e.target.value) })} /></label>
              </fieldset>
            </section>
            <div className={styles.saveActions}><button className="button primary" disabled={busy}>Save changes</button>{note('profile')}</div>
          </form>}
      </section>
      <section className="settings-panel token-panel" aria-labelledby="token-title">
        <h2 id="token-title">Connect other AI apps</h2>
        <p className="muted">Use the MCP address and a token to let an AI app find food and manage orders with your Twiggy account. New tokens are shown once. Keep them private, and revoke a token to disconnect an app.</p>
        <ErrorNotice message={tokenError} />
        {tokenError ? <button className="button secondary" onClick={() => { setTokenError(''); setTokenRetry(n => n + 1); }}>Try again</button>
          : tokens === null ? <p role="status">Getting your connections…</p>
          : <>
            <div className="mcp-address"><strong>MCP address</strong><code>{endpoint}</code><button className="button secondary" disabled={busy} onClick={() => copy(endpoint, 'address', 'MCP address copied.')}>Copy MCP address</button>{note('address')}</div>
            <form className="token-form" onSubmit={e => { e.preventDefault(); void run(createToken, 'create-token'); }}>
              <label>Token label<input required maxLength={80} placeholder="e.g. My laptop" disabled={busy || Boolean(secret)} value={label} onChange={e => setLabel(e.target.value)} /></label>
              <button className="button primary" disabled={busy || Boolean(secret) || !label.trim()}>Create token</button>
            </form>{note('create-token')}
            <p className="fine-print">Your app will ask for this as a bearer token.</p>
            {secret && <section className="token-secret" aria-label="New token">
              <h3>Save this now. It won’t be shown again.</h3><code className="secret-value">{secret}</code>
              <button className="button secondary" disabled={busy} onClick={() => copy(secret, 'copy-token')}>Copy token</button>{note('copy-token')}
              <h3>Claude Desktop</h3><p>Add this to your Claude Desktop MCP configuration, then restart Claude Desktop.</p>
              <pre aria-label="Claude Desktop setup">{desktop}</pre><button className="button secondary" disabled={busy} onClick={() => copy(desktop, 'desktop')}>Copy Claude Desktop setup</button>{note('desktop')}
              <h3>MCP Inspector</h3><pre aria-label="MCP Inspector setup">{inspector}</pre>
              <button className="button secondary" disabled={busy} onClick={() => copy(inspector, 'inspector')}>Copy Inspector setup</button>{note('inspector')}
              <button className="button primary full" disabled={busy} onClick={() => setSecret('')}>I saved my token</button>
            </section>}
            <ul className="token-list">{tokens.map(token => <li key={token.id}>
              <div><strong>{token.label || 'MCP token'}</strong><small>Expires {orderDate(token.expires_at)}</small></div>
              <div><button className="text-button danger" aria-label={`Revoke ${token.label || 'MCP token'}`} disabled={busy} onClick={() => run(async () => {
                await api(`/api/tokens/${encodeURIComponent(token.id)}`, { method: 'DELETE' });
                setTokens(items => items?.filter(item => item.id !== token.id) ?? null); setSecret(''); setStatus('Token revoked.');
              }, `revoke:${token.id}`)}>Revoke</button>{note(`revoke:${token.id}`)}</div>
            </li>)}</ul>
            {noteTarget.startsWith('revoke:') && !tokens.some(token => `revoke:${token.id}` === noteTarget) && note(noteTarget)}
            {!tokens.length && <p className="fine-print">No connections yet. Create a token to get started.</p>}
          </>}
      </section>
    </div>
    <button className="button secondary signout" disabled={busy} onClick={() => run(async () => { await api('/api/auth/logout', { method: 'POST' }); setSecret(''); await refreshUser(); router.push('/'); }, 'signout')}>Sign out</button>{note('signout')}
  </main>;
}
