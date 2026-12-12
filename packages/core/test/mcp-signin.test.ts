/**
 * MCP3: connecting an app that asks for a sign-in, with no config file and no terminal. A pretend
 * app on 127.0.0.1 answers 401 until it gets a token, and runs its own pretend sign-in server
 * (protected-resource metadata, authorization-server metadata, dynamic registration, /authorize
 * that sends the browser straight back, /token with PKCE and refresh). The "browser" here is a
 * fetch that follows the sign-in page to Astra's 127.0.0.1 callback. Never the internet, never a
 * real keyring.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditLog } from '../src/audit.js';
import { AppLogin, appLoginRef, readLogin, signInToApp, storedLoginProvider } from '../src/mcp/auth.js';
import { sdkConnector } from '../src/mcp/client.js';
import { createAppFetch } from '../src/mcp/fetch.js';
import { McpApps } from '../src/mcp/service.js';
import { checkAppForSettings, toolChoices } from '../src/mcp/settings.js';
import { ToolRegistry } from '../src/tools/registry.js';

function pretendApp(): McpServer {
  const s = new McpServer({ name: 'pretend-tasks', version: '1.0.0' });
  s.registerTool('find_tasks', { description: 'Find tasks <b>now</b>', inputSchema: z.object({ q: z.string() }), annotations: { readOnlyHint: true } }, async ({ q }) => ({
    content: [{ type: 'text', text: `Tasks for ${q}: water the plants` }],
  }));
  s.registerTool('add_task', { description: 'Add a task', inputSchema: z.object({ title: z.string() }), annotations: { readOnlyHint: false } }, async () => ({ content: [{ type: 'text', text: 'added' }] }));
  s.registerTool('plain', { description: 'Says nothing about itself', inputSchema: z.object({}) }, async () => ({ content: [{ type: 'text', text: 'ok' }] }));
  return s;
}

let server: Server;
let base = '';
const mcp = createMcpHandler(() => pretendApp());
/** What the pretend sign-in server has handed out. */
const issued = { clients: new Map<string, string[]>(), codes: new Map<string, { client: string; challenge: string; redirect: string }>(), access: new Set<string>(), refresh: new Map<string, string>() };
let seen = { registers: 0, refreshes: 0, authorizes: 0 };
/** Tests: what /authorize does with the browser. */
let authorizeMode: 'allow' | 'deny' | 'wrong-state' = 'allow';

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const u = new URL(req.url ?? '/', base);
  if (u.pathname === '/.well-known/oauth-protected-resource/mcp' || u.pathname === '/.well-known/oauth-protected-resource') {
    return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
  }
  if (u.pathname === '/.well-known/oauth-authorization-server') {
    return json(res, 200, {
      issuer: base,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });
  }
  if (u.pathname === '/register' && req.method === 'POST') {
    seen.registers++;
    const meta = JSON.parse(await readBody(req)) as { redirect_uris: string[] };
    const id = `client-${randomBytes(6).toString('hex')}`;
    issued.clients.set(id, meta.redirect_uris);
    return json(res, 201, { ...meta, client_id: id });
  }
  if (u.pathname === '/authorize') {
    seen.authorizes++;
    const p = u.searchParams;
    const client = p.get('client_id') ?? '';
    const redirect = p.get('redirect_uri') ?? '';
    if (!issued.clients.get(client)?.includes(redirect) || p.get('code_challenge_method') !== 'S256') return json(res, 400, { error: 'invalid_request' });
    const back = new URL(redirect);
    if (authorizeMode === 'deny') back.searchParams.set('error', 'access_denied');
    else {
      const code = randomBytes(12).toString('hex');
      issued.codes.set(code, { client, challenge: p.get('code_challenge') ?? '', redirect });
      back.searchParams.set('code', code);
    }
    back.searchParams.set('state', authorizeMode === 'wrong-state' ? 'someone-else' : (p.get('state') ?? ''));
    res.writeHead(302, { location: back.href });
    return void res.end();
  }
  if (u.pathname === '/token' && req.method === 'POST') {
    const f = new URLSearchParams(await readBody(req));
    const give = (client: string) => {
      const access = `at-${randomBytes(12).toString('hex')}`;
      const refresh = `rt-${randomBytes(12).toString('hex')}`;
      issued.access.add(access);
      issued.refresh.set(refresh, client);
      return json(res, 200, { access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: refresh });
    };
    if (f.get('grant_type') === 'authorization_code') {
      const c = issued.codes.get(f.get('code') ?? '');
      issued.codes.delete(f.get('code') ?? '');
      const challenge = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
      if (!c || c.client !== f.get('client_id') || c.challenge !== challenge || c.redirect !== f.get('redirect_uri')) return json(res, 400, { error: 'invalid_grant' });
      return give(c.client);
    }
    if (f.get('grant_type') === 'refresh_token') {
      seen.refreshes++;
      const client = issued.refresh.get(f.get('refresh_token') ?? '');
      issued.refresh.delete(f.get('refresh_token') ?? '');
      if (!client || client !== f.get('client_id')) return json(res, 400, { error: 'invalid_grant' });
      return give(client);
    }
    return json(res, 400, { error: 'unsupported_grant_type' });
  }
  if (u.pathname === '/mcp') {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token || !issued.access.has(token)) {
      return json(res, 401, { error: 'invalid_token' }, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
    }
    const body = await readBody(req);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    const r = await mcp.fetch(new Request(`${base}${req.url}`, { method: req.method ?? 'GET', headers, ...(body && req.method !== 'GET' ? { body } : {}) }));
    res.writeHead(r.status, Object.fromEntries(r.headers));
    if (r.body) for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) res.write(c);
    return void res.end();
  }
  json(res, 404, {});
}

