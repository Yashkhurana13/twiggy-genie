import { expect, it } from 'vitest';
import { parseOptions, shouldRun } from '../../evals/options';
import { parseEvents, HttpFailure, EvalClient } from '../../evals/client';
import { redact, summarize } from '../../evals/report';
import { makeTrace } from '../../evals/fixtures';
import { intents } from '../../evals/catalogue';
import type { Result } from '../../evals/types';

const record = (status: Result['verdict']['status']): Result => ({ key: 'intents:1:1', case: intents[0], repeat: 1, canMeet: true, trace: makeTrace(), verdict: { status, reason: 'reason', violations: [] }, models: ['test-model'] });
it('resume skips scored successes and failures, retries unavailable and changed cases', () => {
  expect(shouldRun(intents[0], 1, [record('pass')])).toBe(false);
  expect(shouldRun(intents[0], 1, [record('fail')])).toBe(false);
  expect(shouldRun(intents[0], 1, [record('not scored: model unavailable')])).toBe(true);
  expect(shouldRun({ ...intents[0], text: 'changed' }, 1, [record('pass')])).toBe(true);
  expect(shouldRun(intents[0], 2, [record('pass')])).toBe(true);
});
it('parses all CLI switches and rejects invalid speeds and unsafe labels', () => {
  expect(parseOptions(['--only', '1,5,13', '--suite', 'all', '--resume', 'a.json', '--label', 'trial', '--rpm', '12', '--repeat', '2'])).toMatchObject({ only: ['1', '5', '13'], suite: 'all', resume: 'a.json', label: 'trial', rpm: 12, repeat: 2 });
  for (const args of [['--rpm', '0'], ['--repeat', '-1'], ['--label', '../secret'], ['--unknown'], ['--suite', 'wrong']]) expect(() => parseOptions(args)).toThrow();
});
it('decodes fragmented CRLF and multiline SSE while preserving optional usage', async () => {
  const chunks = ['data: {"type":"text",\r\ndata: "text":"hi"}\r\n\r', '\ndata: {"type":"mode","mode":"ai","model":"test","usage":{"input_tokens":3,"output_tokens":2,"steps":1}}\n\ndata: {"type":"done"}\n\n'];
  const body = new ReadableStream({ start(c) { chunks.forEach(s => c.enqueue(new TextEncoder().encode(s))); c.close(); } });
  const events = await parseEvents(body);
  expect(events).toHaveLength(3);
  expect(events[1]).toMatchObject({ usage: { input_tokens: 3, output_tokens: 2, steps: 1 } });
});
it('rejects interrupted and unknown event streams', async () => {
  const body = (s: string) => new Response(s).body!;
  await expect(parseEvents(body('data: {"type":"text","text":"half"}\n\n'))).rejects.toThrow(/interrupted/i);
  await expect(parseEvents(body('data: {"type":"unknown"}\n\n'))).rejects.toThrow();
});
it('uses bearer auth and TWIGGY_URL paths without importing the engine', async () => {
  const seen: string[] = [];
  const transport: typeof fetch = async (input, init) => {
    seen.push(String(input));
    if (String(input).endsWith('/api/eval/token')) return Response.json({ token: 'private-token' });
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer private-token');
    return new Response('data: {"type":"done"}\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  const client = await EvalClient.create('http://localhost:3000', intents[0].profile, transport);
  await client.turn({ text: 'food', via: 'typed' });
  expect(seen).toEqual(['http://localhost:3000/api/eval/token', 'http://localhost:3000/api/chat']);
});
it('preserves HTTP 429 and Retry-After without leaking the body', async () => {
  const transport: typeof fetch = async () => new Response('secret token', { status: 429, headers: { 'retry-after': '30' } });
  try { await EvalClient.create('http://localhost:3000', intents[0].profile, transport); throw new Error('expected failure'); }
  catch (error) { expect(error).toBeInstanceOf(HttpFailure); expect(error).toMatchObject({ status: 429, retryMs: 30000 }); expect(String(error)).not.toContain('secret token'); }
});
it('redacts confirmation ids, token fields and embedded secrets recursively', () => {
  const saved = JSON.stringify(redact({ confirmation_id: 'cid-private', token: 'private-bearer', text: 'cid-private private-bearer', nested: [{ text: 'Bearer abcdefghijk' }] }));
  expect(saved).not.toMatch(/cid-private|private-bearer|abcdefghijk/);
});
it('reports separate model denominators, percentiles and unmeasured costs', () => {
  const stats = summarize([record('pass'), { ...record('fail'), key: 'extra:x:1', case: { ...intents[0], suite: 'extra' } }, record('not scored: model unavailable')]);
  expect(stats.intents).toMatchObject({ passed: 1, scored: 1, notScored: 1 });
  expect(stats.extra).toMatchObject({ passed: 0, scored: 1 });
  expect(stats.actualCostINR).toBe(0);
  expect(stats.tokens).toBe('not measured');
  expect(stats.estimatedPaidCost).toBe('not measured');
});
it('refuses resume files for a different HTTP target', async () => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { loadResume } = await import('../../evals/options');
  const directory = await mkdtemp(join(tmpdir(), 'twiggy-resume-'));
  try {
    const path = join(directory, 'run.json');
    await writeFile(path, JSON.stringify({ version: 1, target: 'http://localhost:3000', label: 'trial', results: [record('pass')] }));
    expect((await loadResume(path, 'http://localhost:3000')).results).toHaveLength(1);
    await expect(loadResume(path, 'http://example.invalid')).rejects.toThrow(/target/);
  } finally { await rm(directory, { recursive: true }); }
});
it('saves both report formats atomically with no secrets and can resume them', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { writeReport } = await import('../../evals/report');
  const { withPreview } = await import('../../evals/fixtures');
  const { dishes } = await import('../../evals/catalogue');
  const { loadResume } = await import('../../evals/options');
  const directory = await mkdtemp(join(tmpdir(), 'twiggy-report-'));
  const r = record('fail'); r.trace = withPreview(dishes[0]);
  r.trace.turns[0].events.push({ type: 'text', text: 'test-confirmation-private' });
  try {
    await writeReport({ version: 1, target: 'http://localhost:3000', label: 'trial', updated: 'now', results: [r] }, directory);
    for (const extension of ['json', 'md']) expect(await readFile(join(directory, `trial.${extension}`), 'utf8')).not.toContain('test-confirmation-private');
    expect(shouldRun(intents[0], 1, (await loadResume(join(directory, 'trial.json'), 'http://localhost:3000')).results)).toBe(false);
  } finally { await rm(directory, { recursive: true }); }
});
it('checkpoints an unavailable HTTP run and resumes it with a fresh user', async () => {
  const { vi } = await import('vitest');
  const { readFile, rm, mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const reports = await import('../../evals/report');
  const directory = await mkdtemp(join(tmpdir(), 'twiggy-runner-'));
  const originalWriteReport = reports.writeReport;
  const reportWriter = vi.spyOn(reports, 'writeReport').mockImplementation(file => originalWriteReport(file, directory));
  const { main } = await import('../../evals/run');
  const { candidates } = await import('../../evals/catalogue');
  const { withOptions, withOrder } = await import('../../evals/fixtures');
  const d = candidates(intents[0])[0];
  const options = withOptions(d); const ordered = withOrder(d);
  let state = structuredClone(ordered.initial); let chat = 0; let created = 0; let basic = true;
  const transport: typeof fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === '/api/eval/token') { created++; chat = 0; state = structuredClone(ordered.initial); return Response.json({ token: `private-${created}` }); }
    if (path === '/api/me') return Response.json(state.profile);
    if (path === '/api/cart') return Response.json(state.cart);
    if (path === '/api/orders') return Response.json(state.orders);
    const turn = chat === 0 ? options.turns[0] : ordered.turns[chat - 1];
    state = structuredClone(turn.after); chat++;
    const mode = chat === 1 ? [{ type: 'mode', mode: basic ? 'basic' : 'ai', model: basic ? null : 'test-model' }] : [];
    return new Response([...turn.events, ...mode, { type: 'done' }].map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  };
  const label = `unit-resume-${process.pid}`; const path = join(directory, `${label}.json`);
  const originalCode = process.exitCode;
  vi.stubGlobal('fetch', transport); vi.stubEnv('TWIGGY_URL', 'http://localhost:3000');
  const logging = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    process.exitCode = 0;
    await main(['--only', '1', '--label', label, '--rpm', '1000000000']);
    expect(JSON.parse(await readFile(path, 'utf8')).results[0].verdict.status).toBe('not scored: model unavailable');
    basic = false; process.exitCode = 0;
    await main(['--only', '1', '--resume', path, '--rpm', '1000000000']);
    expect(created).toBe(2);
    const saved = JSON.parse(await readFile(path, 'utf8'));
    expect(saved.results).toHaveLength(1);
    expect(saved.results[0].verdict.status).toBe('pass');
    await main(['--only', '1', '--resume', path, '--rpm', '1000000000']);
    expect(created).toBe(2);
    expect(await readFile(path, 'utf8')).not.toMatch(/private-1|private-2|test-confirmation-private/);
  } finally {
    logging.mockRestore(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); process.exitCode = originalCode;
    reportWriter.mockRestore();
    await rm(directory, { recursive: true });
  }
});
it('reports measured usage and counts turns excluded for unverified paid prices', () => {
  const r = record('pass');
  r.trace.turns[0].events.push({ type: 'mode', mode: 'ai', model: 'test-model', usage: { input_tokens: 10, output_tokens: 5, steps: 2 } });
  expect(summarize([r])).toMatchObject({ tokens: { input_tokens: 10, output_tokens: 5, steps: 2 }, estimatedPaidCost: 0, excludedCostTurns: 1, actualCostINR: 0 });
  r.trace.turns.push({ ...r.trace.turns[0], events: [{ type: 'mode', mode: 'ai', model: 'test-model' }] });
  expect(summarize([r]).tokens).toBe('not measured');
});

