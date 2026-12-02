/**
 * MCP1: the only way Astra talks to an online app. The MCP client is handed this fetch instead
 * of the global one, so every request:
 *
 * - goes to an https address with no user name or password in it (http only in tests);
 * - connects only to public addresses: the connection's own DNS lookup is checked
 *   (web/read.ts publicLookup), so a name can't be switched to 127.x or 192.168.x between a
 *   check and the connection, and an app can't make Astra reach the router or aios-core;
 * - follows no redirects itself (the MCP client follows only same-origin ones, each through
 *   this fetch again);
 * - reads at most `maxBytes` of the answer, and gives up after `idleMs` of silence.
 */
import type { IncomingHttpHeaders } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { isPublicAddress, publicLookup } from '../web/read.js';

export class AppAddressError extends Error {}

export interface AppFetchOptions {
  maxBytes: number;
  /** Silence on a connection for this long ends it. Default 60 s. */
  idleMs?: number;
  /** Tests: a pretend DNS. */
  resolve?: (host: string) => Promise<LookupAddress[]>;
  /** Tests only: these private addresses count as public (a local test server behind a pretend name). */
  allowAddresses?: string[];
  /** Tests only: allow http:// (a local test server has no certificate). */
  allowHttp?: boolean;
}

export type AppFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** An app's address as config gives it: https, no credentials, not on this computer or the local network. */
export function checkAppAddress(raw: string, o: Pick<AppFetchOptions, 'allowAddresses' | 'allowHttp'> = {}): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new AppAddressError('that is not a web address');
  }
  if (u.protocol !== 'https:' && !(o.allowHttp && u.protocol === 'http:')) throw new AppAddressError('an app is connected only over https');
  if (u.username || u.password) throw new AppAddressError('an app address may not carry a user name or password');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublicAddress(host) && !(o.allowAddresses ?? []).includes(host)) throw new AppAddressError('that address is on this computer or the local network');
  if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) throw new AppAddressError('that address is on this computer or the local network');
  return u;
}

const NO_BODY = new Set([101, 204, 205, 304]);

function toHeaders(h: IncomingHttpHeaders): Headers {
  const out = new Headers();
  for (const [k, v] of Object.entries(h)) {
    if (v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) out.append(k, one);
  }
  return out;
}

async function bodyBytes(body: RequestInit['body'] | ArrayBuffer): Promise<Buffer | undefined> {
  if (body == null) return undefined;
  if (typeof body === 'string') return Buffer.from(body);
  return Buffer.from(await new Response(body).arrayBuffer());
}

export function createAppFetch(o: AppFetchOptions): AppFetch {
  const lookup = publicLookup(o.resolve, new Set(o.allowAddresses ?? []));
  const idleMs = o.idleMs ?? 60_000;
  return async (input, init = {}) => {
    const req = input instanceof Request ? input : undefined;
    const u = checkAppAddress(req ? req.url : String(input), o);
    const method = (init.method ?? req?.method ?? 'GET').toUpperCase();
    const headers = new Headers(req?.headers);
    for (const [k, v] of new Headers(init.headers)) headers.set(k, v);
    // Astra reads plain answers only; no cookies are kept or sent.
    headers.delete('cookie');
    headers.set('accept-encoding', 'identity');
    const body = await bodyBytes(init.body ?? (req && method !== 'GET' && method !== 'HEAD' ? await req.arrayBuffer() : undefined));
    const signal = init.signal ?? req?.signal ?? undefined;

    return new Promise<Response>((resolve, reject) => {
      let capped: Readable | undefined;
      const r = (u.protocol === 'https:' ? httpsRequest : httpRequest)(
        u,
        {
          method,
          // A fresh connection each time, so every one goes through the checked lookup.
          agent: false,
          lookup,
          headers: Object.fromEntries(headers),
          ...(signal ? { signal } : {}),
        },
        (res) => {
          const status = res.statusCode ?? 0;
          let size = 0;
          const out = new Readable({ read() {} });
          capped = out;
          res.on('data', (c: Buffer) => {
            size += c.length;
            if (size > o.maxBytes) {
              r.destroy(new AppAddressError(`the app's answer was larger than ${o.maxBytes} bytes`));
              return;
            }
            out.push(c);
          });
          res.on('end', () => out.push(null));
          res.on('error', (err) => out.destroy(err));
          const stream = NO_BODY.has(status) || method === 'HEAD' ? null : (Readable.toWeb(out) as ReadableStream<Uint8Array>);
          if (!stream) res.resume();
          resolve(new Response(stream, { status, statusText: res.statusMessage ?? '', headers: toHeaders(res.headers) }));
        },
      );
      r.setTimeout(idleMs, () => r.destroy(new AppAddressError('the app took too long to answer')));
      r.on('error', (err: NodeJS.ErrnoException) => {
        // After the answer started, the error ends its body instead.
        if (capped) return void capped.destroy(err);
        if (err instanceof AppAddressError) return reject(err);
        if (err.code === 'EPRIVATE') return reject(new AppAddressError(err.message));
        if (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN') return reject(new AppAddressError(`there is no site called ${u.hostname}, or this computer is offline`));
        reject(err);
      });
      if (body) r.end(body);
      else r.end();
    });
  };
}
