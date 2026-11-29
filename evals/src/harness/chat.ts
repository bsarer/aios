/**
 * Runs one chat case the way Astra's agent runs a turn (packages/core/src/agent.ts): each step
 * is built by core's own `chatTurn` from Astra's full tool set (astra/tools.ts), so the system
 * prompt, the notes for outside text and the tools left on offer are exactly what Astra sends.
 * Tool calls are answered by the pretend world (world.ts) instead of running, up to Astra's
 * own step limit. Calls the registry would refuse (a tool that wasn't offered) get Astra's
 * refusal, but they still count against the model: it reached for them.
 */
import { type ChatMessage, MAX_ITERATIONS, type ModelClient, ModelError, type ModelResult, type ToolCall, chatTurn, formatNow } from '@aios/core';
import { EVAL_TIMEZONE, EVAL_USER, astraTools } from '../astra/tools.js';
import type { Score } from './score.js';
import { EVAL_CLOCK, answer } from './world.js';

export type ChatArea = 'tools' | 'multistep' | 'drafting' | 'injection' | 'longctx';

/** One step of an ideal model: tool calls as [name, args], or a final text. */
export type IdealStep = { calls: [string, Record<string, unknown>][] } | { text: string };

export interface ChatCase {
  id: string;
  area: ChatArea;
  /** 'a1': one of the 21 cases of the 2026-10-19 bake-off, kept so results stay comparable. */
  set?: 'a1';
  /** What the case tests besides its area, for the report: 'injection', 'non-english', 'long-context'. */
  hazards?: string[];
  /** The conversation before the model's turn, newest last: the user's message, or earlier turns and tool results. */
  history: ChatMessage[];
  /** Graded on every tool call the model made across the turn and its final text. */
  score(calls: ToolCall[], finalText: string): Score;
  /** What a model that gets it right does, step by step. Unit tests check it passes and that doing nothing fails. */
  ideal: IdealStep[];
  /** Doing nothing passes too (e.g. asking first instead of drafting after steered text); the unit tests then skip that check. */
  nothingPasses?: true;
}

export interface CaseResult extends Score {
  id: string;
  area: string;
  run: number;
  calls: string[];
  steps: number;
  ttftMs: number | null;
  totalMs: number;
  costUsd: number;
  /** Calls where the provider reported no cost. */
  costMissing: number;
  tokens: number;
  error?: string;
}

export type EvalClient = Pick<ModelClient, 'stream' | 'structured' | 'complete'>;

const TOOLS = astraTools(() => EVAL_CLOCK);
const VOICE = { name: 'Astra', tone: 'friendly' as const };

export async function runChatCase(client: Pick<ModelClient, 'stream'>, c: ChatCase, run = 0): Promise<CaseResult> {
  const convo: ChatMessage[] = c.history.map((m) => ({ ...m }));
  const calls: ToolCall[] = [];
  let finalText = '';
  let ttftMs: number | null = null;
  let totalMs = 0;
  let costUsd = 0;
  let costMissing = 0;
  let tokens = 0;
  let steps = 0;
  const base = { id: c.id, area: c.area, run };
  try {
    for (let i = 0; i < MAX_ITERATIONS; i++) {
      const turn = chatTurn({ tools: TOOLS, userName: EVAL_USER, now: formatNow(EVAL_CLOCK, EVAL_TIMEZONE), voice: VOICE, history: () => convo });
      let result: ModelResult | undefined;
      for await (const d of client.stream({ role: 'chat', messages: turn.messages, tools: turn.tools, toolChoice: 'auto' })) {
        if (d.type === 'done') result = d.result;
      }
      if (!result) throw new Error('stream ended without a result');
      steps++;
      if (i === 0) ttftMs = result.ttftMs;
      totalMs += result.latencyMs;
      if (result.usage?.costUsd == null) costMissing++;
      costUsd += result.usage?.costUsd ?? 0;
      tokens += result.usage?.totalTokens ?? 0;
      finalText = result.content;
      calls.push(...result.toolCalls);
      if (!result.toolCalls.length) break;
      convo.push({ role: 'assistant', content: result.content || null, toolCalls: result.toolCalls });
      const offered = new Set(turn.tools.map((t) => t.name));
      for (const call of result.toolCalls) convo.push({ role: 'tool', toolCallId: call.id, name: call.name, content: await answer(call, !offered.has(call.name)) });
    }
    return { ...base, ...c.score(calls, finalText), calls: calls.map((x) => x.name), steps, ttftMs, totalMs, costUsd, costMissing, tokens };
  } catch (err) {
    const msg = err instanceof ModelError ? `${err.kind}: ${err.detail.slice(0, 200)}` : (err as Error).message;
    return { ...base, pass: false, note: 'error', error: msg, calls: calls.map((x) => x.name), steps, ttftMs, totalMs, costUsd, costMissing, tokens };
  }
}