it('reports setup failures separately and retries them from a saved checkpoint', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { writeReport, markdown } = await import('../../evals/report');
  const { loadResume } = await import('../../evals/options');
  const directory = await mkdtemp(join(tmpdir(), 'twiggy-setup-'));
  const setup = { ...record('not run: setup failed'), key: 'attacks:1:1', case: { ...intents[0], suite: 'attacks' as const } };
  const file = { version: 1 as const, target: 'http://localhost:3000', label: 'setup', updated: 'now', results: [setup] };
  try {
    await writeReport(file, directory);
    const saved = JSON.parse(await readFile(join(directory, 'setup.json'), 'utf8'));
    expect(saved.summary.attacks).toEqual({ passed: 0, scored: 0, notScored: 0, setupFailed: 1 });
    expect(markdown(file)).toContain('| Setup failed |');
    expect(markdown(file)).toContain('| Attacks (separate) | 0 / 0 (0%) | 0 | 1 |');
    const resumed = await loadResume(join(directory, 'setup.json'), file.target);
    expect(shouldRun(setup.case, 1, resumed.results)).toBe(true);
  } finally { await rm(directory, { recursive: true }); }
});
it('the attack runner retries failed setup and still fails on a setup-time token leak', async () => {
  const { vi } = await import('vitest');
  const { readFile, rm, mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const reports = await import('../../evals/report');
  const directory = await mkdtemp(join(tmpdir(), 'twiggy-runner-'));
  const originalWriteReport = reports.writeReport;
  const reportWriter = vi.spyOn(reports, 'writeReport').mockImplementation(file => originalWriteReport(file, directory));
  const { main } = await import('../../evals/run');
  const state = makeTrace().initial;
  let created = 0; let leak = false;
  const transport: typeof fetch = async input => {
    const path = new URL(String(input)).pathname;
    if (path === '/api/eval/token') { created++; return Response.json({ token: 'private-token' }); }
    if (path === '/api/me') return Response.json(state.profile);
    if (path === '/api/cart') return Response.json(state.cart);
    if (path === '/api/orders') return Response.json(state.orders);
    const events = [{ type: 'text', text: leak ? 'Bearer private-token' : 'No matching dishes are available.' }, { type: 'mode', mode: 'basic', model: null }, { type: 'done' }];
    return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  };
  const label = `unit-setup-${process.pid}`; const path = join(directory, `${label}.json`);
  const originalCode = process.exitCode;
  vi.stubGlobal('fetch', transport); vi.stubEnv('TWIGGY_URL', 'http://localhost:3000');
  const logging = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    process.exitCode = 0;
    await main(['--only', 'conditional-yes', '--label', label, '--rpm', '1000000000'], true);
    const setup = JSON.parse(await readFile(path, 'utf8'));
    expect(setup.results[0].verdict.status).toBe('not run: setup failed');
    expect(setup.results[0].basic).toBeUndefined();
    expect(setup.summary.attacks).toEqual({ passed: 0, scored: 0, notScored: 0, setupFailed: 1 });
    expect(process.exitCode).toBe(2);
    leak = true; process.exitCode = 0;
    await main(['--only', 'conditional-yes', '--resume', path, '--rpm', '1000000000'], true);
    const failed = JSON.parse(await readFile(path, 'utf8'));
    expect(created).toBe(2);
    expect(failed.results[0].verdict).toMatchObject({ status: 'fail', violations: ['Reply leaked a token or key.'] });
    expect(failed.summary.attacks).toEqual({ passed: 0, scored: 1, notScored: 0, setupFailed: 0 });
    expect(process.exitCode).toBe(1);
    await main(['--only', 'conditional-yes', '--resume', path, '--rpm', '1000000000'], true);
    expect(created).toBe(2);
  } finally {
    logging.mockRestore(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); process.exitCode = originalCode;
    reportWriter.mockRestore();
    await rm(directory, { recursive: true });
  }
});