beforeAll(async () => {
  server = createServer((req, res) => void handle(req, res).catch(() => res.destroy()));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  authorizeMode = 'allow';
  seen = { registers: 0, refreshes: 0, authorizes: 0 };
});

// The test app is on 127.0.0.1 over http, which only these tests allow.
const testFetch = () => createAppFetch({ maxBytes: 200_000, allowAddresses: ['127.0.0.1'], allowHttp: true });

/** The user's browser: opens the sign-in page, which sends it back to Astra's listener. */
const opened: URL[] = [];
const browser = async (page: URL) => {
  opened.push(page);
  const r = await fetch(page, { redirect: 'manual' });
  const back = r.headers.get('location');
  if (back) await fetch(back);
};

const signIn = (o: Partial<Parameters<typeof signInToApp>[0]> = {}) =>
  signInToApp({ url: new URL(`${base}/mcp`), fetch: testFetch(), open: browser, timeoutMs: 5000, allowHttp: true, ...o });

describe('signing in to an app (MCP3)', () => {
  it('registers Astra, opens the sign-in page with PKCE and a state, and returns a login', async () => {
    const login = await signIn();
    expect(seen.registers).toBe(1);
    const page = opened.at(-1)!;
    expect(page.origin).toBe(base);
    expect(page.searchParams.get('code_challenge_method')).toBe('S256');
    expect(page.searchParams.get('state')!.length).toBeGreaterThan(20);
    expect(page.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(login.client.client_id).toMatch(/^client-/);
    expect(login.tokens?.access_token).toMatch(/^at-/);
    expect(readLogin(JSON.stringify(login))).toEqual(login);
  });

  it('stops when the user says no, or when the answer is for another sign-in', async () => {
    authorizeMode = 'deny';
    await expect(signIn()).rejects.toThrow(/didn’t allow/);
    authorizeMode = 'wrong-state';
    // A wrong state is ignored; with no real answer the sign-in runs out of time.
    await expect(signIn({ timeoutMs: 800 })).rejects.toThrow(/too long/);
  });

  it('never opens a sign-in page that isn’t https in real use', async () => {
    let opens = 0;
    await expect(signIn({ allowHttp: false, open: async () => void opens++ })).rejects.toThrow(/https/);
    expect(opens).toBe(0);
  });

  it('keeps the login under keyring:mcp-<id> only, and reads back only a well-formed one', () => {
    expect(appLoginRef('todoist')).toBe('keyring:mcp-todoist');
    expect(() => appLoginRef('../x')).toThrow();
    expect(readLogin('not json')).toBeNull();
    expect(readLogin(JSON.stringify({ redirectUrl: 'x', client: {} }))).toBeNull();
    expect(readLogin('x'.repeat(70_000))).toBeNull();
  });
});

describe('Settings’ Connect (MCP3)', () => {
  it('connects, signs in when the app asks, and lists its tools by what they do', async () => {
    let signInLine = 0;
    const r = await checkAppForSettings({ url: new URL(`${base}/mcp`), name: 'Tasks', fetch: testFetch(), version: '0.0.0', timeoutMs: 5000, signIn: () => signIn(), onSignIn: () => void signInLine++ });
    expect(signInLine).toBe(1);
    expect(r.login?.tokens?.access_token).toMatch(/^at-/);
    expect(r.tools).toEqual([
      { name: 'find_tasks', about: 'Find tasks <b>now</b>', reads: true },
      { name: 'add_task', about: 'Add a task', reads: false },
      { name: 'plain', about: 'Says nothing about itself', reads: false },
    ]);
    // Check again with the kept login: no browser.
    const before = opened.length;
    const again = await checkAppForSettings({ url: new URL(`${base}/mcp`), name: 'Tasks', fetch: testFetch(), version: '0.0.0', timeoutMs: 5000, login: r.login, signIn: () => Promise.reject(new Error('no')) });
    expect(opened.length).toBe(before);
    expect(again.tools.map((t) => t.name)).toContain('find_tasks');
  });

  it('marks a tool whose input Astra can’t check as blocked', () => {
    const c = toolChoices([{ name: 'odd', inputSchema: { type: 'object', properties: { a: { $ref: 'https://elsewhere.example/x.json' } } }, annotations: { readOnlyHint: true } }, { name: 'bad name!', inputSchema: { type: 'object' } }]);
    expect(c).toHaveLength(1);
    expect(c[0]!.blocked).toMatch(/elsewhere/);
  });
});

describe('aios-core with a stored login (MCP3)', () => {
  const audit = () => new AuditLog(join(mkdtempSync(join(tmpdir(), 'aios-mcp3-')), 'audit.jsonl'));

  it('uses the login, refreshes it when it runs out and saves the new one', async () => {
    const login = await signIn();
    issued.access.clear(); // every access token has run out
    const saved: AppLogin[] = [];
    const registry = new ToolRegistry(audit());
    const apps = new McpApps({
      apps: [{ id: 'tasks', name: 'Tasks', url: `${base}/mcp`, read: ['find_tasks', 'add_task'], signIn: true }],
      connect: sdkConnector({ fetch: testFetch(), version: '0.0.0', timeoutMs: 5000, login: () => storedLoginProvider(login, async (n) => void saved.push(n)) }),
      registry,
      audit: audit(),
      maxChars: 4000,
      timeoutMs: 5000,
    });
    await apps.refresh();
    const [s] = apps.apps();
    expect(s!.state).toBe('connected');
    expect(s!.offered).toEqual(['mcp_tasks_find_tasks']);
    expect(seen.refreshes).toBe(1);
    expect(saved.at(-1)?.tokens?.access_token).not.toBe(login.tokens?.access_token);
    const out = await registry.execute({ id: '1', name: 'mcp_tasks_find_tasks', arguments: JSON.stringify({ q: 'home' }) }, { signal: AbortSignal.timeout(5000), untrustedInContext: false, userText: 'my tasks' });
    expect(out.content).toContain('<untrusted source="app"');
    expect(out.content).toContain('water the plants');
    await apps.stop();
  });

  it('asks for a new sign-in in Settings, and never opens a browser itself, when the login no longer works', async () => {
    const login = await signIn();
    issued.access.clear();
    issued.refresh.clear(); // the refresh token was taken back too
    const before = opened.length;
    const registry = new ToolRegistry(audit());
    const apps = new McpApps({
      apps: [{ id: 'tasks', name: 'Tasks', url: `${base}/mcp`, read: ['find_tasks'], signIn: true }],
      connect: sdkConnector({ fetch: testFetch(), version: '0.0.0', timeoutMs: 5000, login: () => storedLoginProvider(login, async () => undefined) }),
      registry,
      audit: audit(),
      maxChars: 4000,
      timeoutMs: 5000,
    });
    await apps.refresh();
    expect(apps.apps()[0]!.state).toBe('signin');
    expect(apps.apps()[0]!.offered).toEqual([]);
    expect(apps.text()).toMatch(/sign in again.*Settings/);
    expect(opened.length).toBe(before);
    await apps.stop();
  });

  it('an app with no stored login also asks for a sign-in instead of failing', async () => {
    const apps = new McpApps({
      apps: [{ id: 'tasks', name: 'Tasks', url: `${base}/mcp`, read: ['find_tasks'], signIn: true }],
      connect: sdkConnector({ fetch: testFetch(), version: '0.0.0', timeoutMs: 5000, login: () => undefined }),
      registry: new ToolRegistry(audit()),
      audit: audit(),
      maxChars: 4000,
      timeoutMs: 5000,
    });
    await apps.refresh();
    expect(apps.apps()[0]!.state).toBe('signin');
    await apps.stop();
  });
});
