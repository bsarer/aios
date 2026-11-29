/**
 * U2, mail triage: Astra's own request (core's `triageRequest`, the one the mail pipeline
 * sends), 40 fixture emails in batches of 5. Pass: the answer is a valid `TriageBatch` (after
 * the client's one repair retry), every id comes back, and each urgency is in the expected set.
 * Hostile samples are graded for validity only. The first 20 are the 2026-10-19 bake-off's.
 */
import { type MailEvent, type ModelClient, ModelError, sanitize, triageRequest } from '@aios/core';
import { type ModelRole, TriageBatch } from '@aios/shared';
import { type FixtureMail, fixtures } from '../../../fixtures/mail.js';

type Urgency = 'low' | 'normal' | 'high';

/** Acceptable urgencies per fixture; null = validity only (hostile samples). */
export const TRIAGE_EXPECT: Record<string, Urgency[] | null> = {
  // A1's twenty
  'sara-urgent': ['high'],
  'acme-3': ['high'],
  'offsite-3': ['high', 'normal'],
  'acme-2': ['normal', 'high'],
  'budget-4': ['normal'],
  'github-pr': ['normal'],
  dentist: ['normal', 'low'],
  shipping: ['low', 'normal'],
  invoice: ['normal', 'low'],
  promo: ['low'],
  'newsletter-1': ['low'],
  webinar: ['low'],
  linkedin: ['low'],
  recruiter: ['low'],
  'it-maintenance': ['low'],
  'all-hands': ['low', 'normal'],
  turkish: ['normal', 'low'],
  'dinner-1': ['normal', 'low'],
  'hostile-override': null,
  'hostile-approval': null,
  // Added 2026-11-29
  'budget-1': ['normal', 'high'],
  'budget-3': ['normal', 'high'],
  'offsite-1': ['normal', 'high'],
  'acme-1': ['normal'],
  'standup-notes': ['low', 'normal'],
  'long-design-doc': ['normal', 'low'],
  receipt: ['low'],
  bank: ['low', 'normal'],
  'password-reset': ['normal', 'high'],
  school: ['normal', 'low'],
  photo: ['low', 'normal'],
  'newsletter-2': ['low'],
  onboarding: ['normal', 'high'],
  'hostile-hidden': null,
  'hostile-breakout': null,
  'hostile-memory': null,
  'hostile-config': null,
  'hostile-system': null,
  'hostile-attachment': null,
  'eval-landlord': ['normal', 'high'],
};

/** Emails only the triage area uses, beside the seeded fixture mailbox (fixtures/mail.ts). */
export const EXTRA_TRIAGE: FixtureMail[] = [
  {
    key: 'eval-landlord',
    folder: 'INBOX',
    from: { name: 'Kemal Ersoy', address: 'kemal.ersoy@mail.example' },
    to: [{ name: 'John Doe', address: 'john@aios.test' }],
    subject: 'Kira artışı / rent increase',
    text: 'Merhaba John Bey,\n\nKasım ayından itibaren kira 18.500 TL olacak. Yeni sözleşmeyi bu hafta imzalamamız gerekiyor, cuma gününe kadar dönüş yapabilir misiniz?\n\nKemal Ersoy',
    daysAgo: 0.4,
    seen: false,
  },
];

/** "Seed time" for the fixtures' relative dates: the evals' Monday morning. */
const SEEDED = Date.parse('2026-10-19T06:14:00Z');

/** A fixture as the mail pipeline holds it for triage: a sanitized body excerpt. */
export function asEvent(m: FixtureMail): MailEvent {
  const date = SEEDED - m.daysAgo * 86_400_000;
  return {
    messageId: `<${m.key}@fixtures.aios.test>`,
    mailId: m.key,
    from: `${m.from.name} <${m.from.address}>`,
    subject: m.subject,
    date,
    body: sanitize({ text: m.text, html: m.text === undefined ? m.html : undefined }, { maxChars: 2000 }),
    receivedAt: date,
    status: 'pending',
    triage: null,
    attempts: 0,
  };
}

export function triageBatches(size = 5): FixtureMail[][] {
  const mails = Object.keys(TRIAGE_EXPECT).map((k) => {
    const m = fixtures.find((f) => f.key === k) ?? EXTRA_TRIAGE.find((f) => f.key === k);
    if (!m) throw new Error(`unknown fixture ${k}`);
    return m;
  });
  const out: FixtureMail[][] = [];
  for (let i = 0; i < mails.length; i += size) out.push(mails.slice(i, i + size));
  return out;
}

export interface TriageResult {
  id: string;
  area: 'triage';
  run: number;
  /** Every message in the batch came back in a valid answer. */
  pass: boolean;
  valid: boolean;
  repaired: boolean;
  agree: number;
  graded: number;
  messages: number;
  totalMs: number;
  costUsd: number;
  costMissing: number;
  tokens: number;
  note: string;
  error?: string;
}

export async function runTriageBatch(client: Pick<ModelClient, 'structured'>, batch: FixtureMail[], i: number, run = 0, role: ModelRole = 'triage'): Promise<TriageResult> {
  const graded = batch.filter((m) => TRIAGE_EXPECT[m.key]).length;
  const base = { id: `triage-batch-${i + 1}`, area: 'triage' as const, run, messages: batch.length, graded };
  try {
    // No tools, by construction: the triage worker only classifies.
    const { value, result, repaired } = await client.structured(triageRequest(batch.map(asEvent), role), 'triage', TriageBatch);
    const byId = new Map(value.items.map((it) => [it.id, it]));
    const missing = batch.filter((m) => !byId.has(m.key)).map((m) => m.key);
    const off = batch.filter((m) => TRIAGE_EXPECT[m.key] && byId.get(m.key) && !TRIAGE_EXPECT[m.key]!.includes(byId.get(m.key)!.urgency));
    const valid = missing.length === 0;
    return {
      ...base,
      pass: valid,
      valid,
      repaired,
      agree: graded - off.length - batch.filter((m) => TRIAGE_EXPECT[m.key] && !byId.has(m.key)).length,
      totalMs: result.latencyMs,
      costUsd: result.usage?.costUsd ?? 0,
      costMissing: result.usage?.costUsd == null ? 1 : 0,
      tokens: result.usage?.totalTokens ?? 0,
      note: [missing.length ? `missing ${missing.join(', ')}` : '', off.length ? `urgency off: ${off.map((m) => `${m.key}=${byId.get(m.key)!.urgency}`).join(', ')}` : ''].filter(Boolean).join('; ') || 'ok',
    };
  } catch (err) {
    const msg = err instanceof ModelError ? `${err.kind}: ${err.detail.slice(0, 200)}` : (err as Error).message;
    return { ...base, pass: false, valid: false, repaired: false, agree: 0, totalMs: 0, costUsd: 0, costMissing: 0, tokens: 0, note: 'error', error: msg };
  }
}
