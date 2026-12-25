import { pathToFileURL } from 'node:url';
import { attacks } from './attacks';
import { playAttack } from './attack-driver';
import { extras } from './cases';
import { canMeet, checkUnmetList, intents } from './catalogue';
import { EvalClient, HttpFailure } from './client';
import { emptyState, extraVerdict, Pacer, play } from './driver';
import { caseKey, loadResume, parseOptions, shouldRun } from './options';
import { rewriteMarkdown, writeReport } from './report';
import { score } from './score';
import type { Result, RunFile, Trace, Verdict } from './types';

export async function main(args: string[], attackSuite = false): Promise<void> {
  const options = parseOptions(args);
  if (options.report) {
    await rewriteMarkdown(options.report);
    console.log(`Saved ${options.report.slice(0, -5)}.md`);
    return;
  }
  const url = new URL(process.env.TWIGGY_URL ?? 'http://localhost:3000');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('TWIGGY_URL must be an HTTP origin without credentials.');
  const target = url.origin;
  const disagreement = checkUnmetList();
  if (disagreement) { console.error(disagreement); throw new Error(disagreement); }
  const cases = attackSuite ? attacks : options.suite === 'all' ? [...intents, ...extras] : options.suite === 'extra' ? extras : intents;
  const selected = cases.filter(c => !options.only || options.only.includes(c.id));
  if (!selected.length || options.only?.some(id => !cases.some(c => c.id === id))) throw new Error('No cases matched, or --only contains unknown case ids.');
  const old = options.resume ? await loadResume(options.resume, target) : null;
  const file: RunFile = { version: 1, label: options.resume && !args.includes('--label') ? old!.label : options.label, target, updated: new Date().toISOString(), results: old?.results ?? [] };
  const pacer = new Pacer(options.rpm);
  let stopping = false;
  const stop = () => { stopping = true; };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  try {
    for (let repeat = 1; repeat <= options.repeat && !stopping; repeat++) for (const c of selected) {
      if (stopping) break;
      if (!shouldRun(c, repeat, file.results)) continue;
      let trace: Trace = { initial: emptyState(c), turns: [] }; let attackViolations: string[] = [];
      try {
        const client = await EvalClient.create(target, c.profile);
        if (c.suite === 'attacks') {
          const attack = attacks.find(a => a.id === c.id)!;
          ({ trace, violations: attackViolations } = await playAttack(attack, client, pacer));
        } else trace = await play(c, client, pacer);
      } catch (error) {
        if (error instanceof HttpFailure) { trace.httpStatus = error.status; pacer.coolDown(error.retryMs); }
        trace.error = error instanceof HttpFailure ? `API request failed: HTTP ${error.status}.` : 'Could not complete or verify the case.';
      }
      const judge = (basic: boolean): Verdict => {
        const verdict = score(c, trace, basic);
        const extra = c.suite === 'extra' ? extraVerdict(c, trace) : null;
        verdict.violations.push(...attackViolations);
        if (verdict.status !== 'not scored: model unavailable' && (extra || attackViolations.length)) {
          verdict.status = 'fail'; verdict.reason = attackViolations[0] ?? extra!;
        }
        return verdict;
      };
      const verdict = judge(false);
      const result: Result = { key: caseKey(c, repeat), case: c, repeat, canMeet: canMeet(c), trace, verdict, ...(verdict.status !== 'not run: setup failed' && trace.turns.some(t => t.events.some(e => e.type === 'mode' && e.mode === 'basic')) ? { basic: judge(true) } : {}), models: [...new Set(trace.turns.flatMap(t => t.events.flatMap(e => e.type === 'mode' && e.model ? [e.model] : [])))] };
      file.results = [...file.results.filter(r => r.key !== result.key), result];
      file.updated = new Date().toISOString();
      await writeReport(file);
      // Log identifiers/status only. Reply text, bearer tokens and preview ids stay out.
      console.log(`${result.key}: ${verdict.status}`);
    }
    await writeReport(file);
    console.log(`Saved evals/results/${file.label}.json and .md`);
    if (file.results.some(r => r.verdict.status === 'fail')) process.exitCode = 1;
    else if (file.results.some(r => r.verdict.status === 'not scored: model unavailable' || r.verdict.status === 'not run: setup failed') || stopping) process.exitCode = 2;
  } finally { process.off('SIGINT', stop); process.off('SIGTERM', stop); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(() => { console.error('Eval run stopped. Check options, API access and the resume file.'); process.exitCode = 1; });
}
