'use client';
import { useEffect, useState } from 'react';
import type { Profile } from '@/core/types';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/chat-client';
import Shell, { ErrorNotice } from './shell';
import ProfileForm, { defaultProfile, type ProfileFields } from './profile-form';
type Token = { id: string; label: string; expires_at: string };
export default function Settings() {
  const router = useRouter();
  const [profile, setProfile] = useState<ProfileFields>(defaultProfile);
  const [loaded, setLoaded] = useState(false);
  const [tokens, setTokens] = useState<Token[]>([]);
  const [label, setLabel] = useState('');
  const [secret, setSecret] = useState('');
  const [origin, setOrigin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    Promise.all([
      api<Profile | { profile: Profile }>('/api/me', { signal: abort.signal }),
      api<Token[] | { tokens: Token[] }>('/api/tokens', { signal: abort.signal }),
    ]).then(([result, items]) => {
      if (abort.signal.aborted) return;
      setOrigin(window.location.origin);
      const p = 'profile' in result ? result.profile : result;
      setProfile({ name: p.name, diet: p.diet, allergens: p.allergens, city: p.city, defaultBudget: p.defaultBudget, addressText: p.addressText });
      setTokens(Array.isArray(items) ? items : items.tokens); setLoaded(true);
    }).catch(e => { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : 'Couldn’t load settings.'); });
    return () => abort.abort();
  }, []);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(''); setStatus('');
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : 'Couldn’t save that. Try again.'); }
    finally { setBusy(false); }
  }
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setStatus('Copied. Keep your token somewhere safe.'); }
    catch { setError('Couldn’t copy. Select the text and copy it manually.'); }
  }
  const endpoint = `${origin}/mcp`;
  const desktop = JSON.stringify({ mcpServers: { twiggy: { command: 'npx', args: ['-y', 'mcp-remote', endpoint, '--header', `Authorization: Bearer ${secret}`] } } }, null, 2);
  const inspector = `npx @modelcontextprotocol/inspector\nTransport: Streamable HTTP\nURL: ${endpoint}\nHeader: Authorization: Bearer ${secret}`;
  return <Shell active="settings"><main id="main" className="page-content"><div className="page-title"><span className="eyebrow">JUST THE WAY YOU LIKE IT</span><h1>Your corner<span className="red-period">.</span></h1><p className="muted">The food rules Genie starts with. Your address stays here.</p></div><ErrorNotice message={error} /><p role="status" className="save-status">{status}</p>{!loaded && !error && <p role="status">Getting your settings…</p>}
    <div className="settings-grid"><section className="settings-panel"><h2>Your profile</h2><p className="muted">Chat can add limits. Change your saved preferences here.</p><form onSubmit={e => { e.preventDefault(); void run(async () => { await api('/api/me', { method: 'PATCH', body: JSON.stringify(profile) }); setStatus('Profile saved. Check a fresh preview before ordering.'); }); }}><ProfileForm value={profile} onChange={setProfile} disabled={busy || !loaded} /><button className="button primary" disabled={busy || !loaded}>{busy ? 'Saving…' : 'Save profile'}</button></form></section>
    <section className="settings-panel token-panel"><span className="eyebrow">TAKE TWIGGY WITH YOU</span><h2>MCP connections</h2><p className="muted">Connect Claude Desktop or MCP Inspector to your Twiggy account. New tokens are shown once.</p><form className="token-form" onSubmit={e => { e.preventDefault(); void run(async () => { const result = await api<{ token: string }>('/api/tokens', { method: 'POST', body: JSON.stringify({ label: label.trim() }) }); setSecret(result.token); setLabel(''); const items = await api<Token[] | { tokens: Token[] }>('/api/tokens'); setTokens(Array.isArray(items) ? items : items.tokens); }); }}><label>Token label<input required maxLength={80} placeholder="e.g. My laptop" disabled={busy || !loaded || Boolean(secret)} value={label} onChange={e => setLabel(e.target.value)} /></label><button className="button primary" disabled={busy || !loaded || Boolean(secret) || !label.trim()}>Create token</button></form>
      {secret && <section className="token-secret" aria-label="New token"><h3>Save this now. It won’t be shown again.</h3><code className="secret-value">{secret}</code><button className="button secondary" disabled={busy} onClick={() => copy(secret)}>Copy token</button><h3>Claude Desktop</h3><p>Add this to your Claude Desktop MCP configuration, then restart Claude Desktop.</p><pre aria-label="Claude Desktop setup">{desktop}</pre><button className="button secondary" disabled={busy} onClick={() => copy(desktop)}>Copy Claude Desktop setup</button><h3>MCP Inspector</h3><pre aria-label="MCP Inspector setup">{inspector}</pre><button className="button secondary" disabled={busy} onClick={() => copy(inspector)}>Copy Inspector setup</button><button className="button primary full" disabled={busy} onClick={() => setSecret('')}>I saved my token</button></section>}
      <ul className="token-list">{tokens.map(token => <li key={token.id}><div><strong>{token.label || 'MCP token'}</strong><small>Expires {new Date(token.expires_at).toLocaleDateString('en-IN')}</small></div><button className="text-button danger" aria-label={`Revoke ${token.label || 'MCP token'}`} disabled={busy} onClick={() => run(async () => { await api(`/api/tokens/${encodeURIComponent(token.id)}`, { method: 'DELETE' }); setTokens(items => items.filter(item => item.id !== token.id)); setSecret(''); setStatus('Token revoked.'); })}>Revoke</button></li>)}</ul>{loaded && !tokens.length && <p className="fine-print">No connections yet. Create a token to get started.</p>}
    </section></div><button className="button secondary signout" disabled={busy} onClick={() => run(async () => { await api('/api/auth/logout', { method: 'POST' }); setSecret(''); router.push('/'); })}>Sign out</button>
  </main></Shell>;
}
