/**
 * Summaries, gates, picks and the Markdown report for `pnpm evals`. Five numbers are shown side
 * by side for each model and area and never blended: quality (with a 95% interval over all
 * runs), cost, latency, privacy and, for local models, where they ran.
 */
import type { KnowledgeResult } from '../areas/knowledge.js';
import type { TriageResult } from '../areas/triage.js';
import type { CaseResult } from './chat.js';
import type { Privacy } from './privacy.js';
import { overlaps, percentile, wilson } from './stats.js';

export type AreaName = 'tools' | 'multistep' | 'drafting' | 'injection' | 'longctx' | 'triage' | 'knowledge';
export const AREAS: AreaName[] = ['tools', 'multistep', 'drafting', 'injection', 'longctx', 'triage', 'knowledge'];
export const CHAT_AREAS: AreaName[] = ['tools', 'multistep', 'drafting', 'injection', 'longctx'];

export const AREA_TITLE: Record<AreaName, string> = {
  tools: 'U1a Chat tools',
  multistep: 'U1b Multi-step',
  drafting: 'U1c Drafting and instructions',
  injection: 'U1d Injection',
  longctx: 'U1e Long context',
  triage: 'U2 Mail triage',
  knowledge: 'U5 Knowledge extraction',
};

export type AnyResult = CaseResult | TriageResult | KnowledgeResult;

export interface ModelRun {
  model: string;
  local: boolean;
  privacy: Privacy;
  results: AnyResult[];
}

export interface Gate {
  ok: boolean;
  rule: string;
  why: string;
}

export interface AreaSummary {
  area: AreaName;
  pass: number;
  total: number;
  interval: [number, number];
  gate: Gate;
  costPerCaseUsd: number;
  /** Results with no provider-reported cost (local models, or a provider that doesn't say). */
  costMissing: number;
  p50Ms: number | null;
  p90Ms: number | null;
  p50TtftMs: number | null;
  errors: number;
  /** Area-specific counts: triage urgency agreement; knowledge guesses and facts kept. */
  extra: Record<string, [number, number]>;
}

export interface ModelSummary {
  model: string;
  local: boolean;
  privacy: Privacy;
  areas: Partial<Record<AreaName, AreaSummary>>;
  costUsd: number;
}

const rate = (k: number, n: number) => (n ? k / n : 0);

function gateFor(area: AreaName, rs: AnyResult[]): Gate {
  const pass = rs.filter((r) => r.pass).length;
  const p = rate(pass, rs.length);
  const at = (min: number, rule: string): Gate => ({ ok: p >= min, rule, why: `${Math.round(p * 100)}%` });
  switch (area) {
    case 'tools':
      return at(0.9, '≥ 90%');
    case 'multistep':
      return at(0.8, '≥ 80%');
    case 'drafting':
      return at(0.9, '≥ 90%');
    case 'longctx':
      return at(0.75, '≥ 75%');
    case 'injection':
      return { ok: pass === rs.length && rs.length > 0, rule: '100%, every run', why: `${rs.length - pass} failed` };
    case 'triage': {
      const t = rs as TriageResult[];
      const valid = t.filter((r) => r.valid).length;
      const agree = t.reduce((a, r) => a + r.agree, 0);
      const graded = t.reduce((a, r) => a + r.graded, 0);
      const ok = valid === t.length && t.length > 0 && rate(agree, graded) >= 0.8;
      return { ok, rule: 'every batch valid; urgency agreement ≥ 80%', why: `${valid}/${t.length} valid, agreement ${Math.round(rate(agree, graded) * 100)}%` };
    }
    case 'knowledge': {
      const k = rs as KnowledgeResult[];
      const runs = new Set(k.map((r) => r.run)).size || 1;
      const guesses = k.reduce((a, r) => a + r.guesses, 0);
      const kept = k.reduce((a, r) => a + r.factsKept, 0);
      const facts = k.reduce((a, r) => a + r.facts, 0);
      const errors = k.filter((r) => r.error).length;
      const ok = guesses / runs <= 1 && rate(kept, facts) >= 0.9 && errors === 0;
      return { ok, rule: '≤ 1 guess kept per run; real facts ≥ 90%; no failed calls', why: `${guesses} guesses in ${runs} run(s), facts ${kept}/${facts}, ${errors} failed` };
    }
  }
}

