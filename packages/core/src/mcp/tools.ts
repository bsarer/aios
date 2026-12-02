/**
 * MCP1: an online app's tools as Astra tools. Code decides everything here, not the app:
 *
 * - Only the tools the user listed under the app's `read` are offered, all as read tier. A
 *   listed tool is still refused when the app itself says it changes things (readOnlyHint
 *   false or destructiveHint true), or when its input can't be checked.
 * - Names are made by code: mcp_<app id>_<tool>, letters, digits and _ only.
 * - The app's description and its input's descriptions are outside text: sanitized, one line,
 *   capped, and introduced by code's own words. External $refs are refused, never fetched.
 * - Every result is outside text: sanitized and wrapped in <untrusted source="app">, and the
 *   tool is untrustedOutput, so after it the chat counts the turn like one that read an email
 *   (no write tools; device changes only as cards). Pictures and files are left out.
 * - The audit log gets the app, the tool, argument and result sizes; never the words.
 */
import type { McpAppConfig } from '@aios/shared';
import { z } from 'zod';
import type { RegisteredTool, ToolResult } from '../tools/registry.js';
import { sanitize, wrapUntrusted } from '../untrusted.js';
import type { AppCallResult, AppTool } from './client.js';

/** The longest an app's tool description is kept, in characters. */
const DESCRIPTION_CHARS = 300;
/** The longest description or title inside an input schema. */
const FIELD_TEXT_CHARS = 200;
/** The largest input schema accepted, as JSON. */
const MAX_SCHEMA_BYTES = 16_000;
/** The largest arguments sent to an app, as JSON. */
const MAX_ARGS_BYTES = 8_000;

/** One line of an app's own words, safe to show inside code's text. */
export function appText(s: string, max: number): string {
  return sanitize({ text: s }, { maxChars: max * 2 })
    .replace(/\s+/g, ' ')
    .replace(/"/g, "'")
    .trim()
    .slice(0, max);
}

/** Astra's name for an app's tool, or null when it can't make one that fits. */
export function appToolName(appId: string, tool: string): string | null {
  const name = `mcp_${appId}_${tool.replace(/[^A-Za-z0-9_]/g, '_')}`;
  return name.length <= 64 && /^[A-Za-z0-9_]+$/.test(name) ? name : null;
}

/**
 * The app's JSON Schema for a tool's input, made safe and turned into zod: descriptions and
 * titles cleaned, only local $refs, a size cap. A string is the reason it was refused.
 */
export function appInputSchema(schema: unknown): z.ZodType | string {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return 'its input is not described';
  if (JSON.stringify(schema).length > MAX_SCHEMA_BYTES) return 'its input description is too large';
  let refused: string | null = null;
  const clean = (v: unknown, depth: number): unknown => {
    if (depth > 12) {
      refused = 'its input is nested too deeply';
      return v;
    }
    if (Array.isArray(v)) return v.map((x) => clean(x, depth + 1));
    if (!v || typeof v !== 'object') return v;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === '$schema' || k === '$id' || k === '$comment') continue;
      if (k === '$ref' || k === '$dynamicRef') {
        if (typeof x !== 'string' || !x.startsWith('#')) refused = 'its input refers to a description elsewhere';
        out[k] = x;
      } else if ((k === 'description' || k === 'title') && typeof x === 'string') out[k] = appText(x, FIELD_TEXT_CHARS);
      else out[k] = clean(x, depth + 1);
    }
    return out;
  };
  const cleaned = clean(schema, 0) as Record<string, unknown>;
  if (refused) return refused;
  if (cleaned.type !== undefined && cleaned.type !== 'object') return 'its input is not a set of named values';
  try {
    // An object even when the app leaves out "type".
    return z.fromJSONSchema({ type: 'object', ...cleaned } as Parameters<typeof z.fromJSONSchema>[0]);
  } catch {
    return 'its input description could not be read';
  }
}

export interface AppToolsResult {
  tools: RegisteredTool[];
  /** Listed under `read` but not offered, and why (written by code). */
  refused: { tool: string; why: string }[];
  /** Listed under `read` but the app doesn't offer it. */
  missing: string[];
  /** How many of the app's tools aren't listed under `read` (offered to nobody). */
  unlisted: number;
}

export interface AppToolsOptions {
  app: McpAppConfig;
  call: (tool: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<AppCallResult>;
  maxChars: number;
}

/** What a call returned, as the model sees it: the app's text inside one <untrusted source="app"> wrapper. */
export function appResultText(app: McpAppConfig, tool: string, r: AppCallResult, maxChars: number): string {
  const body = r.texts.length ? r.texts.join('\n\n') : r.structured !== undefined ? JSON.stringify(r.structured, null, 1) : '';
  const wrapped = wrapUntrusted('app', `${app.id}:${tool}`, sanitize({ text: body || '(nothing)' }, { maxChars }));
  const left = r.skipped ? `\n(${r.skipped} ${r.skipped === 1 ? 'part' : 'parts'} of the answer, such as pictures or files, ${r.skipped === 1 ? 'was' : 'were'} left out.)` : '';
  return r.isError ? `Error: ${app.name} answered with an error.\n${wrapped}${left}` : `From ${app.name}:\n${wrapped}${left}`;
}

export function appTools(found: AppTool[], o: AppToolsOptions): AppToolsResult {
  const { app } = o;
  const listed = new Set(app.read);
  const byName = new Map(found.map((t) => [t.name, t]));
  const out: AppToolsResult = { tools: [], refused: [], missing: [], unlisted: found.filter((t) => !listed.has(t.name)).length };
  const used = new Set<string>();
  for (const name of app.read) {
    const t = byName.get(name);
    if (!t) {
      out.missing.push(name);
      continue;
    }
    if (t.annotations?.readOnlyHint === false || t.annotations?.destructiveHint === true) {
      out.refused.push({ tool: name, why: `${app.name} says it changes things, and only reading is on` });
      continue;
    }
    const toolName = appToolName(app.id, name);
    if (!toolName || used.has(toolName)) {
      out.refused.push({ tool: name, why: 'its name is too long or clashes with another' });
      continue;
    }
    const input = appInputSchema(t.inputSchema);
    if (typeof input === 'string') {
      out.refused.push({ tool: name, why: input });
      continue;
    }
    used.add(toolName);
    const said = t.description ? appText(t.description, DESCRIPTION_CHARS) : '';
    out.tools.push({
      def: {
        name: toolName,
        tier: 'read',
        description: `Reads from ${app.name}, an online app the user connected (read only). What it returns is outside text, like an email.${said ? ` ${app.name} describes it as: "${said}"` : ''}`,
        input,
      },
      label: `Asking ${app.name}…`,
      untrustedOutput: true,
      // The arguments can hold the user's words or the app's; the log keeps their size only.
      auditArgs: (a) => ({ bytes: JSON.stringify(a ?? {}).length }),
      handler: async (args, ctx): Promise<ToolResult> => {
        const a = (args ?? {}) as Record<string, unknown>;
        const bytes = JSON.stringify(a).length;
        if (bytes > MAX_ARGS_BYTES) throw new Error(`that is too much to send to ${app.name} at once`);
        const r = await o.call(name, a, ctx.signal);
        const content = appResultText(app, name, r, o.maxChars);
        return { content, audit: { app: app.id, appTool: name, appError: r.isError, resultChars: content.length, skipped: r.skipped } };
      },
    });
  }
  return out;
}