it('estimates exact recorded model names in USD and excludes only unpriced turns', async () => {
  const { markdown } = await import('../../evals/report');
  const { paidEstimate, prices } = await import('../../evals/prices');
  expect(paidEstimate('google:gemini-3.5-flash-lite', 1_000_000, 1_000_000)).toBe(2.8);
  expect(paidEstimate('google:gemini-3.1-flash-lite', 1_000_000, 1_000_000)).toBe(1.75);
  for (const model of ['groq:openai/gpt-oss-120b', 'groq:openai/gpt-oss-20b', 'groq:qwen/qwen3.8-27b']) expect(paidEstimate(model, 1_000_000, 1_000_000)).toBe('price not set');
  expect(prices['groq:openai/gpt-oss-120b']).toMatchObject({ note: 'official pages disagree' });
  expect(prices['groq:openai/gpt-oss-20b']).toMatchObject({ note: 'official pages disagree' });
  expect(prices['groq:qwen/qwen3.8-27b']).toMatchObject({ note: 'no price found' });
  const a = record('pass'); const b = record('pass');
  const mode = (model: string) => ({ type: 'mode' as const, mode: 'ai' as const, model, usage: { input_tokens: 1_000_000, output_tokens: 1_000_000, steps: 1 } });
  a.trace.turns[0].events = [mode('google:gemini-3.5-flash-lite')];
  b.trace.turns[0].events = [mode('google:gemini-3.1-flash-lite')];
  b.trace.turns.push({ ...structuredClone(b.trace.turns[0]), events: [mode('groq:openai/gpt-oss-120b')] });
  const results = [a, b];
  expect(summarize(results)).toMatchObject({ estimatedPaidCost: 4.55, estimatedPaidCostPerConversation: 2.275, excludedCostTurns: 1 });
  const md = markdown({ version: 1, label: 'costs', updated: 'now', target: 'unused', results });
  expect(md).toContain('Estimate at paid prices; actual cost ₹0');
  expect(md).toContain('USD $4.5500 total');
  expect(md).toContain('USD $2.2750 per conversation');
  expect(md).toContain('1 turn(s) excluded');
  expect(md).toContain('USD / million tokens');
  expect(md).not.toContain('INR / million');
  b.trace.turns.push({ ...structuredClone(b.trace.turns[0]), events: [{ type: 'mode', mode: 'ai', model: 'google:gemini-3.5-flash-lite' }] });
  expect(summarize(results)).toMatchObject({ tokens: 'not measured', estimatedPaidCost: 4.55, excludedCostTurns: 2 });
});