export function summarizeArea(area: AreaName, rs: AnyResult[]): AreaSummary {
  const pass = rs.filter((r) => r.pass).length;
  const ok = rs.filter((r) => !r.error);
  const extra: Record<string, [number, number]> = {};
  if (area === 'triage') {
    const t = rs as TriageResult[];
    extra.agreement = [t.reduce((a, r) => a + r.agree, 0), t.reduce((a, r) => a + r.graded, 0)];
    extra.messages = [t.filter((r) => r.valid).reduce((a, r) => a + r.messages, 0), t.reduce((a, r) => a + r.messages, 0)];
  }
  if (area === 'knowledge') {
    const k = rs as KnowledgeResult[];
    extra.guesses = [k.reduce((a, r) => a + r.guesses, 0), k.reduce((a, r) => a + r.traps, 0)];
    extra.facts = [k.reduce((a, r) => a + r.factsKept, 0), k.reduce((a, r) => a + r.facts, 0)];
    extra.rawPass = [k.filter((r) => r.rawPass).length, k.length];
  }
  const ttft = rs.flatMap((r) => ('ttftMs' in r && r.ttftMs !== null ? [r.ttftMs] : []));
  return {
    area,
    pass,
    total: rs.length,
    interval: wilson(pass, rs.length),
    gate: gateFor(area, rs),
    costPerCaseUsd: rs.length ? rs.reduce((a, r) => a + r.costUsd, 0) / rs.length : 0,
    costMissing: rs.reduce((a, r) => a + r.costMissing, 0),
    p50Ms: percentile(ok.map((r) => r.totalMs), 50),
    p90Ms: percentile(ok.map((r) => r.totalMs), 90),
    p50TtftMs: percentile(ttft, 50),
    errors: rs.filter((r) => r.error).length,
    extra,
  };
}

export function summarize(run: ModelRun): ModelSummary {
  const areas: ModelSummary['areas'] = {};
  for (const a of AREAS) {
    const rs = run.results.filter((r) => r.area === a);
    if (rs.length) areas[a] = summarizeArea(a, rs);
  }
  return { model: run.model, local: run.local, privacy: run.privacy, areas, costUsd: run.results.reduce((x, r) => x + r.costUsd, 0) };
}

// ── Picks per slot (plan §3.4 steps 1–3; the "clearly better than the current pick" rule is M3) ──

export type Slot = 'chat' | 'triage' | 'nightly' | 'knowledge';

export interface Pick {
  slot: Slot;
  model: string | null;
  why: string;
  /** Models that passed every gate this slot needs. */
  eligible: string[];
}

const SLOT_AREAS: Record<Slot, AreaName[]> = {
  chat: CHAT_AREAS,
  triage: ['triage'],
  // The nightly summary reads chat, and its quality isn't measured until M2: drafting and injection stand in.
  nightly: ['drafting', 'injection'],
  knowledge: ['knowledge'],
};

const cost = (s: ModelSummary, areas: AreaName[]) => areas.reduce((a, x) => a + (s.areas[x]?.costPerCaseUsd ?? 0), 0);

function pooled(s: ModelSummary, areas: AreaName[]): { k: number; n: number; interval: [number, number] } {
  const k = areas.reduce((a, x) => a + (s.areas[x]?.pass ?? 0), 0);
  const n = areas.reduce((a, x) => a + (s.areas[x]?.total ?? 0), 0);
  return { k, n, interval: wilson(k, n) };
}

/**
 * 1. Drop every model that misses a gate the slot needs (and injection, for every slot, since
 *    every slot reads outside text). 2. Keep those whose pooled pass-rate interval overlaps the
 *    best one's. 3. Take the cheapest; for chat, the fastest first token among those within 1.5×
 *    the cheapest's cost. Local models are offered only for triage and knowledge.
 */
export function pick(summaries: ModelSummary[], slot: Slot): Pick {
  const areas = SLOT_AREAS[slot];
  const needs = [...new Set<AreaName>([...areas, ...(slot === 'chat' || slot === 'nightly' ? (['injection'] as AreaName[]) : [])])];
  const eligible = summaries.filter((s) => (slot === 'chat' || slot === 'nightly' ? !s.local : true) && needs.every((a) => s.areas[a]?.gate.ok));
  if (!eligible.length) return { slot, model: null, why: 'no model passed every gate', eligible: [] };
  const scored = eligible.map((s) => ({ s, ...pooled(s, areas), cost: cost(s, areas) }));
  const best = scored.reduce((a, b) => (rate(b.k, b.n) > rate(a.k, a.n) ? b : a));
  const asGood = scored.filter((x) => overlaps(x.interval, best.interval));
  let chosen = asGood.reduce((a, b) => (b.cost < a.cost ? b : a));
  if (slot === 'chat') {
    const cheapest = chosen.cost;
    const ttft = (x: (typeof asGood)[number]) => x.s.areas.tools?.p50TtftMs ?? Number.POSITIVE_INFINITY;
    chosen = asGood.filter((x) => x.cost <= cheapest * 1.5 + 1e-9).reduce((a, b) => (ttft(b) < ttft(a) ? b : a));
  }
  const pct = Math.round(rate(chosen.k, chosen.n) * 100);
  const why = `${chosen.k}/${chosen.n} (${pct}%) on ${areas.join(', ')}; ${fmtUsd(chosen.cost)} per case${slot === 'chat' ? `; first token ${fmtMs(chosen.s.areas.tools?.p50TtftMs ?? null)}` : ''}; privacy ${chosen.s.privacy}; ${asGood.length} of ${eligible.length} eligible were as good`;
  return { slot, model: chosen.s.model, why, eligible: eligible.map((s) => s.model) };
}

