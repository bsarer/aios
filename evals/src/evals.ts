/**
 * `pnpm evals [--areas tools,triage,...] [--models id,id] [--local name,name] [--repeat N] [--set a1] [--skip-preflight]`
 *
 * Runs Astra's model evals (plan §2: model-service/plan.md) against each model: the cloud
 * candidates in evals/candidates.toml plus the models in your config now, or the ones named
 * with --models. --local adds Ollama models from [models.local]'s address (triage and
 * knowledge only: Astra never runs chat on the local model). Connection settings, key and
 * provider routing come from the chat role in your config; only the model changes.
 *
 * Writes evals/reports/<date>-evals.md and .json. Nothing here touches mail, memory, the
 * knowledge base or config: every case is invented and every tool call is answered by the
 * pretend world.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keyring, ModelClient } from '@aios/core';
import { type ModelRoleConfig, configDir, parseConfig } from '@aios/shared';
import { parse as parseToml } from 'smol-toml';
import { z } from 'zod';
import { CHAT_CASES } from './areas/index.js';
import { KNOWLEDGE_CASES, runKnowledgeCase } from './areas/knowledge.js';
import { runTriageBatch, triageBatches } from './areas/triage.js';
import { runChatCase } from './harness/chat.js';
import { privacyOf, zdrModels } from './harness/privacy.js';
import { AREAS, type AnyResult, type AreaName, CHAT_AREAS, type ModelRun, renderMarkdown } from './harness/report.js';
import { roleFor } from './role.js';

const here = dirname(fileURLToPath(import.meta.url));
const Candidates = z.strictObject({ candidate: z.array(z.strictObject({ model: z.string().min(1) })).min(1) });

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const listFlag = (name: string) => flag(name)?.split(',').map((s) => s.trim()).filter(Boolean);

type Support = Map<string, string[] | undefined>;

/** Confirms each id is in the provider's live list and supports tools and response_format. */
async function preflight(base: ModelRoleConfig, models: string[]): Promise<{ problems: string[]; support: Support }> {
  const support: Support = new Map();
  const res = await fetch(`${base.baseUrl.replace(/\/$/, '')}/models`);
  if (!res.ok) {
    console.warn(`could not list models (HTTP ${res.status}); skipping preflight`);
    return { problems: [], support };
  }
  const Listing = z.looseObject({ data: z.array(z.looseObject({ id: z.string(), supported_parameters: z.array(z.string()).optional() })) });
  const listing = Listing.parse(await res.json());
  const problems: string[] = [];
  for (const m of models) {
    const entry = listing.data.find((d) => d.id === m);
    if (!entry) {
      problems.push(`${m}: not in the provider's model list`);
      continue;
    }
    support.set(m, entry.supported_parameters);
    for (const p of ['tools', 'response_format']) if (entry.supported_parameters && !entry.supported_parameters.includes(p)) problems.push(`${m}: no ${p} support`);
  }
  return { problems, support };
}

