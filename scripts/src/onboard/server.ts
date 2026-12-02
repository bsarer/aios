/**
 * R2: the setup window's server. It listens on 127.0.0.1 only, on a free port, under a random
 * path token; it answers only its own page (Host and Origin checked, JSON bodies capped), so
 * another program or web page can't drive it. Secrets go from the page to the keyring when
 * setup finishes and are never logged, stored elsewhere or sent back to the page.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { AiosConfig, SecretRef, Wallpaper as WallpaperState } from '@aios/shared';
import { type FramePickFile, type Wallpaper, WALLPAPER_MAX_BYTES, checkWallpaperBytes, framesFolder, listFramePhotos, readFramePhoto, realFolder } from '@aios/core';
import { z } from 'zod';
import {
  type FoundApps,
  MAIL_PASSWORD_REF,
  CHAT_KEY_REF,
  type MailServers,
  type ProviderPreset,
  SetupAnswers,
  SetupError,
  buildConfig,
  cleanPassword,
  serversFor,
  summarize,
} from './answers.js';
import type { CheckResult } from './checks.js';
import type { LinkState } from './signal.js';
import { ADDON_IDS, type AddonId } from '../addons.js';

export interface SetupDeps {
  page: () => Promise<string>;
  presets: Record<string, ProviderPreset>;
  readConfig: () => Promise<AiosConfig | null>;
  writeConfig: (c: AiosConfig) => Promise<void>;
  keyring: { set(ref: SecretRef, value: string): Promise<void>; get(ref: SecretRef): Promise<{ reveal(): string } | null> };
  look: () => Promise<{
    name: string;
    timezone: string;
    folders: { path: string }[];
    apps: FoundApps & { whisper: string | null; signal?: string | null };
    ollama: string[];
    screens: { name: string; width: number; height: number; focused: boolean }[];
    addons: { id: AddonId; label: string; blurb: string; installed: boolean }[];
  }>;
  /** Opens a terminal running astra addons for these; returns the terminal's name. */
  installAddons: (ids: AddonId[]) => Promise<string>;
  mx: (address: string) => Promise<string[]>;
  checkAi: (o: { preset: ProviderPreset | undefined; baseUrl: string; model: string; key: string }) => Promise<CheckResult>;
  checkMail: (o: { address: string; password: string; servers: MailServers }) => Promise<CheckResult>;
  /** Service, launcher and the desktop parts the person ticked; returns what it did, in words. */
  installDesktop: (c: AiosConfig, d: SetupAnswers['desktop']) => Promise<string[]>;
  /** SG1: linking the phone to Signal. Without it, the Signal step says linking isn't available. */
  signal?: { start(): Promise<LinkState>; readonly status: LinkState; cancel(): void };
  /** The picture behind the chat, in the config folder. Without it, the Wallpaper step says it isn't available. */
  wallpaper?: Pick<Wallpaper, 'current' | 'file' | 'set' | 'setDim' | 'remove' | 'samples' | 'useSample' | 'currentSample'>;
  /** Whether a folder the person typed for the photo frames is there. Default: looks on disk, `~` being the home folder. */
  isFolder?: (folder: string) => boolean;
  /** The photos picked for the frames (`frames.json`). Without it, the window can't choose photos. */
  framePicks?: Pick<FramePickFile, 'read' | 'write'>;
  /** Where `~` starts for the photos folder. Default: the home folder. */
  home?: string;
  /** Opens the chat and closes the setup window. */
  done: () => void;
  /** Closes the setup window without saving anything or opening the chat (the Exit button). */
  exit: () => void;
}