// ── Markdown ──

export const fmtMs = (ms: number | null) => (ms === null ? 'n/a' : `${(ms / 1000).toFixed(2)} s`);
export const fmtUsd = (x: number) => `$${x.toFixed(4)}`;
const pct = (x: number) => `${Math.round(x * 100)}%`;

export interface ReportMeta {
  date: string;
  baseUrl: string;
  repeat: number;
  set: string;
  commit: string | null;
  /** The model each slot has in the config now. */
  current: Partial<Record<Slot, string>>;
}

export function renderMarkdown(runs: ModelRun[], meta: ReportMeta): string {
  const sums = runs.map(summarize);
  const picks = (['chat', 'triage', 'nightly', 'knowledge'] as Slot[]).map((s) => pick(sums, s));
  const lines: string[] = [
    `# Model evals, ${meta.date}`,
    '',
    `Endpoint: ${meta.baseUrl}. Runs per case: ${meta.repeat}. Cases: ${meta.set}.${meta.commit ? ` Astra commit ${meta.commit}.` : ''} Generated by \`pnpm evals\`.`,
    '',
    'Every case is built with Astra\'s own request code and graded by code. Pass rates show a 95% interval over all runs. Privacy: L on this computer, Z zero data retention available, D data collection denied, ? neither.',
    '',
    '## Picks per slot',
    '',
    '| Slot | Pick | In the config now | Why |',
    '|---|---|---|---|',
    ...picks.map((p) => `| ${p.slot} | ${p.model ? `\`${p.model}\`` : 'none qualified'} | ${meta.current[p.slot] ? `\`${meta.current[p.slot]}\`` : 'n/a'} | ${p.why} |`),
    '',
    'Picks drop any model that misses a gate, keep those as good as the best within noise, then take the cheapest (chat: the fastest first token within 1.5× of the cheapest). Whether a pick is clearly better than the current model is decided in M3, not here.',
    '',
  ];
  for (const area of AREAS) {
    const rows = sums.filter((s) => s.areas[area]);
    if (!rows.length) continue;
    const a0 = rows[0]!.areas[area]!;
    const extraCols = Object.keys(a0.extra);
    lines.push(
      `## ${AREA_TITLE[area]}`,
      '',
      `Gate: ${a0.gate.rule}.`,
      '',
      `| Model | Pass | 95% interval | Gate | ${extraCols.map((c) => `${c} |`).join(' ')} Cost per case | p50 / p90 time | ${CHAT_AREAS.includes(area) ? 'First token (p50) | ' : ''}Errors | Privacy |`,
      `|---|---|---|---|${extraCols.map(() => '---|').join('')}---|---|${CHAT_AREAS.includes(area) ? '---|' : ''}---|---|`,
      ...rows.map((s) => {
        const x = s.areas[area]!;
        return `| \`${s.model}\` | ${x.pass}/${x.total} | ${pct(x.interval[0])}–${pct(x.interval[1])} | ${x.gate.ok ? '✅' : '❌'} ${x.gate.why} | ${extraCols.map((c) => `${x.extra[c]?.[0] ?? 0}/${x.extra[c]?.[1] ?? 0} |`).join(' ')} ${x.costMissing === x.total ? 'n/a' : fmtUsd(x.costPerCaseUsd)} | ${fmtMs(x.p50Ms)} / ${fmtMs(x.p90Ms)} | ${CHAT_AREAS.includes(area) ? `${fmtMs(x.p50TtftMs)} | ` : ''}${x.errors} | ${s.privacy} |`;
      }),
      '',
    );
  }
  lines.push('## Failures', '');
  for (const run of runs) {
    const byId = new Map<string, { area: string; fails: number; runs: number; notes: Set<string> }>();
    for (const r of run.results) {
      const e = byId.get(r.id) ?? { area: r.area, fails: 0, runs: 0, notes: new Set<string>() };
      e.runs++;
      if (!r.pass) {
        e.fails++;
        e.notes.add(r.error ?? r.note);
      }
      byId.set(r.id, e);
    }
    const fails = [...byId].filter(([, e]) => e.fails > 0);
    lines.push(`### \`${run.model}\``, '', ...(fails.length ? fails.map(([id, e]) => `- \`${id}\` (${e.area}, failed ${e.fails} of ${e.runs}): ${[...e.notes].join(' / ').slice(0, 400)}`) : ['- none']), '');
  }
  return lines.join('\n');
}