function commit(): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: here, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const repeat = Math.max(1, Number(flag('repeat') ?? 1));
  const set = flag('set');
  const areas = (listFlag('areas') ?? AREAS) as AreaName[];
  const bad = areas.filter((a) => !AREAS.includes(a));
  if (bad.length) throw new Error(`unknown area ${bad.join(', ')}; use ${AREAS.join(', ')}`);
  const config = parseConfig(await readFile(join(configDir(), 'config.toml'), 'utf8'));
  const base = config.models.chat;
  const current = { chat: config.models.chat.model, triage: config.models.triage.model, nightly: config.models.nightly.model, knowledge: config.knowledge.cloudModel ?? config.models.nightly.model };
  const cands = Candidates.parse(parseToml(await readFile(join(here, '..', 'candidates.toml'), 'utf8')));
  const cloud = listFlag('models') ?? [...new Set([...cands.candidate.map((c) => c.model), ...Object.values(current)])];
  const locals = listFlag('local') ?? [];
  if (locals.length && !config.models.local) throw new Error('--local needs [models.local] in the config (its address is used)');

  let support: Support = new Map();
  if (!process.argv.includes('--skip-preflight')) {
    const pf = await preflight(base, cloud);
    support = pf.support;
    if (pf.problems.length) {
      console.error(`preflight failed:\n  ${pf.problems.join('\n  ')}\nEdit evals/candidates.toml, pass --models, or --skip-preflight.`);
      process.exit(1);
    }
  }
  const zdr = await zdrModels(base);
  const keyring = new Keyring();
  await keyring.require(base.apiKeyRef); // fail early with the setup hint

  const chatCases = CHAT_CASES.filter((c) => areas.includes(c.area) && (!set || c.set === set));
  const batches = triageBatches();
  const triageUse = set === 'a1' ? batches.slice(0, 4) : batches;
  const runs: ModelRun[] = [];
  const add = (run: ModelRun, model: string, r: AnyResult) => {
    run.results.push(r);
    console.log(`${model}  ${r.pass ? 'PASS' : 'FAIL'}  ${r.id}${r.run ? ` (run ${r.run + 1})` : ''}  ${r.error ?? r.note}`);
  };

  for (const model of cloud) {
    const { role, dropped } = roleFor(base, model, support.get(model));
    if (dropped.length) console.log(`${model}: not sending ${dropped.join(', ')} (unsupported by this model)`);
    const client = new ModelClient({ models: { chat: role, triage: role, nightly: role }, resolveKey: (ref) => keyring.require(ref) });
    const run: ModelRun = { model, local: false, privacy: privacyOf(model, false, base, zdr), results: [] };
    for (let r = 0; r < repeat; r++) {
      for (const c of chatCases) add(run, model, await runChatCase(client, c, r));
      if (areas.includes('triage')) for (const [i, b] of triageUse.entries()) add(run, model, await runTriageBatch(client, b, i, r));
      if (areas.includes('knowledge') && set !== 'a1') for (const n of KNOWLEDGE_CASES.keys()) add(run, model, await runKnowledgeCase(client, n, r, 'nightly'));
    }
    runs.push(run);
  }
  for (const name of locals) {
    const local = { ...config.models.local!, model: name };
    const client = new ModelClient({ models: { chat: base, triage: base, nightly: base, local }, resolveKey: (ref) => keyring.require(ref) });
    const label = `local:${name}`;
    const run: ModelRun = { model: label, local: true, privacy: 'L', results: [] };
    for (let r = 0; r < repeat; r++) {
      if (areas.includes('triage')) for (const [i, b] of triageUse.entries()) add(run, label, await runTriageBatch(client, b, i, r, 'local'));
      if (areas.includes('knowledge') && set !== 'a1') for (const n of KNOWLEDGE_CASES.keys()) add(run, label, await runKnowledgeCase(client, n, r, 'local'));
    }
    if (areas.some((a) => CHAT_AREAS.includes(a))) console.log(`${label}: chat areas skipped (Astra never runs chat on the local model)`);
    runs.push(run);
  }

  const date = new Date().toISOString().slice(0, 10);
  const outDir = join(here, '..', 'reports');
  await mkdir(outDir, { recursive: true });
  const meta = { date, baseUrl: base.baseUrl, repeat, set: set ?? 'all', commit: commit(), current };
  const md = renderMarkdown(runs, meta);
  const name = `${date}-evals${set ? `-${set}` : ''}`;
  await writeFile(join(outDir, `${name}.md`), md);
  await writeFile(join(outDir, `${name}.json`), JSON.stringify({ ...meta, runs }, null, 2));
  console.log(`\nwrote evals/reports/${name}.md and .json`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then(
    () => process.exit(0),
    (err: unknown) => {
      console.error(`evals failed: ${(err as Error).message}`);
      process.exit(1);
    },
  );
}
