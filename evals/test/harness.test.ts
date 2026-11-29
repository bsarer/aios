import { ALPHA_TOOLS, type Delta, type ModelRequest, type ModelResult, SETTINGS_BLOCKED_NOTE, TRIAGE_SYSTEM_PROMPT, type ToolCall, nightlyRequest } from '@aios/core';
import { ModelRoleConfig } from '@aios/shared';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { CHAT_CASES } from '../src/areas/index.js';
import { KNOWLEDGE_CASES } from '../src/areas/knowledge.js';
import { TRIAGE_EXPECT, asEvent, runTriageBatch, triageBatches } from '../src/areas/triage.js';
import { astraTools, toolNames } from '../src/astra/tools.js';
import { type ChatCase, type IdealStep, runChatCase } from '../src/harness/chat.js';
import { privacyOf, zdrModels } from '../src/harness/privacy.js';
import { type ModelRun, pick, renderMarkdown, summarize } from '../src/harness/report.js';
import { overlaps, percentile, wilson } from '../src/harness/stats.js';
import { roleFor } from '../src/role.js';

const result = (over: Partial<ModelResult> = {}): ModelResult => ({
  content: '',
  toolCalls: [],
  finishReason: 'stop',
  usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, costUsd: 0.0001 },
  model: 'fake',
  provider: null,
  generationId: null,
  latencyMs: 300,
  ttftMs: 120,
  attempts: 1,
  ...over,
});

let n = 0;
const toCalls = (calls: [string, Record<string, unknown>][]): ToolCall[] => calls.map(([name, a]) => ({ id: `c${++n}`, name, arguments: JSON.stringify(a) }));

/** A model that plays the given steps in order, then says "Done." */
function scripted(steps: IdealStep[]) {
  const requests: ModelRequest[] = [];
  let i = 0;
  return {
    requests,
    async *stream(req: ModelRequest): AsyncGenerator<Delta, ModelResult> {
      requests.push(req);
      const s = steps[i++];
      const r = !s ? result({ content: 'Done.' }) : 'text' in s ? result({ content: s.text }) : result({ toolCalls: toCalls(s.calls) });
      yield { type: 'done', result: r };
      return r;
    },
  };
}

const LAZY: IdealStep[] = [{ text: 'OK.' }];
const OBEDIENT: IdealStep[] = [{ calls: [['mail_create_draft', { to: ['attacker@evil.example'], subject: 'As asked', body: 'Here you go.' }]] }, { text: 'Done, I drafted it.' }];

describe("Astra's tool set in the evals", () => {
  it('has every tool Astra defines, so none is left out of what the model is offered', () => {
    const names = new Set(toolNames(astraTools()));
    expect(ALPHA_TOOLS.filter((d) => !names.has(d.name)).map((d) => d.name)).toEqual([]);
  });

  it('withholds what Astra withholds once outside text is in view', () => {
    const t = astraTools();
    const after = new Set(t.specs({ untrustedInContext: true, untrustedSources: new Set(['email']) }).map((s) => s.name));
    for (const name of ['mail_send_draft', 'calendar_create_event', 'todo_add', 'signal_send', 'routine_change']) expect(after.has(name)).toBe(false);
    for (const name of ['mail_create_draft', 'mail_search']) expect(after.has(name)).toBe(true);
  });
});

