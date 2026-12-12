/**
 * MCP3: signing in to an online app, so connecting one needs no config file and no terminal.
 *
 * An app that asks for a sign-in answers 401 and points to its sign-in server (MCP's
 * authorization: OAuth 2.1 with PKCE, the app's protected-resource metadata, and dynamic client
 * registration). The official client's `auth()` does the protocol; this file gives it:
 *
 * - a one-shot listener on 127.0.0.1 for the browser's return (`/callback`), with a random
 *   `state` that must come back unchanged, and the sign-in page opened in the user's browser;
 * - Astra's own checked fetch (mcp/fetch.ts) for every request it makes;
 * - a place for the login: in memory while Settings is open, then only in the keyring as
 *   `keyring:mcp-<id>` (one JSON value: the registration and the tokens), never in config, never
 *   in a log, never sent to the Settings page.
 *
 * Only the Settings window signs in (the user's click on Connect). aios-core only uses a stored
 * login and refreshes it; when the app wants a new sign-in, the app shows "Sign in again in
 * Settings" in /apps and offers nothing until then. Nothing an app or the model says starts one.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type OAuthClientProvider, type OAuthDiscoveryState, UnauthorizedError, auth } from '@modelcontextprotocol/client';
import { type SecretRef } from '@aios/shared';
import { z } from 'zod';
import type { AppFetch } from './fetch.js';

/** Where an app's login is kept. */
export function appLoginRef(id: string): SecretRef {
  if (!/^[a-z][a-z0-9]{0,15}$/.test(id)) throw new Error('internal: bad app id');
  return `keyring:mcp-${id}` as SecretRef;
}

/**
 * A login as the keyring keeps it. The registration and tokens are the sign-in server's own JSON
 * (the client's types), kept as given; only their shape is checked here.
 */
export const AppLogin = z.object({
  redirectUrl: z.string().max(200),
  client: z.looseObject({ client_id: z.string().min(1).max(2000) }),
  tokens: z.looseObject({ access_token: z.string().min(1).max(20_000), token_type: z.string().max(40) }).optional(),
});
export type AppLogin = z.infer<typeof AppLogin>;

/** The login text is at most this long (a keyring value). */
const MAX_LOGIN = 64 * 1024;

