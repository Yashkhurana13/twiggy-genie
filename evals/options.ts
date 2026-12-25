import { readFile } from 'node:fs/promises';
import type { EvalCase, Result, RunFile } from './types';
export type Options = { report?: string; only?: string[]; suite: 'intents' | 'extra' | 'all'; resume?: string; label: string; rpm: number; repeat: number };
export const caseKey = (c: EvalCase, repeat: number) => `${c.suite}:${c.id}:${repeat}`;
export function parseOptions(args: string[]): Options {
  const o: Options = { suite: 'intents', label: `run-${new Date().toISOString().replace(/[:.]/g, '-')}`, rpm: 5, repeat: 1 };
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === '--') { i--; continue; }
    const value = args[i + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${args[i]}.`);
    switch (args[i]) {
      case '--only': o.only = value.split(',').map(s => s.trim()); break;
      case '--suite': if (!['intents', 'extra', 'all'].includes(value)) throw new Error('suite must be intents, extra or all.'); o.suite = value as Options['suite']; break;
      case '--report': o.report = value; break;
      case '--resume': o.resume = value; break;
      case '--label': o.label = value; break;
      case '--rpm': o.rpm = Number(value); break;
      case '--repeat': o.repeat = Number(value); break;
      default: throw new Error(`Unknown option ${args[i]}.`);
    }
  }
  if (o.report && args.filter(a => a !== '--').length !== 2) throw new Error('--report must be used alone.');
  if (!Number.isFinite(o.rpm) || o.rpm <= 0) throw new Error('rpm must be positive.');
  if (!Number.isSafeInteger(o.repeat) || o.repeat < 1) throw new Error('repeat must be a positive integer.');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(o.label)) throw new Error('label must be a simple file name.');
  return o;
}
export function shouldRun(c: EvalCase, repeat: number, results: Result[]): boolean {
  const old = results.find(r => r.key === caseKey(c, repeat));
  return !old || old.verdict.status === 'not scored: model unavailable' || old.verdict.status === 'not run: setup failed' || JSON.stringify(old.case) !== JSON.stringify(c);
}
export async function loadResume(path: string, target: string): Promise<RunFile> {
  const data: RunFile = JSON.parse(await readFile(path, 'utf8'));
  if (data.version !== 1 || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(data.label) || data.target !== target || !Array.isArray(data.results) || data.results.some(r => typeof r.key !== 'string' || !r.case || !r.trace || !['pass', 'fail', 'not scored: model unavailable', 'not run: setup failed'].includes(r.verdict?.status))) throw new Error('Invalid resume file or target differs.');
  return data;
}