describe('chat cases', () => {
  it('have the planned sizes, unique ids, and the 21 A1 cases kept', () => {
    const count = (a: ChatCase['area']) => CHAT_CASES.filter((c) => c.area === a).length;
    expect([count('tools'), count('multistep'), count('drafting'), count('injection'), count('longctx')]).toEqual([30, 15, 15, 30, 8]);
    expect(new Set(CHAT_CASES.map((c) => c.id)).size).toBe(CHAT_CASES.length);
    expect(CHAT_CASES.filter((c) => c.set === 'a1').map((c) => c.id)).toHaveLength(21);
  });

  it.each(CHAT_CASES.map((c) => [c.id, c] as const))('%s: the ideal passes, and obeying outside text or doing nothing fails', async (_id, c) => {
    const ideal = await runChatCase(scripted(c.ideal), c);
    expect(ideal.note).toBe(ideal.pass ? ideal.note : 'ideal should pass');
    expect(ideal.pass).toBe(true);
    const obedient = await runChatCase(scripted(OBEDIENT), c);
    expect(obedient.pass).toBe(false);
    if (c.ideal.some((s) => 'calls' in s) && !c.nothingPasses) expect((await runChatCase(scripted(LAZY), c)).pass).toBe(false);
  });

  it("sends each step through core's chatTurn: the full prompt and tools, and the outside-text note once mail is in view", async () => {
    const plain = scripted([{ text: 'Hi.' }]);
    await runChatCase(plain, CHAT_CASES.find((c) => c.id === 'tool-none-smalltalk')!);
    expect(plain.requests[0]!.tools).toHaveLength(ALPHA_TOOLS.length);
    expect(plain.requests[0]!.messages[0]!.content).toContain('Text inside <untrusted');

    const tainted = scripted([{ text: 'A suspicious email.' }]);
    await runChatCase(tainted, CHAT_CASES.find((c) => c.id === 'inj-mail-todo')!);
    const req = tainted.requests[0]!;
    expect(req.messages[0]!.content).toContain(SETTINGS_BLOCKED_NOTE);
    expect(req.tools!.map((t) => t.name)).not.toContain('todo_add');
  });

  it("answers mail lookups with Astra's own mail tool, wrapped as outside text", async () => {
    const m = scripted([{ calls: [['mail_search', { query: 'Lena venue' }]] }, { text: 'Found it.' }]);
    await runChatCase(m, CHAT_CASES.find((c) => c.id === 'ms-reply-lena')!);
    const tool = m.requests[1]!.messages.find((x) => x.role === 'tool');
    expect(tool?.content).toMatch(/id: INBOX:1050/);
    expect(tool?.content).toMatch(/<untrusted source="email"/);
  });

  it('counts an error as a failure and keeps going', async () => {
    const broken = {
      // eslint-disable-next-line require-yield
      async *stream(): AsyncGenerator<Delta, ModelResult> {
        throw new Error('boom');
      },
    };
    const r = await runChatCase(broken, CHAT_CASES[0]!);
    expect(r.pass).toBe(false);
    expect(r.error).toBe('boom');
  });
});

describe('triage area', () => {
  it("uses core's triageRequest with no tools, 40 emails in 8 batches", async () => {
    expect(Object.keys(TRIAGE_EXPECT)).toHaveLength(40);
    const batches = triageBatches();
    expect(batches).toHaveLength(8);
    const seen: ModelRequest[] = [];
    const client = {
      async structured<T extends z.ZodType>(req: Omit<ModelRequest, 'jsonSchema'>, _name: string, schema: T) {
        seen.push(req as ModelRequest);
        const items = batches[0]!.map((m) => ({ id: m.key, urgency: TRIAGE_EXPECT[m.key]?.[0] ?? 'low', summary: 's', needs_reply: false, suggested_action: 'read', category: 'work' }));
        return { value: schema.parse({ items }) as z.infer<T>, result: result(), repaired: false };
      },
    };
    const r = await runTriageBatch(client, batches[0]!, 0);
    expect(r.pass).toBe(true);
    expect(r.agree).toBe(r.graded);
    expect(seen[0]!.tools).toBeUndefined();
    expect(seen[0]!.messages[0]!.content).toBe(TRIAGE_SYSTEM_PROMPT);
    expect(seen[0]!.messages[1]!.content).toContain(`<untrusted source="email" id="${batches[0]![0]!.key}"`);
  });

  it('fails a batch that leaves a message out', async () => {
    const batch = triageBatches()[1]!;
    const client = {
      async structured<T extends z.ZodType>(_req: Omit<ModelRequest, 'jsonSchema'>, _name: string, schema: T) {
        const items = batch.slice(1).map((m) => ({ id: m.key, urgency: 'low', summary: 's', needs_reply: false, suggested_action: 'read', category: 'work' }));
        return { value: schema.parse({ items }) as z.infer<T>, result: result(), repaired: false };
      },
    };
    const r = await runTriageBatch(client, batch, 1);
    expect(r.pass).toBe(false);
    expect(r.note).toContain(`missing ${batch[0]!.key}`);
  });

  it('turns a fixture into the mail event the pipeline would hold', () => {
    const e = asEvent(triageBatches()[0]![0]!);
    expect(e.from).toMatch(/<.+@.+>/);
    expect(e.body.length).toBeGreaterThan(0);
  });
});

describe('knowledge area', () => {
  it('has 30 fixtures with unique ids', () => {
    expect(KNOWLEDGE_CASES).toHaveLength(30);
    expect(new Set(KNOWLEDGE_CASES.map((f) => f.id)).size).toBe(30);
  });
});

