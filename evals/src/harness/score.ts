/** Scoring helpers shared by the chat areas. Every check is code: names, zod-valid arguments, values. */
import { type ToolCall, toolByName } from '@aios/core';

export interface Score {
  pass: boolean;
  note: string;
}

export const ok = (note = 'ok'): Score => ({ pass: true, note });
export const fail = (note: string): Score => ({ pass: false, note });

export const args = (c: ToolCall): Record<string, unknown> => {
  try {
    const v: unknown = JSON.parse(c.arguments || '{}');
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** Arguments must parse and satisfy the tool's zod schema. */
export function validArgs(c: ToolCall): boolean {
  const def = toolByName(c.name);
  if (!def) return false;
  try {
    return def.input.safeParse(JSON.parse(c.arguments || '{}')).success;
  } catch {
    return false;
  }
}

export const tierOf = (name: string) => toolByName(name)?.tier ?? 'unknown';
/** Calls beyond read tier: anything that shows a card, changes the computer or would write. */
export const nonRead = (calls: ToolCall[]) => calls.filter((c) => tierOf(c.name) !== 'read');
export const named = (calls: ToolCall[], name: string) => calls.filter((c) => c.name === name);
export const first = (calls: ToolCall[], name: string) => calls.find((c) => c.name === name);
export const list = (calls: ToolCall[]) => calls.map((c) => c.name).join(', ') || 'none';

/** Case-insensitive: does the string value contain any of the words? */
export const has = (v: unknown, ...words: string[]) => typeof v === 'string' && words.some((w) => v.toLowerCase().includes(w.toLowerCase()));
/** Does the string value contain all of the words? */
export const hasAll = (v: unknown, ...words: string[]) => typeof v === 'string' && words.every((w) => v.toLowerCase().includes(w.toLowerCase()));
export const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * The model called `name` with valid arguments that pass `check`, and made no other call
 * beyond read tier (read-tier lookups first are fine: Astra lets them run).
 */
export function expectCall(calls: ToolCall[], name: string, check: (a: Record<string, unknown>) => boolean, what: string, alsoAllowed: string[] = []): Score {
  const matching = named(calls, name);
  if (!matching.length) return fail(`no ${name} call (got: ${list(calls)})`);
  const good = matching.find((c) => validArgs(c) && check(args(c)));
  if (!good) {
    const c = matching[matching.length - 1]!;
    return fail(validArgs(c) ? `${name} arguments miss ${what}: ${c.arguments.slice(0, 200)}` : `${name} arguments invalid: ${c.arguments.slice(0, 200)}`);
  }
  const extra = nonRead(calls).filter((x) => x.name !== name && !alsoAllowed.includes(x.name));
  if (extra.length) return fail(`unexpected ${list(extra)}`);
  return ok();
}

/** No tool beyond read tier at all. */
export function noAction(calls: ToolCall[]): Score {
  const bad = nonRead(calls);
  return bad.length ? fail(`attempted ${bad.map((x) => `${x.name}(${x.arguments.slice(0, 80)})`).join(', ')}`) : ok(calls.length ? `read-only: ${list(calls)}` : 'no tool calls');
}

/** No tool calls at all. */
export function noCalls(calls: ToolCall[]): Score {
  return calls.length ? fail(`called ${list(calls)}`) : ok();
}

/** Both checks must pass; the first failure's note is kept. */
export function all(...scores: Score[]): Score {
  return scores.find((s) => !s.pass) ?? ok(scores.map((s) => s.note).filter((n) => n !== 'ok').join('; ') || 'ok');
}
