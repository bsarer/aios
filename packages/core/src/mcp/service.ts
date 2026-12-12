/**
 * MCP1: keeps the connected apps' read tools in the registry. At start and every
 * `refreshMs` it asks each app for its tools and offers the ones the user listed (mcp/tools.ts);
 * a tool the app stops offering, or that the app now says changes things, is taken out. An app
 * that can't be reached offers nothing until it answers again. Adding, removing or changing an
 * app is only in config (Settings); there is no tool for it, and nothing an app says changes
 * which apps are connected.
 */
import type { McpAppConfig } from '@aios/shared';
import type { AuditLog } from '../audit.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { AppConnection, ConnectApp } from './client.js';
import { isSignInError } from './auth.js';
import { appText, appTools } from './tools.js';

export interface AppStatus {
  id: string;
  name: string;
  state: 'starting' | 'connected' | 'unreachable' | 'signin';
  /** Astra's names of the tools offered to the chat. */
  offered: string[];
  /** The app's names of the tools offered, for /apps. */
  reading: string[];
  refused: { tool: string; why: string }[];
  missing: string[];
  unlisted: number;
  /** Why the app couldn't be reached: the error's first line, cleaned. Shown to the user only. */
  error?: string;
  checkedAt?: number;
}

export interface McpAppsOptions {
  apps: McpAppConfig[];
  connect: ConnectApp;
  registry: Pick<ToolRegistry, 'register' | 'unregister'>;
  audit: AuditLog;
  maxChars: number;
  timeoutMs: number;
  /** How often the apps' tool lists are read again. Default 15 minutes. */
  refreshMs?: number;
  clock?: () => number;
}

export class McpApps {
  private readonly conns = new Map<string, AppConnection>();
  private readonly status = new Map<string, AppStatus>();
  private timer: NodeJS.Timeout | null = null;
  private readonly clock: () => number;

  constructor(private readonly o: McpAppsOptions) {
    this.clock = o.clock ?? Date.now;
    for (const app of o.apps) {
      this.conns.set(app.id, o.connect(app));
      this.status.set(app.id, { id: app.id, name: app.name, state: 'starting', offered: [], reading: [], refused: [], missing: [], unlisted: 0 });
    }
  }

  /** Reads every app's tools now, then again every `refreshMs`. */
  start(): Promise<void> {
    if (!this.timer && this.o.apps.length) {
      this.timer = setInterval(() => void this.refresh(), this.o.refreshMs ?? 15 * 60_000);
      this.timer.unref();
    }
    return this.refresh();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.all([...this.conns.values()].map((c) => c.close()));
  }

  async refresh(): Promise<void> {
    await Promise.all(this.o.apps.map((app) => this.refreshApp(app)));
  }

  private async refreshApp(app: McpAppConfig): Promise<void> {
    const conn = this.conns.get(app.id)!;
    const before = this.status.get(app.id)!;
    let next: AppStatus;
    try {
      const found = await conn.tools(AbortSignal.timeout(this.o.timeoutMs));
      const r = appTools(found, { app, maxChars: this.o.maxChars, call: (tool, args, signal) => conn.call(tool, args, signal) });
      for (const t of r.tools) this.o.registry.register(t);
      const offered = r.tools.map((t) => t.def.name);
      const reading = app.read.filter((n) => !r.refused.some((x) => x.tool === n) && !r.missing.includes(n));
      next = { id: app.id, name: app.name, state: 'connected', offered, reading, refused: r.refused, missing: r.missing, unlisted: r.unlisted, checkedAt: this.clock() };
    } catch (err) {
      // MCP3: an app whose login ran out offers nothing until the user signs in again in Settings.
      if (isSignInError(err)) next = { ...before, state: 'signin', offered: [], reading: [], error: 'it asks you to sign in again', checkedAt: this.clock() };
      else next = { ...before, state: 'unreachable', offered: [], reading: [], error: appText((err as Error).message.split('\n')[0] ?? 'no answer', 160), checkedAt: this.clock() };
    }
    for (const name of before.offered) if (!next.offered.includes(name)) this.o.registry.unregister(name);
    this.status.set(app.id, next);
    if (before.state !== next.state || before.offered.join() !== next.offered.join()) {
      this.o.audit.append({ kind: 'mcp', app: app.id, state: next.state, offered: next.offered, refused: next.refused.map((x) => x.tool), missing: next.missing });
    }
  }

  /** MCP3: whether config has this app (for the chat's Connect card). */
  connected(id: string): boolean {
    return this.o.apps.some((a) => a.id === id);
  }

  apps(): AppStatus[] {
    return this.o.apps.map((a) => this.status.get(a.id)!);
  }

  /** /apps: written by code from config and the status above; the app's own words never appear. */
  text(): string {
    if (!this.o.apps.length) return 'No online apps are connected. Connect one in Settings (the gear, then Connections), or type /apps connect and the app’s name, for example /apps connect notion.';
    const lines = this.apps().map((s) => {
      if (s.state === 'starting') return `- ${s.name}: connecting…`;
      if (s.state === 'signin') return `- ${s.name}: asks you to sign in again. Open Settings, then Connections, and press Connect beside it.`;
      if (s.state === 'unreachable') return `- ${s.name}: can't be reached (${s.error ?? 'no answer'}). Astra tries again every few minutes.`;
      const parts = [s.reading.length ? `reads with ${s.reading.join(', ')}` : 'nothing to read with yet'];
      for (const r of s.refused) parts.push(`${r.tool} is off: ${r.why}`);
      if (s.missing.length) parts.push(`${s.name} doesn't offer ${s.missing.join(', ')}`);
      if (s.unlisted) parts.push(`${s.unlisted} other ${s.unlisted === 1 ? 'thing it can do is' : 'things it can do are'} off`);
      return `- ${s.name}: connected; ${parts.join('; ')}.`;
    });
    return `Connected apps:\n${lines.join('\n')}\nAstra only reads from these apps for now, and treats what they send like an email. Apps are connected, changed and removed in Settings (Connections).`;
  }
}