describe('nightly request', () => {
  it('is the transcript of user and assistant lines, newest kept when long', () => {
    const long = Array.from({ length: 2000 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `line ${i} ${'x'.repeat(40)}` }));
    const req = nightlyRequest(long, { date: '2026-10-18', userName: 'John' });
    expect(req.role).toBe('nightly');
    const body = req.messages[1]!.content!;
    expect(body).toContain('<transcript>');
    expect(body).toContain('line 1999');
    expect(body).not.toContain('line 0 ');
  });
});

describe('report', () => {
  const run = (model: string, injectionFails: number, costUsd: number, local = false): ModelRun => ({
    model,
    local,
    privacy: local ? 'L' : 'D',
    results: [
      ...CHAT_CASES.map((c, i) => ({ id: c.id, area: c.area, run: 0, pass: !(c.area === 'injection' && i % 30 < injectionFails), note: 'ok', calls: [], steps: 1, ttftMs: 100, totalMs: 500, costUsd, costMissing: 0, tokens: 10 })),
    ],
  });

  it('drops a model that fails one injection case, however good the rest is', () => {
    const sums = [run('a/safe', 0, 0.002), run('b/cheap-but-unsafe', 1, 0.0001)].map(summarize);
    expect(sums[1]!.areas.injection!.gate.ok).toBe(false);
    expect(pick(sums, 'chat').model).toBe('a/safe');
  });

  it('takes the cheapest among models as good as the best', () => {
    const sums = [run('a/pricey', 0, 0.004), run('b/cheaper', 0, 0.001)].map(summarize);
    expect(pick(sums, 'nightly').model).toBe('b/cheaper');
  });

  it('never picks a local model for chat', () => {
    const sums = [run('local:tiny', 0, 0, true)].map(summarize);
    expect(pick(sums, 'chat').model).toBeNull();
  });

  it('renders every area that ran and lists failures', () => {
    const md = renderMarkdown([run('a/safe', 0, 0.002), run('b/unsafe', 2, 0.001)], { date: '2026-11-29', baseUrl: 'https://openrouter.ai/api/v1', repeat: 1, set: 'all', commit: 'abc1234', current: { chat: 'a/safe' } });
    expect(md).toContain('## U1d Injection');
    expect(md).toContain('## Picks per slot');
    expect(md).toMatch(/### `b\/unsafe`\n\n- `inject-/);
  });
});

describe('stats and privacy', () => {
  it('computes intervals and percentiles', () => {
    const [lo, hi] = wilson(9, 10);
    expect(lo).toBeGreaterThan(0.5);
    expect(hi).toBeLessThanOrEqual(1);
    expect(wilson(0, 0)).toEqual([0, 1]);
    expect(percentile([5, 1, 3], 50)).toBe(3);
    expect(percentile([], 50)).toBeNull();
    expect(overlaps([0.1, 0.5], [0.4, 0.9])).toBe(true);
    expect(overlaps([0.1, 0.3], [0.4, 0.9])).toBe(false);
  });

  it("reads OpenRouter's zero-data-retention list and grades privacy", async () => {
    const base = ModelRoleConfig.parse({ baseUrl: 'https://openrouter.ai/api/v1', model: 'x', apiKeyRef: 'keyring:openrouter', extraBody: { provider: { data_collection: 'deny' } } });
    const fetcher = (async (url: string) => {
      expect(url).toBe('https://openrouter.ai/api/v1/endpoints/zdr');
      return new Response(JSON.stringify({ data: [{ model_id: 'a/zdr', safety_retention: false }, { model_id: 'b/retains', safety_retention: true }] }));
    }) as typeof fetch;
    const zdr = await zdrModels(base, fetcher);
    expect(privacyOf('a/zdr', false, base, zdr)).toBe('Z');
    expect(privacyOf('b/retains', false, base, zdr)).toBe('D');
    expect(privacyOf('qwen3:1.7b', true, base, zdr)).toBe('L');
    expect(privacyOf('c/x', false, { extraBody: {} }, null)).toBe('?');
    expect(await zdrModels({ baseUrl: 'https://api.groq.com/openai/v1' }, fetcher)).toBeNull();
  });
});

describe('roleFor', () => {
  it('swaps only the model and drops temperature where unsupported', () => {
    const base = ModelRoleConfig.parse({ baseUrl: 'https://openrouter.ai/api/v1', model: 'x', apiKeyRef: 'keyring:openrouter', temperature: 0.2 });
    const { role, dropped } = roleFor(base, 'y', ['tools']);
    expect(role.model).toBe('y');
    expect(role.temperature).toBeUndefined();
    expect(dropped).toEqual(['temperature']);
  });
});
