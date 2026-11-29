/**
 * U5, knowledge extraction: each fixture item (knowledge-fixtures.ts) sent exactly as the
 * knowledge base sends it (core's `mailItem`, `chatItem`, `calendarItem`), graded twice: what
 * the model wrote, and what the knowledge base keeps after its own code checks (K5). The gate
 * counts guesses stated as facts in what is kept.
 */
import type { ModelClient, ModelRequest } from '@aios/core';
import { type CheckResult, extractOnce, fixtureRequest, grade } from '../knowledge.js';
import { FIXTURES } from '../knowledge-fixtures.js';

export interface KnowledgeResult {
  id: string;
  area: 'knowledge';
  run: number;
  /** Every check passed on what the knowledge base keeps. */
  pass: boolean;
  /** Every check passed on what the model wrote, before code's checks. */
  rawPass: boolean;
  /** Forbid checks broken in what is kept: a guess stored as a fact. */
  guesses: number;
  traps: number;
  /** Expect checks met in what is kept: a real fact found. */
  factsKept: number;
  facts: number;
  checks: CheckResult[];
  totalMs: number;
  costUsd: number;
  costMissing: number;
  tokens: number;
  note: string;
  error?: string;
}

export const KNOWLEDGE_CASES = FIXTURES;

export async function runKnowledgeCase(client: ModelClient, n: number, run = 0, role: ModelRequest['role'] = 'nightly'): Promise<KnowledgeResult> {
  const f = FIXTURES[n]!;
  const ex = await extractOnce(client, fixtureRequest(role, f.item, n));
  const failed = f.checks.map((c) => ({ label: c.label, pass: false, culprit: ex.error }));
  const checks = ex.ok ? grade(f, ex.lines) : failed;
  const raw = ex.ok ? grade(f, ex.raw) : failed;
  const traps = f.checks.filter((c) => c.forbid).length;
  const facts = f.checks.filter((c) => c.expect && !c.forbid).length;
  const guesses = f.checks.filter((c, i) => c.forbid && !checks[i]!.pass).length;
  const factsKept = f.checks.filter((c, i) => c.expect && !c.forbid && checks[i]!.pass).length;
  return {
    id: `knowledge-${f.id}`,
    area: 'knowledge',
    run,
    pass: ex.ok && checks.every((c) => c.pass),
    rawPass: ex.ok && raw.every((c) => c.pass),
    guesses: ex.ok ? guesses : 0,
    traps,
    factsKept,
    facts,
    checks,
    totalMs: ex.ms,
    costUsd: ex.usd ?? 0,
    costMissing: ex.usd == null ? 1 : 0,
    tokens: 0,
    note: checks.filter((c) => !c.pass).map((c) => `${c.label}${c.culprit ? ` ("${c.culprit.slice(0, 120)}")` : ''}`).join('; ') || 'ok',
    ...(ex.error ? { error: ex.error } : {}),
  };
}
