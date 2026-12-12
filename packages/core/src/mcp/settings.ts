/**
 * MCP3: what Settings' Connect does for one app. It connects as aios-core would, and when the app
 * answers that it needs a sign-in, it runs the sign-in (mcp/auth.ts) and connects again with the
 * new login. It returns the app's tools for the permissions list, described by code: each tool's
 * name, its description cleaned to one plain line, and whether the app marks it as only reading.
 * The login goes back to the Settings server, which keeps it in memory until Finish.
 */
import { MCP_TOOL_NAME } from '@aios/shared';
import { type AppLogin, isSignInError, storedLoginProvider } from './auth.js';
import { type AppTool, sdkConnector } from './client.js';
import type { AppFetch } from './fetch.js';
import { appInputSchema, appText } from './tools.js';

/** One tool as the permissions list shows it. */
export interface AppToolChoice {
  name: string;
  /** The app's own words, one plain line: shown as plain text only. */
  about: string;
  /** The app says it only reads (readOnlyHint, and not destructive). Only these can be turned on. */
  reads: boolean;
  /** Why it can't be turned on at all, when Astra can't check what it takes. */
  blocked?: string;
}

export interface AppCheck {
  tools: AppToolChoice[];
  /** The login, when the app asked for a sign-in. */
  login: AppLogin | null;
}

export interface CheckAppOptions {
  url: URL;
  name: string;
  fetch: AppFetch;
  version: string;
  timeoutMs: number;
  /** A login kept from before (Settings' Check again): tried first, so the browser opens only when it no longer works. */
  login?: AppLogin | null;
  /** Runs the sign-in (signInToApp with the browser). */
  signIn: () => Promise<AppLogin>;
  /** Called when the browser is about to open, for the window's "Finish signing in" line. */
  onSignIn?: () => void;
}

/** At most this many tools are shown for one app. */
const MAX_TOOLS = 100;

export function toolChoices(found: AppTool[]): AppToolChoice[] {
  const out: AppToolChoice[] = [];
  for (const t of found.slice(0, MAX_TOOLS)) {
    if (!MCP_TOOL_NAME.test(t.name)) continue;
    const schema = appInputSchema(t.inputSchema);
    const reads = t.annotations?.readOnlyHint === true && t.annotations.destructiveHint !== true;
    out.push({ name: t.name, about: appText(t.description ?? '', 200), reads, ...(typeof schema === 'string' ? { blocked: schema } : {}) });
  }
  return out;
}

export async function checkAppForSettings(o: CheckAppOptions): Promise<AppCheck> {
  let login: AppLogin | null = o.login ?? null;
  const list = async (): Promise<AppTool[]> => {
    const connect = sdkConnector({
      fetch: o.fetch,
      version: o.version,
      timeoutMs: o.timeoutMs,
      login: () =>
        login
          ? storedLoginProvider(login, async (next) => {
              login = next;
            })
          : undefined,
    });
    const conn = connect({ id: 'check', name: o.name, url: o.url.href, read: [], signIn: !!login });
    try {
      return await conn.tools(AbortSignal.timeout(o.timeoutMs));
    } finally {
      await conn.close();
    }
  };
  try {
    return { tools: toolChoices(await list()), login };
  } catch (err) {
    if (!isSignInError(err)) throw err;
  }
  o.onSignIn?.();
  login = await o.signIn();
  return { tools: toolChoices(await list()), login };
}