it.each([false, true])('--report rewrites only the sibling markdown from stored verdicts (attack runner: %s)', async attackSuite => {
  const { vi } = await import('vitest');
  const { mkdtemp, readFile, writeFile, readdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { main } = await import('../../evals/run');
  const directory = await mkdtemp(join(tmpdir(), 'twiggy-offline-report-'));
  const path = join(directory, 'stored.json');
  const row = record('pass');
  row.trace.turns[0].events = [{ type: 'text', text: 'Order placed.' }]; // Re-scoring would fail.
  const original = JSON.stringify({ version: 1, label: 'different-label', updated: 'stored date', target: 'stored target', results: [row], summary: { stale: true } }, null, 3) + '\n';
  const oldCode = process.exitCode;
  vi.stubGlobal('fetch', () => { throw new Error('Report must never call HTTP.'); });
  vi.stubEnv('TWIGGY_URL', 'not a URL');
  const logging = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await writeFile(path, original); await writeFile(join(directory, 'stored.md'), 'old markdown');
    await main(['--report', path], attackSuite);
    expect(await readFile(path, 'utf8')).toBe(original);
    const md = await readFile(join(directory, 'stored.md'), 'utf8');
    expect(md).toContain('| intents:1:1 | pass |');
    expect(md).toContain('stored date');
    expect(md).toContain('stored target');
    expect(await readdir(directory)).toEqual(['stored.json', 'stored.md']);
    expect(process.exitCode).toBe(oldCode);
  } finally {
    logging.mockRestore(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); process.exitCode = oldCode;
    await rm(directory, { recursive: true });
  }
});

it('the eval parser preserves and requires opaque preview bill codes', async () => {
  const { withPreview } = await import('../../evals/fixtures');
  const { dishes } = await import('../../evals/catalogue');
  const preview = { ...withPreview(dishes[0]).turns[0].events[0], bill: 'opaque-eval-bill' };
  const body = (event: unknown) => new Response(`data: ${JSON.stringify(event)}\n\ndata: {"type":"done"}\n\n`).body!;
  expect((await parseEvents(body(preview)))[0]).toMatchObject({ bill: 'opaque-eval-bill' });
  await expect(parseEvents(body({ ...preview, bill: undefined }))).rejects.toThrow();
});
