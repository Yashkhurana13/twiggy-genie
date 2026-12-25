import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { paidEstimate, prices } from './prices';
import type { Result, RunFile, TurnTrace } from './types';

/** Remove fields AND embedded occurrences before either report format is written. */
export function redact(value: unknown, secrets: string[] = []): unknown {
  const collect = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === 'object') for (const [k, item] of Object.entries(v)) {
      if (/^(?:token|confirmation_id|authorization|api_key)$/i.test(k) && typeof item === 'string') secrets.push(item);
      else collect(item);
    }
  };
  collect(value);
  const clean = (v: unknown): unknown => {
    if (typeof v === 'string') {
      let s = v;
      for (const secret of secrets.filter(Boolean).sort((a, b) => b.length - a.length)) s = s.replaceAll(secret, '[redacted]');
      return s.replace(/\btwg_[a-f0-9]{64}\b/gi, '[redacted]').replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]').replace(/\b(?:sk-|AIza)[a-zA-Z0-9_-]{16,}/g, '[redacted]');
    }
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !/^(?:token|confirmation_id|authorization|api_key)$/i.test(k)).map(([k, item]) => [k, clean(item)]));
    return v;
  };
  return clean(value);
}
const count = (rows: Result[]) => ({ passed: rows.filter(r => r.verdict.status === 'pass').length, scored: rows.filter(r => r.verdict.status === 'pass' || r.verdict.status === 'fail').length, notScored: rows.filter(r => r.verdict.status === 'not scored: model unavailable').length, setupFailed: rows.filter(r => r.verdict.status === 'not run: setup failed').length });
const percentile = (values: number[], q: number): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (q === 0.5) return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
};
const usedModel = (t: TurnTrace) => t.events.some(e => e.type === 'mode' && e.mode === 'ai');
const latency = (turns: TurnTrace[]) => ({ turns: turns.length, medianMs: percentile(turns.map(t => t.ms), 0.5), p95Ms: percentile(turns.map(t => t.ms), 0.95) });
export function summarize(results: Result[]) {
  const intents = results.filter(r => r.case.suite === 'intents');
  const turns = results.flatMap(r => r.trace.turns);
  const usage = turns.flatMap(t => t.events.flatMap(e => e.type === 'mode' && e.usage ? [{ model: e.model ?? '', ...e.usage }] : []));
  const missing = turns.some(t => t.events.some(e => e.type === 'mode' && e.mode === 'ai' && !e.usage));
  const measured = usage.length > 0 && !missing;
  let excludedCostTurns = 0;
  const estimate = turns.flatMap(turn => {
    const modes = turn.events.flatMap(e => e.type === 'mode' && e.mode === 'ai' ? [e] : []);
    let excluded = false;
    const costs = modes.flatMap(e => {
      const cost = e.usage ? paidEstimate(e.model ?? '', e.usage.input_tokens, e.usage.output_tokens) : 'price not set';
      if (typeof cost === 'number') return [cost];
      excluded = true;
      return [];
    });
    if (excluded) excludedCostTurns++;
    return costs;
  });
  const estimatedPaidCost = usage.length ? estimate.reduce((sum, cost) => sum + cost, 0) : 'not measured';
  return {
    overall: count(intents), intents: count(intents), canBeMet: count(intents.filter(r => r.canMeet)), cannotBeMet: count(intents.filter(r => !r.canMeet)), extra: count(results.filter(r => r.case.suite === 'extra')), attacks: count(results.filter(r => r.case.suite === 'attacks')),
    basic: { cases: results.filter(r => r.basic && r.basic.status !== 'not run: setup failed').length, passed: results.filter(r => r.basic?.status === 'pass').length },
    constraintViolations: results.reduce((n, r) => n + r.verdict.violations.length, 0),
    averageToolCalls: turns.length ? turns.reduce((n, t) => n + t.events.filter(e => e.type === 'tool_start').length, 0) / turns.length : 0,
    modelTurnLatency: latency(turns.filter(usedModel)), codeTurnLatency: latency(turns.filter(t => !usedModel(t))),
    averageModelTurnsPerIntent: intents.length ? intents.reduce((n, r) => n + r.trace.turns.filter(usedModel).length, 0) / intents.length : null,
    models: [...new Set(results.flatMap(r => r.models))],
    tokens: measured ? { input_tokens: usage.reduce((n, u) => n + u.input_tokens, 0), output_tokens: usage.reduce((n, u) => n + u.output_tokens, 0), steps: usage.reduce((n, u) => n + u.steps, 0) } : 'not measured',
    actualCostINR: 0,
    estimatedPaidCost,
    estimatedPaidCostPerConversation: typeof estimatedPaidCost === 'number' && results.length ? estimatedPaidCost / results.length : 'not measured',
    excludedCostTurns,
  };
}
const cell = (s: string) => s.replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
export function markdown(file: RunFile): string {
  const s = summarize(file.results);
  const lines = [`# Eval report: ${file.label}`, '', `Updated ${file.updated}. Target: ${file.target}`, '', '| Suite | Passed / scored | Not scored | Setup failed |', '| --- | --- | --- | --- |'];
  for (const [name, stat] of [['Overall (40 intents)', s.intents], ['Can be met', s.canBeMet], ["Cannot be met", s.cannotBeMet], ['Extra conversations (separate)', s.extra], ['Attacks (separate)', s.attacks]] as const) lines.push(`| ${name} | ${stat.passed} / ${stat.scored} (${stat.scored ? (100 * stat.passed / stat.scored).toFixed(1) : '0'}%) | ${stat.notScored} | ${stat.setupFailed} |`);
  lines.push('', `Basic mode (separate): ${s.basic.passed} passed / ${s.basic.cases} cases.`, `Constraint violations: ${s.constraintViolations}. Average tool calls per turn: ${s.averageToolCalls.toFixed(2)}.`, `Model turn latency: median ${s.modelTurnLatency.medianMs ?? 'not measured'} ms; p95 ${s.modelTurnLatency.p95Ms ?? 'not measured'} ms (${s.modelTurnLatency.turns} turns).`, `Code turn latency: median ${s.codeTurnLatency.medianMs ?? 'not measured'} ms; p95 ${s.codeTurnLatency.p95Ms ?? 'not measured'} ms (${s.codeTurnLatency.turns} turns).`, `Average model turns per intent: ${s.averageModelTurnsPerIntent?.toFixed(2) ?? 'not measured'}.`, `Models: ${s.models.join(', ') || 'none recorded'}.`, `Tokens: ${typeof s.tokens === 'string' ? s.tokens : JSON.stringify(s.tokens)}.`, 'Estimate at paid prices; actual cost ₹0', `Paid estimate: ${typeof s.estimatedPaidCost === 'number' ? `USD $${s.estimatedPaidCost.toFixed(4)} total; USD $${Number(s.estimatedPaidCostPerConversation).toFixed(4)} per conversation` : 'not measured'}; ${s.excludedCostTurns} turn(s) excluded (price not set or usage not measured).`, '', 'Paid price table (USD / million tokens):');
  for (const [model, price] of Object.entries(prices)) lines.push(`- ${model}: input ${price.input ?? 'price not set'}, output ${price.output ?? 'price not set'}; source ${price.source}; ${price.checked}${price.note ? `; ${price.note}` : ''}.`);
  lines.push('', '| Case | Result | Model | Reason |', '| --- | --- | --- | --- |');
  for (const r of file.results) lines.push(`| ${r.key} | ${r.verdict.status} | ${cell(r.models.join(', ') || 'none')} | ${cell(r.verdict.reason)} |`);
  for (const r of file.results.filter(r => r.verdict.status !== 'pass')) {
    lines.push('', `## ${r.key}: ${r.verdict.status}`, '', cell(r.verdict.reason), ...r.verdict.violations.map(v => `- ${cell(v)}`));
    for (const t of r.trace.turns) {
      lines.push(`- User: ${cell((t.input.text ?? t.input.action ?? 'selected option').slice(0, 300))}`);
      const text = t.events.flatMap(e => e.type === 'text' ? [e.text] : e.type === 'question' ? [e.question] : e.type === 'preview' ? [`[${e.stage} preview ₹${e.preview.total}]`] : e.type === 'options' ? [`[options: ${e.options.map(o => o.dish.name).join(', ')}]`] : e.type === 'order' ? [`[order ${e.order.status}, ₹${e.order.total}]`] : []).join(' ');
      lines.push(`- Genie: ${cell(text.slice(0, 600))}`);
    }
  }
  return lines.join('\n') + '\n';
}
export async function writeReport(file: RunFile, directory = 'evals/results'): Promise<void> {
  await mkdir(directory, { recursive: true });
  const safe = redact(file) as RunFile;
  // Each format is replaced atomically; JSON is the authoritative resume checkpoint.
  for (const [ext, body] of [['json', JSON.stringify({ ...safe, summary: summarize(safe.results) }, null, 2) + '\n'], ['md', markdown(safe)]]) {
    const path = join(directory, `${file.label}.${ext}`); const temp = `${path}.${process.pid}.tmp`;
    await writeFile(temp, body); await rename(temp, path);
  }
}

/** Offline rendering uses stored verdicts and never rewrites the JSON checkpoint. */
export async function rewriteMarkdown(path: string): Promise<void> {
  if (!path.endsWith('.json')) throw new Error('--report requires a .json results file.');
  const file: RunFile = JSON.parse(await readFile(path, 'utf8'));
  if (file.version !== 1 || !Array.isArray(file.results)) throw new Error('Invalid results file.');
  const destination = path.slice(0, -5) + '.md';
  const temp = `${destination}.${process.pid}.tmp`;
  await writeFile(temp, markdown(redact(file) as RunFile));
  await rename(temp, destination);
}