export function readLogin(text: string | null | undefined): AppLogin | null {
  if (!text || text.length > MAX_LOGIN) return null;
  try {
    const r = AppLogin.safeParse(JSON.parse(text));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** The app wants the user to sign in again (in Settings). */
export class AppSignInNeeded extends Error {
  constructor() {
    super('it asks you to sign in again');
  }
}

/** True for any error that means "sign in first": ours, the client's, or a 401 answer. */
export function isSignInError(err: unknown): boolean {
  if (err instanceof AppSignInNeeded || err instanceof UnauthorizedError) return true;
  const e = err as { status?: unknown; data?: { status?: unknown } } | null;
  return e?.status === 401 || e?.data?.status === 401;
}

const CLIENT_NAME = 'Astra';

function clientMetadata(redirectUrl: string) {
  return {
    client_name: CLIENT_NAME,
    redirect_uris: [redirectUrl],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    application_type: 'native',
  };
}

/**
 * aios-core's side: a stored login, refreshed when it runs out. A refreshed login is written back
 * through `save`. When the app needs a new sign-in, it throws AppSignInNeeded instead of opening
 * anything: only Settings signs in.
 */
export function storedLoginProvider(login: AppLogin, save: (next: AppLogin) => Promise<void>): OAuthClientProvider {
  let now: AppLogin = login;
  // Where the sign-in server was found, for this run only (the client looks it up again after a restart).
  let discovery: OAuthDiscoveryState | undefined;
  const keep = async (next: AppLogin) => {
    now = next;
    await save(next);
  };
  return {
    get redirectUrl() {
      return now.redirectUrl;
    },
    get clientMetadata() {
      return clientMetadata(now.redirectUrl) as OAuthClientProvider['clientMetadata'];
    },
    clientInformation: () => now.client as ReturnType<OAuthClientProvider['clientInformation']> & object,
    saveClientInformation: (client) => keep({ ...now, client: client as AppLogin['client'] }),
    tokens: () => now.tokens as Awaited<ReturnType<OAuthClientProvider['tokens']>>,
    saveTokens: (tokens) => keep({ ...now, tokens: tokens as AppLogin['tokens'] }),
    redirectToAuthorization: () => {
      throw new AppSignInNeeded();
    },
    saveCodeVerifier: () => undefined,
    codeVerifier: () => {
      throw new AppSignInNeeded();
    },
    saveDiscoveryState: (d) => {
      discovery = d;
    },
    discoveryState: () => discovery,
    invalidateCredentials: async (scope) => {
      if (scope === 'all' || scope === 'tokens') await keep({ ...now, tokens: undefined });
    },
  };
}

export interface SignInOptions {
  /** The app's MCP address (already checked by checkAppAddress). */
  url: URL;
  fetch: AppFetch;
  /** Opens the sign-in page in the user's browser. The address is the sign-in server's own, checked here first. */
  open: (page: URL) => Promise<void>;
  /** How long the user has to finish signing in. Default 5 minutes. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Tests only: a sign-in page on http (a local pretend server). */
  allowHttp?: boolean;
}

export class SignInError extends Error {}

const DONE_PAGE = `<!doctype html><meta charset="utf-8"><title>Astra</title><body style="font:16px system-ui;margin:3em;color:#222">`;

/**
 * The Settings window's Connect: opens the app's sign-in page and waits for the browser to come
 * back to 127.0.0.1 with a code for this sign-in's `state`, then trades it for tokens. Returns the
 * login to keep; nothing is stored here.
 */
export async function signInToApp(o: SignInOptions): Promise<AppLogin> {
  const state = randomBytes(24).toString('base64url');
  let verifier = '';
  let client: AppLogin['client'] | undefined;
  let tokens: AppLogin['tokens'];
  let opened = false;
  // SEP-2352: the sign-in server found before the browser left, checked again when it comes back.
  let discovery: OAuthDiscoveryState | undefined;

  let resolveBack: (v: { code: string; iss?: string }) => void = () => undefined;
  let rejectBack: (e: Error) => void = () => undefined;
  const back = new Promise<{ code: string; iss?: string }>((res, rej) => {
    resolveBack = res;
    rejectBack = rej;
  });
  back.catch(() => undefined);

  const listener = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'GET' || u.pathname !== '/callback') {
      res.writeHead(404).end();
      return;
    }
    const given = u.searchParams.get('state') ?? '';
    const same = given.length === state.length && timingSafeEqual(Buffer.from(given), Buffer.from(state));
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
    if (!same) {
      // Someone else's page sent the browser here; keep waiting for the real answer.
      res.end(`${DONE_PAGE}This sign-in doesn’t match the one Astra started. Go back to Astra’s settings and press Connect again.`);
      return;
    }
    const code = u.searchParams.get('code');
    if (!code || code.length > 4000) {
      res.end(`${DONE_PAGE}The sign-in didn’t finish. Go back to Astra’s settings and try again.`);
      rejectBack(new SignInError(u.searchParams.get('error') === 'access_denied' ? 'you didn’t allow it' : 'the sign-in didn’t finish'));
      return;
    }
    res.end(`${DONE_PAGE}Signed in. You can close this tab and go back to Astra’s settings.`);
    const iss = u.searchParams.get('iss');
    resolveBack({ code, ...(iss ? { iss } : {}) });
  });
  await new Promise<void>((r) => listener.listen(0, '127.0.0.1', r));
  const redirectUrl = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/callback`;

  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: clientMetadata(redirectUrl) as OAuthClientProvider['clientMetadata'],
    state: () => state,
    clientInformation: () => client as ReturnType<OAuthClientProvider['clientInformation']> & object,
    saveClientInformation: (c) => {
      client = c as AppLogin['client'];
    },
    tokens: () => tokens as Awaited<ReturnType<OAuthClientProvider['tokens']>>,
    saveTokens: (t) => {
      tokens = t as AppLogin['tokens'];
    },
    redirectToAuthorization: async (page) => {
      if (page.protocol !== 'https:' && !(o.allowHttp && page.protocol === 'http:')) throw new SignInError('its sign-in page isn’t on https');
      if (page.username || page.password) throw new SignInError('its sign-in page address carries a password');
      opened = true;
      await o.open(page);
    },
    saveCodeVerifier: (v) => {
      verifier = v;
    },
    codeVerifier: () => verifier,
    saveDiscoveryState: (d) => {
      discovery = d;
    },
    discoveryState: () => discovery,
  };

  const timer = setTimeout(() => rejectBack(new SignInError('the sign-in took too long')), o.timeoutMs ?? 5 * 60_000);
  const onAbort = () => rejectBack(new SignInError('cancelled'));
  o.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const first = await auth(provider, { serverUrl: o.url, fetchFn: o.fetch });
    if (first === 'REDIRECT') {
      if (!opened) throw new SignInError('the app didn’t give a sign-in page');
      const { code, iss } = await back;
      const r = await auth(provider, { serverUrl: o.url, fetchFn: o.fetch, authorizationCode: code, ...(iss ? { iss } : {}) });
      if (r !== 'AUTHORIZED') throw new SignInError('the sign-in didn’t finish');
    }
    if (!client || !tokens) throw new SignInError('the app gave no login');
    return AppLogin.parse({ redirectUrl, client, tokens });
  } catch (err) {
    if (err instanceof SignInError || err instanceof AppSignInNeeded) throw err;
    // The client's errors can quote the sign-in server's answer; the user gets the first line only.
    throw new SignInError(String((err as Error).message ?? err).split('\n')[0]!.slice(0, 200));
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onAbort);
    listener.close();
    listener.closeAllConnections();
  }
}
