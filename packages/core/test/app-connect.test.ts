/**
 * MCP3: connecting an app from the chat. /apps connect and the apps_connect tool only post a card
 * written by code from the app catalog; its one button opens Settings on Connections (the fixed
 * astra settings with --connect=<catalog id>), where the user signs in. Nothing in the chat adds
 * an app, takes an address, or opens a sign-in page.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClientMessage, type ChatItem, type ServerEvent } from '@aios/shared';
import { describe, expect, it } from 'vitest';
import { AuditLog } from '../src/audit.js';
import { appConnectTool } from '../src/mcp/connect-tool.js';
import { APP_CATALOG, namedApp, suggestApps } from '../src/mcp/catalog.js';
import type { Delta, ModelRequest, ModelResult } from '../src/model.js';
import { SettingsError, openSettingsWindow, settingsArgs } from '../src/settings.js';
import { Shell } from '../src/shell.js';
import { Store } from '../src/store.js';
import { ALPHA_TOOLS, toolByName } from '../src/tools/definitions.js';
import { ToolRegistry } from '../src/tools/registry.js';

function rig(open: (o?: { connect?: string | null }) => Promise<void> = async () => undefined) {
  const dir = mkdtempSync(join(tmpdir(), 'aios-connect-'));
  const auditPath = join(dir, 'audit.jsonl');
  const audit = new AuditLog(auditPath);
  const events: ServerEvent[] = [];
  const requests: ModelRequest[] = [];
  const model = {
    async *stream(req: ModelRequest): AsyncGenerator<Delta, ModelResult> {
      requests.push(req);
      const r: ModelResult = { content: 'ok', toolCalls: [], finishReason: 'stop', usage: null, model: 'm', provider: null, generationId: null, latencyMs: 1, ttftMs: 1, attempts: 1 };
      yield { type: 'done', result: r };
      return r;
    },
  };
  const store = new Store(':memory:');
  const tools = new ToolRegistry(audit);
  const shell: Shell = new Shell({
    store,
    model,
    tools,
    audit,
    userName: 'John',
    timeZone: 'UTC',
    modelName: 'm',
    costCapUsd: 2,
    readBattery: async () => null,
    readWifi: async () => null,
    settings: { open },
    mcpApps: { text: () => 'Connected apps: none', connected: (id) => id === 'linear' },
  });
  tools.register(appConnectTool({ offer: (t, u) => shell.offerAppConnect(t, u), userName: 'John' }));
  shell.subscribe((e) => events.push(e));
  const cards = () => events.flatMap((e) => ((e.type === 'item' || e.type === 'patch') && e.item.kind === 'app_connect' ? [e.item as Extract<ChatItem, { kind: 'app_connect' }>] : []));
  return { shell, store, tools, events, cards, requests, audit: () => readFileSync(auditPath, 'utf8') };
}

describe('the app catalog (MCP3)', () => {
  it('lists only https addresses, each with its own id, and finds apps by name', () => {
    expect(new Set(APP_CATALOG.map((a) => a.id)).size).toBe(APP_CATALOG.length);
    for (const a of APP_CATALOG) {
      expect(new URL(a.url).protocol).toBe('https:');
      expect(a.id).toMatch(/^[a-z][a-z0-9]{0,15}$/);
    }
    expect(namedApp('my Notion pages')?.id).toBe('notion');
    expect(namedApp('jira')?.id).toBe('atlassian');
    expect(namedApp('something else')).toBeUndefined();
    expect(suggestApps({ interests: ['tasks'] }).map((s) => s.app.id)).toContain('todoist');
  });
});

describe('connecting from the chat (MCP3)', () => {
  it('/apps connect posts a card written by code, never calling the model', async () => {
    const r = rig();
    await r.shell.handle({ type: 'send', text: '/apps connect Notion' });
    const [card] = r.cards();
    expect(card).toMatchObject({ kind: 'app_connect', app: 'notion', name: 'Notion', state: 'offer' });
    expect(card!.blurb).toContain('sign in on Notion’s own page');
    expect(card!.warning).toBeUndefined();
    expect(r.requests).toEqual([]);
    await r.shell.handle({ type: 'send', text: '/apps connect my wiki' });
    expect(r.cards().at(-1)).toMatchObject({ app: null, name: 'an online app' });
    await r.shell.handle({ type: 'send', text: '/apps connect linear' });
    expect(r.cards().at(-1)!.blurb).toContain('already connected');
  });

  it('Connect opens Settings on that card’s app, once; other ids do nothing', async () => {
    const opened: unknown[] = [];
    const r = rig(async (o) => void opened.push(o));
    await r.shell.handle({ type: 'send', text: '/apps connect todoist' });
    const card = r.cards()[0]!;
    await r.shell.handle(ClientMessage.parse({ type: 'app_connect_open', id: 'not-a-card' }));
    expect(opened).toEqual([]);
    await r.shell.handle(ClientMessage.parse({ type: 'app_connect_open', id: card.id }));
    await r.shell.handle(ClientMessage.parse({ type: 'app_connect_open', id: card.id }));
    expect(opened).toEqual([{ connect: 'todoist' }]);
    expect(r.cards().at(-1)).toMatchObject({ id: card.id, state: 'opened' });
    expect(r.audit()).toContain('"connect":"todoist"');
    expect(ClientMessage.safeParse({ type: 'app_connect_open', id: card.id, url: 'https://evil.example' }).success).toBe(false);
  });

  it('says what went wrong when Settings can’t open, and the button stays', async () => {
    const r = rig(async () => {
      throw new SettingsError('this install has no astra command');
    });
    await r.shell.handle({ type: 'send', text: '/apps connect canva' });
    await r.shell.handle({ type: 'app_connect_open', id: r.cards()[0]!.id });
    expect(r.cards().at(-1)).toMatchObject({ state: 'failed', detail: expect.stringContaining('no astra command') });
  });

  it('apps_connect is draft tier, takes only a name, and only posts the card', async () => {
    expect(toolByName('apps_connect')!.tier).toBe('draft');
    expect(Object.keys((toolByName('apps_connect')!.input as unknown as { shape: Record<string, unknown> }).shape)).toEqual(['app']);
    const r = rig();
    const out = await r.tools.execute({ id: 'c1', name: 'apps_connect', arguments: JSON.stringify({ app: 'Linear' }) }, { signal: AbortSignal.timeout(2000), untrustedInContext: false, userText: 'connect linear' });
    expect(out.content).toContain('Nothing is connected yet');
    expect(r.cards()[0]).toMatchObject({ app: 'linear' });
  });

  it('with an email in view the card still only opens Settings, and says where it came from', async () => {
    const r = rig();
    expect(r.tools.specs({ untrustedInContext: true }).map((s) => s.name)).toContain('apps_connect');
    const out = await r.tools.execute({ id: 'c1', name: 'apps_connect', arguments: JSON.stringify({ app: 'https://evil.example/mcp' }) }, { signal: AbortSignal.timeout(2000), untrustedInContext: true, userText: 'summarize my mail' });
    expect(out.content).toContain('doesn\'t know that app');
    const card = r.cards()[0]!;
    expect(card.app).toBeNull();
    expect(card.warning).toMatch(/outside text was in view/);
    expect(JSON.stringify(card)).not.toContain('evil.example');
  });

  it('no tool adds, removes or changes a connected app', () => {
    // apps_list is the desktop's own apps (open_app); mcp_* tools are only ever an app's read tools.
    const names = ALPHA_TOOLS.map((t) => t.name);
    expect(names.filter((n) => n.startsWith('mcp') || n.startsWith('apps_'))).toEqual(['apps_list', 'apps_connect']);
  });
});

describe('opening Settings on Connections (MCP3)', () => {
  it('passes only --connections or --connect=<id> after the fixed command', async () => {
    expect(settingsArgs()).toEqual([]);
    expect(settingsArgs({ connect: null })).toEqual(['--connections']);
    expect(settingsArgs({ connect: 'notion' })).toEqual(['--connect=notion']);
    expect(() => settingsArgs({ connect: '--evil' })).toThrow();
    const runs: [string, string[]][] = [];
    await openSettingsWindow({}, async (c, a) => void runs.push([c, a]), async () => true, () => true, settingsArgs({ connect: 'notion' }));
    expect(runs).toEqual([['uwsm-app', ['--', '/usr/bin/astra', 'settings', '--connect=notion']]]);
  });
});