const MAX_BODY = 64 * 1024;
const ServerInput = z.strictObject({ host: z.string().trim().min(1).max(253).regex(/^[A-Za-z0-9.-]+$/), port: z.int().min(1).max(65_535) });
const TestAi = z.strictObject({ provider: z.string().min(1).max(40), baseUrl: z.url({ protocol: /^https$/ }).optional(), model: z.string().trim().min(1).max(200), key: z.string().trim().max(500) });
const TestMail = z.strictObject({ address: z.email(), password: z.string().max(500), imap: ServerInput.optional(), smtp: ServerInput.optional() });
const Address = z.strictObject({ address: z.email() });
const Addons = z.strictObject({ ids: z.array(z.enum(ADDON_IDS)).min(1).max(ADDON_IDS.length) });
const FramesFolder = z.strictObject({ folder: SetupAnswers.shape.frames.unwrap().shape.folder, skipScreenshots: z.boolean() });

export interface SetupServer {
  url: string;
  close(): Promise<void>;
}

export async function startSetupServer(deps: SetupDeps, opts: { token?: string; port?: number } = {}): Promise<SetupServer> {
  const token = opts.token ?? randomBytes(24).toString('base64url');
  let origin = '';
  let finished = false;
  // A picture the window sent, held here until Finish; Exit drops it with the window.
  let pickedWallpaper: Buffer | null = null;
  // The photos folder as the window last listed it, for its thumbnails and for turning ticked
  // numbers back into files at Finish. The page only ever names a photo by its number here.
  let photoList: { folder: string; skipScreenshots: boolean; root: string; version: string; rels: string[] } | null = null;

  const servers = async (address: string, imap?: MailServers['imap'], smtp?: MailServers['smtp']): Promise<MailServers | null> =>
    serversFor(address, await deps.mx(address)) ?? (imap && smtp ? { provider: 'other', imap, smtp } : null);

  const api: Record<string, (body: unknown) => Promise<unknown>> = {
    'GET state': async () => {
      const [existing, look] = await Promise.all([deps.readConfig(), deps.look()]);
      const wallpaper: WallpaperState | undefined = deps.wallpaper?.current();
      return {
        existing: summarize(existing, deps.presets),
        wallpaper: deps.wallpaper
          ? { available: true, current: wallpaper ? { ...wallpaper, sample: deps.wallpaper.currentSample() } : null, samples: deps.wallpaper.samples().map((x) => ({ id: x.id, label: x.label })) }
          : { available: false, current: null, samples: [] },
        presets: Object.entries(deps.presets).map(([id, p]) => ({ id, label: p.label, blurb: p.blurb, keyUrl: p.keyUrl, defaultModel: p.defaultModel ?? '', pictureModel: p.pictureModel ?? '', pictureCostPer1000: p.pictureCostPer1000 ?? null })),
        ...look,
      };
    },
    'POST mail-servers': async (body) => {
      const { address } = Address.parse(body);
      const s = serversFor(address, await deps.mx(address));
      return { provider: s?.provider ?? null };
    },
    'POST test-ai': async (body) => {
      const b = TestAi.parse(body);
      const preset = deps.presets[b.provider];
      const baseUrl = preset?.baseUrl ?? b.baseUrl;
      if (!baseUrl) return { ok: false, message: 'Type the address of your AI provider.', fix: 'It starts with https:// and usually ends in /v1.' };
      const key = b.key || (await deps.keyring.get(CHAT_KEY_REF))?.reveal() || '';
      if (!key) return { ok: false, message: 'Paste your API key first.' };
      return deps.checkAi({ preset, baseUrl, model: b.model, key });
    },
    'POST test-mail': async (body) => {
      const b = TestMail.parse(body);
      const s = await servers(b.address, b.imap, b.smtp);
      if (!s) return { ok: false, message: "Astra doesn't know this provider's servers.", fix: 'Type the IMAP and SMTP servers from your provider’s help pages.' };
      const existing = await deps.readConfig();
      const same = existing?.mail.address.toLowerCase() === b.address.toLowerCase();
      const password = cleanPassword(b.password, s) || (same ? (await deps.keyring.get(MAIL_PASSWORD_REF))?.reveal() : '') || '';
      if (!password) return { ok: false, message: s.provider === 'gmail' ? 'Paste the app password first.' : 'Type the password first.' };
      return deps.checkMail({ address: b.address, password, servers: s });
    },
    // SG1: the window gets the QR picture and the outcome; never the link as text.
    'POST signal-link': async () => (deps.signal ? deps.signal.start() : { state: 'failed', message: 'Linking Signal isn’t available here.' }),
    'GET signal-link': async () => deps.signal?.status ?? { state: 'idle' },
    // The photos the frames could show, as numbers with thumbnails; names stay here.
    'POST frames-photos': async (body) => {
      const { folder, skipScreenshots } = FramesFolder.parse(body);
      if (!deps.framePicks) return { ok: false, message: 'Choosing photos isn’t available here.' };
      const root = realFolder(framesFolder(folder, deps.home));
      if (!root) return { ok: false, message: `I can’t find the folder ${folder}. Type the folder your photos are in, for example ~/Pictures.` };
      const rels = listFramePhotos(root, { skipScreenshots }).map((p) => relative(root, p));
      const version = createHash('sha256').update(`${root}\0${skipScreenshots}\0${rels.join('\0')}`).digest('hex').slice(0, 12);
      photoList = { folder, skipScreenshots, root, version, rels };
      const saved = deps.framePicks.read();
      const same = saved?.folder === folder;
      const keep = new Set(same ? saved.photos : []);
      const picked = rels.flatMap((r, i) => (keep.has(r) ? [i] : []));
      return { ok: true, version, count: rels.length, picked, lost: same && saved.photos.length > 0 && picked.length === 0 };
    },
    'POST signal-cancel': async () => {
      deps.signal?.cancel();
      return { ok: true };
    },
    'POST addons': async (body) => {
      const { ids } = Addons.parse(body);
      try {
        const term = await deps.installAddons([...new Set(ids)]);
        return { ok: true, message: `A terminal opened (${term}). Type your password there when it asks. When it says Done, press Check again.` };
      } catch (err) {
        return { ok: false, message: `Couldn’t open a terminal: ${(err as Error).message}` };
      }
    },
    'POST finish': async (body) => {
      const answers = SetupAnswers.parse(body);
      // Checked before anything is written, so a missing picture never leaves a half-saved setup.
      if (answers.wallpaper.change === 'new' && deps.wallpaper && !pickedWallpaper) throw new SetupError('wallpaper', 'Pick the picture again.');
      if (answers.frames?.enabled && !(deps.isFolder ?? isFolderOnDisk)(answers.frames.folder)) throw new SetupError('wallpaper', `I can’t find the folder ${answers.frames.folder}. Type the folder your photos are in, for example ~/Pictures.`);
      if (answers.wallpaper.change === 'sample' && deps.wallpaper && !deps.wallpaper.samples().some((x) => x.id === answers.wallpaper.sample)) throw new SetupError('wallpaper', 'Pick a sample again.');
      const picks = framePicksFor(answers.frames);
      const existing = await deps.readConfig();
      const look = await deps.look();
      const s = serversFor(answers.mail.address, await deps.mx(answers.mail.address));
      const link = deps.signal?.status;
      const built = buildConfig(answers, existing, deps.presets, look.apps, s, link?.state === 'linked' ? link.number : null);
      for (const [ref, value] of built.secrets) await deps.keyring.set(ref, value);
      await deps.writeConfig(built.config);
      if (picks) deps.framePicks?.write(picks);
      const did = [
        'Saved your settings, and your keys in the keyring.',
        ...(picks ? [`The photo frames will show the ${picks.photos.length === 1 ? 'photo' : `${picks.photos.length} photos`} you picked.`] : []),
        ...saveWallpaper(answers.wallpaper),
        ...(await deps.installDesktop(built.config, answers.desktop)),
      ];
      finished = true;
      return { ok: true, did };
    },
    // Exit: nothing is saved here. Finish is the only route that writes the config or the keyring.
    'POST exit': async () => {
      setTimeout(() => deps.exit(), 50);
      return { ok: true };
    },
    'POST open': async () => {
      if (!finished && !(await deps.readConfig())) return { ok: false, message: 'Finish setup first.' };
      setTimeout(() => deps.done(), 50);
      return { ok: true };
    },
  };

  /**
   * Finish only, before anything is written: the photos ticked in this window as files in the
   * folder, or null to keep what was picked before. Throws when "only the ones I pick" has none.
   */
  function framePicksFor(f: SetupAnswers['frames']): { folder: string; photos: string[] } | null {
    if (!f?.enabled || f.pick !== 'chosen') return null;
    if (!deps.framePicks) throw new SetupError('wallpaper', 'Choosing photos isn’t available here. Pick All photos.');
    if (f.chosen) {
      const list = photoList;
      if (!list || list.version !== f.chosen.version || list.folder !== f.folder || list.skipScreenshots !== f.skipScreenshots) throw new SetupError('wallpaper', 'The photos folder changed. Press Choose photos and tick them again.');
      const photos = [...new Set(f.chosen.photos)].flatMap((i) => (list.rels[i] === undefined ? [] : [list.rels[i]!]));
      if (!photos.length) throw new SetupError('wallpaper', 'Tick at least one photo, or pick All photos.');
      return { folder: f.folder, photos };
    }
    const saved = deps.framePicks.read();
    if (!saved || saved.folder !== f.folder || !saved.photos.length) throw new SetupError('wallpaper', 'Press Choose photos and tick the ones you want, or pick All photos.');
    return null;
  }

  /** Finish only: the chat's wallpaper, as the window chose it. */
  function saveWallpaper(w: SetupAnswers['wallpaper']): string[] {
    const wp = deps.wallpaper;
    if (!wp) return [];
    if (w.change === 'remove') return wp.remove() ? ['Took the wallpaper off the chat.'] : [];
    if (w.change === 'sample') {
      const r = w.sample ? wp.useSample(w.sample, w.dim) : null;
      if (!r?.ok) throw new SetupError('wallpaper', r?.error ?? 'Pick a sample again.');
      return ['Put the sample wallpaper behind the chat.'];
    }
    if (w.change === 'new') {
      if (!pickedWallpaper) return [];
      const r = wp.set(pickedWallpaper, w.dim);
      if (!r.ok) throw new SetupError('wallpaper', r.error);
      pickedWallpaper = null;
      return ['Put your picture behind the chat.'];
    }
    const now = wp.current();
    if (now && now.dim !== w.dim) wp.setDim(w.dim);
    return [];
  }

  const server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      // Never echo a body: it may hold a key. Zod issues name fields, not values.
      const message = err instanceof SetupError ? err.message : err instanceof z.ZodError ? (err.issues[0]?.message ?? 'Check this step') : 'Something went wrong; try again.';
      const step = err instanceof SetupError ? err.step : undefined;
      send(res, err instanceof SetupError || err instanceof z.ZodError ? 400 : 500, { ok: false, message, ...(step ? { step } : {}) });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.headers.host !== origin.slice('http://'.length)) return void send(res, 421, { ok: false });
    const url = new URL(req.url ?? '/', origin);
    const [, prefix, given, ...rest] = url.pathname.split('/');
    if (prefix !== 's' || !given || !sameToken(given, token)) return void send(res, 404, { ok: false });
    const route = rest.join('/');
    if (req.method === 'GET' && route === '') return void page(res);
    // The current wallpaper, for the Wallpaper step's preview (img-src 'self').
    if (req.method === 'GET' && route === 'api/wallpaper') {
      const f = deps.wallpaper?.file();
      if (!f) return void send(res, 404, { ok: false });
      res.writeHead(200, { 'content-type': f.type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return void res.end(f.bytes);
    }
    // A sample's picture, for its card in the Wallpaper step: only a listed sample, checked by its bytes.
    const sampleRoute = /^api\/wallpaper-sample\/([a-z0-9][a-z0-9-]{0,63})$/.exec(route);
    if (req.method === 'GET' && sampleRoute) {
      const s = deps.wallpaper?.samples().find((x) => x.id === sampleRoute[1]);
      const bytes = s ? await readFile(s.path).catch(() => null) : null;
      const c = bytes && bytes.byteLength <= WALLPAPER_MAX_BYTES ? checkWallpaperBytes(bytes) : null;
      if (!bytes || !c?.ok) return void send(res, 404, { ok: false });
      res.writeHead(200, { 'content-type': c.type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return void res.end(bytes);
    }
    // A photo for the frames' picker, by its number in the window's last listing; checked like the frames' own.
    const photoRoute = /^api\/frames-photo\/(\d{1,5})$/.exec(route);
    if (req.method === 'GET' && photoRoute) {
      const list = photoList;
      const rel = list && url.searchParams.get('v') === list.version ? list.rels[Number(photoRoute[1])] : undefined;
      const f = list && rel !== undefined ? readFramePhoto(list.root, join(list.root, rel)) : null;
      if (!f) return void send(res, 404, { ok: false });
      res.writeHead(200, { 'content-type': f.type, 'cache-control': 'private, max-age=600', 'x-content-type-options': 'nosniff' });
      return void res.end(f.bytes);
    }
    // A picture picked in the window: raw bytes, checked here and kept in memory until Finish.
    if (req.method === 'POST' && route === 'api/wallpaper') {
      if (req.headers.origin !== origin) return void send(res, 403, { ok: false });
      if (req.headers['content-type'] !== 'application/octet-stream') return void send(res, 415, { ok: false });
      if (!deps.wallpaper) return void send(res, 404, { ok: false, message: 'The wallpaper isn’t available here.' });
      const bytes = await readBytes(req, WALLPAPER_MAX_BYTES);
      if (!bytes) return void send(res, 200, { ok: false, message: `That picture is too big (over ${WALLPAPER_MAX_BYTES / 1024 / 1024} MB).` });
      const c = checkWallpaperBytes(bytes);
      // A refusal is an answer for the step, like a failed key test, not an error.
      if (!c.ok) return void send(res, 200, { ok: false, message: c.error });
      pickedWallpaper = bytes;
      return void send(res, 200, { ok: true });
    }
    if (!route.startsWith('api/')) return void send(res, 404, { ok: false });
    const name = `${req.method} ${route.slice(4)}`;
    const fn = api[name];
    if (!fn) return void send(res, 404, { ok: false });
    let body: unknown = undefined;
    if (req.method === 'POST') {
      if (req.headers.origin !== origin) return void send(res, 403, { ok: false });
      if (!(req.headers['content-type'] ?? '').startsWith('application/json')) return void send(res, 415, { ok: false });
      body = await readJson(req);
    }
    send(res, 200, await fn(body));
  }

  async function page(res: ServerResponse): Promise<void> {
    const nonce = randomBytes(16).toString('base64');
    const html = (await deps.page()).replaceAll('{{NONCE}}', nonce);
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    });
    res.end(html);
  }

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;
  return {
    url: `${origin}/s/${token}/`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
}

/** The body as bytes, or null once it is over `max`. */
async function readBytes(req: IncomingMessage, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Read to the end either way, so the answer can still be sent; keep nothing past `max`.
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size <= max) chunks.push(c as Buffer);
  }
  return size > max ? null : Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new SetupError('welcome', 'That was too much to send.');
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new SetupError('welcome', 'The window sent something Astra could not read.');
  }
}

/** A folder for the photo frames: `~`, `~/…` or a full path that is a folder on this computer. */
function isFolderOnDisk(folder: string): boolean {
  const path = folder === '~' ? homedir() : folder.startsWith('~/') ? join(homedir(), folder.slice(2)) : folder;
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
