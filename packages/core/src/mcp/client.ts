/**
 * MCP1: one connection to an online app, through the official MCP client
 * (@modelcontextprotocol/client) over Streamable HTTP, with Astra's own checked fetch
 * (mcp/fetch.ts). Astra asks only for the list of tools and calls tools; it offers the app
 * nothing back: no sampling (the app can't use Astra's model), no roots, no elicitation, and an
 * app's request for more input ends the call instead of being answered.
 */
import { Client, type OAuthClientProvider, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { McpAppConfig } from '@aios/shared';
import type { AppFetch } from './fetch.js';

/** A tool as the app describes it. Everything here is the app's own words: outside text. */
export interface AppTool {
  name: string;
  description?: string | undefined;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean | undefined; destructiveHint?: boolean | undefined } | undefined;
}

/** What one call returned, as the app sent it (outside text). */
export interface AppCallResult {
  isError: boolean;
  /** Text blocks, in order. */
  texts: string[];
  /** Structured content, when the app sent some and no text. */
  structured?: unknown;
  /** How many blocks were left out (pictures, audio, embedded files). */
  skipped: number;
}

export interface AppConnection {
  tools(signal: AbortSignal): Promise<AppTool[]>;
  call(tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<AppCallResult>;
  close(): Promise<void>;
}

export type ConnectApp = (app: McpAppConfig) => AppConnection;

/** At most this many pages of tools are listed from one app. */
const MAX_TOOL_PAGES = 5;

export interface ConnectorOptions {
  fetch: AppFetch;
  version: string;
  timeoutMs: number;
  /** MCP3: the stored login for an app that signs in (mcp/auth.ts storedLoginProvider); none for one that doesn't. */
  login?: (app: McpAppConfig) => OAuthClientProvider | undefined;
}

export function sdkConnector(o: ConnectorOptions): ConnectApp {
  return (app) => {
    const authProvider = app.signIn ? o.login?.(app) : undefined;
    let client: Client | null = null;
    let connecting: Promise<Client> | null = null;

    const connect = (signal: AbortSignal): Promise<Client> => {
      if (client) return Promise.resolve(client);
      connecting ??= (async () => {
        const c = new Client(
          { name: 'astra', version: o.version },
          {
            capabilities: {},
            versionNegotiation: { mode: 'auto' },
            inputRequired: { autoFulfill: false },
          },
        );
        const transport = new StreamableHTTPClientTransport(new URL(app.url), {
          fetch: o.fetch,
          redirectPolicy: 'same-origin',
          ...(authProvider ? { authProvider } : {}),
        });
        await c.connect(transport, { signal, timeout: o.timeoutMs });
        client = c;
        return c;
      })().finally(() => {
        connecting = null;
      });
      return connecting;
    };

    /** A failed connection is dropped, so the next use connects again. */
    const drop = async () => {
      const c = client;
      client = null;
      await c?.close().catch(() => undefined);
    };

    const withClient = async <T>(signal: AbortSignal, run: (c: Client) => Promise<T>): Promise<T> => {
      const c = await connect(signal);
      try {
        return await run(c);
      } catch (err) {
        if (!signal.aborted) await drop();
        throw err;
      }
    };

    return {
      tools: (signal) =>
        withClient(signal, async (c) => {
          const out: AppTool[] = [];
          let cursor: string | undefined;
          for (let page = 0; page < MAX_TOOL_PAGES; page++) {
            const r = await c.listTools(cursor ? { cursor } : undefined, { signal, timeout: o.timeoutMs });
            for (const t of r.tools) {
              out.push({
                name: t.name,
                description: t.description,
                inputSchema: t.inputSchema as Record<string, unknown>,
                annotations: t.annotations ? { readOnlyHint: t.annotations.readOnlyHint, destructiveHint: t.annotations.destructiveHint } : undefined,
              });
            }
            cursor = r.nextCursor;
            if (!cursor) break;
          }
          return out;
        }),
      call: (tool, args, signal) =>
        withClient(signal, async (c) => {
          const r = await c.callTool({ name: tool, arguments: args }, { signal, timeout: o.timeoutMs });
          const blocks = Array.isArray(r.content) ? r.content : [];
          const texts = blocks.flatMap((b) => (b.type === 'text' && typeof b.text === 'string' ? [b.text] : []));
          return {
            isError: r.isError === true,
            texts,
            ...(texts.length === 0 && r.structuredContent !== undefined ? { structured: r.structuredContent } : {}),
            skipped: blocks.length - texts.length,
          };
        }),
      close: drop,
    };
  };
}

/** The version Astra names itself with to an app: the package's version, never the commit or the install path. */
export function astraVersion(root: string): string {
  try {
    const v = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) ? v : '0.0.0';
  } catch {
    return '0.0.0';
  }
}
