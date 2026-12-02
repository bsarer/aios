/**
 * HTTP + WebSocket front of aios-core. Listens on 127.0.0.1 only, and rejects
 * requests whose Host or Origin is not this server, so web pages open in the
 * user's browser cannot drive the assistant (DNS rebinding / cross-site WebSocket).
 */
import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { ClientMessage } from '@aios/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import type { DocumentFiles } from './docs/viewer.js';
import type { AppLink } from './apps/link.js';
import type { AttachmentFiles } from './mail/attachments.js';
import type { Shell } from './shell.js';
import { type Dictation, speechBodyLimit } from './speech/dictation.js';
import type { FeedbackLog } from './feedback.js';
import type { PhotoFrames } from './frames.js';
import type { Wallpaper } from './wallpaper.js';

export interface ServerOptions {
  port: number;
  /** Built UI (packages/ui/dist). Optional so tests and `vite dev` can run without it. */
  uiDir?: string;
  /** Extra allowed origins, e.g. the Vite dev server. */
  devOrigins?: string[];
  /** Files behind attachment cards (S2). Without it, /attachments answers 404. */
  attachments?: Pick<AttachmentFiles, 'file'>;
  /** What is behind document cards (D1). Without it, /documents answers 404. */
  documents?: Pick<DocumentFiles, 'file'>;
  /** Built apps' Change buttons (S5). Without it, /app-link answers 404. */
  appLink?: Pick<AppLink, 'change' | 'status'>;
  /** V2: the chat's microphone button. Without it, /speech answers 404. */
  speech?: Pick<Dictation, 'transcribe' | 'maxSeconds'>;
  /** The picture behind the chat. Without it, /wallpaper answers 404. */
  wallpaper?: Pick<Wallpaper, 'file'>;
  /** Photo frames beside the chat. Without it, /frame answers 404. */
  frames?: Pick<PhotoFrames, 'file'>;
  /** Pictures pasted into the Feedback card, and its list. Without it, /feedback-image and /feedback-list answer 404. */
  feedback?: Pick<FeedbackLog, 'hold' | 'image' | 'list'>;
}

/** The biggest picture the Feedback card may post (the wallpaper's 15 MB, plus room). */
const FEEDBACK_IMAGE_BODY = 16 * 1024 * 1024;

/**
 * Headers for /app-link (S5). Built apps are file:// pages, whose origin is "null"; they may read
 * the answer. The body is text/plain, so the browser sends no preflight; OPTIONS answers anyway.
 */
const LINK_HEADERS = {
  'access-control-allow-origin': 'null',
  'access-control-allow-methods': 'POST',
  'access-control-allow-headers': 'content-type',
  'access-control-allow-private-network': 'true',
  vary: 'origin',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
} as const;

/**
 * Headers for every attachment response. The UI only ever fetches these (fetch() or <img>),
 * never opens them as a page; if something does navigate to one, it is a sandboxed,
 * script-less document. Other sites cannot embed or read them.
 */
const ATTACHMENT_HEADERS = {
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; sandbox",
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
} as const;

export function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
}

export async function createServer(shell: Shell, o: ServerOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const hosts = allowedHosts(o.port);
  const origins = new Set([...[...hosts].map((h) => `http://${h}`), ...(o.devOrigins ?? [])]);

  app.addHook('onRequest', async (req, reply) => {
    if (!hosts.has(req.headers.host ?? '')) return reply.code(403).send('forbidden host');
  });

  await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });

  app.get('/ws', { websocket: true }, (socket, req) => {
    if (!origins.has(req.headers.origin ?? '')) {
      socket.close(1008, 'forbidden origin');
      return;
    }
    const unsubscribe = shell.subscribe((ev) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(ev));
    });
    socket.on('message', (raw: Buffer) => {
      let data: unknown;
      try {
        data = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      const msg = ClientMessage.safeParse(data);
      if (!msg.success) return;
      void shell.handle(msg.data).catch(() => shell.agent.notice('error', 'Something went wrong. It has been logged.'));
    });
    socket.on('close', unsubscribe);
  });

  app.get('/healthz', async () => ({ ok: true }));

  app.get<{ Params: { id: string } }>('/attachments/:id', async (req, reply) => {
    reply.headers(ATTACHMENT_HEADERS);
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') return reply.code(403).type('text/plain').send('forbidden');
    if (!o.attachments || !/^att-[0-9a-f-]{36}$/.test(req.params.id)) return reply.code(404).type('text/plain').send('not found');
    let f: Awaited<ReturnType<AttachmentFiles['file']>>;
    try {
      f = await o.attachments.file(req.params.id);
    } catch {
      return reply.code(502).type('text/plain').send("I couldn't get it from your mailbox. Try again in a moment.");
    }
    if (!f) return reply.code(404).type('text/plain').send('That attachment is no longer in your mailbox.');
    if ('error' in f) return reply.code(422).type('text/plain').send(f.error);
    return reply.code(200).type(f.mime).send(f.bytes);
  });

  // D1: a Word file as a PDF WordCraft made, or a workbook's cells as JSON. Same headers as attachments.
  app.get<{ Params: { id: string } }>('/documents/:id', async (req, reply) => {
    reply.headers(ATTACHMENT_HEADERS);
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') return reply.code(403).type('text/plain').send('forbidden');
    if (!o.documents || !/^doc-[0-9a-f-]{36}$/.test(req.params.id)) return reply.code(404).type('text/plain').send('not found');
    const ac = new AbortController();
    req.raw.once('close', () => {
      if (!reply.sent) ac.abort();
    });
    const f = await o.documents.file(req.params.id, ac.signal);
    if (!f) return reply.code(404).type('text/plain').send('That document card is no longer here.');
    if ('error' in f) return reply.code(422).type('text/plain').send(f.error);
    if (f.kind === 'pdf') return reply.code(200).type('application/pdf').send(f.bytes);
    return reply.code(200).type('application/json; charset=utf-8').send(JSON.stringify(f.view));
  });

  // The chat's wallpaper: the one copied picture in the config folder, checked by its bytes. Only
  // the chat page fetches it (as a CSS background); same headers as attachments.
  app.get('/wallpaper', async (req, reply) => {
    reply.headers(ATTACHMENT_HEADERS);
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') return reply.code(403).type('text/plain').send('forbidden');
    const f = o.wallpaper?.file();
    if (!f) return reply.code(404).type('text/plain').send('not found');
    return reply.code(200).type(f.type).send(f.bytes);
  });

  // Photo frames: the page names only a frame's number and the time; code picks the photo inside
  // the folder from Settings and checks it by its bytes. Same headers as the wallpaper.
  app.get<{ Params: { slot: string }; Querystring: { t?: string } }>('/frame/:slot', async (req, reply) => {
    reply.headers(ATTACHMENT_HEADERS);
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') return reply.code(403).type('text/plain').send('forbidden');
    const slot = /^[0-2]$/.test(req.params.slot) ? Number(req.params.slot) : -1;
    const t = typeof req.query.t === 'string' && /^[0-9]{1,12}$/.test(req.query.t) ? Number(req.query.t) : -1;
    const f = slot >= 0 && t >= 0 ? o.frames?.file(slot, t) : null;
    if (!f) return reply.code(404).type('text/plain').send('not found');
    return reply.code(200).type(f.type).send(f.bytes);
  });

  // V2: a recording from the chat's microphone button, as audio/wav. Only the chat page itself may
  // post one (its Origin, and same-origin fetch metadata). The answer is the words, for the text box.
  app.addContentTypeParser('audio/wav', { parseAs: 'buffer', bodyLimit: speechBodyLimit(o.speech?.maxSeconds ?? 0) }, (_req, body, done) => done(null, body));
  app.post<{ Body: Buffer }>('/speech', async (req, reply) => {
    reply.headers({ 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }).type('application/json; charset=utf-8');
    const site = req.headers['sec-fetch-site'];
    if (!origins.has(req.headers.origin ?? '') || (site !== undefined && site !== 'same-origin')) return reply.code(403).send(JSON.stringify({ ok: false, message: 'forbidden' }));
    if (!o.speech) return reply.code(404).send(JSON.stringify({ ok: false, message: 'Voice is off. Add [models.speech] to the config to turn it on.' }));
    if (!Buffer.isBuffer(req.body)) return reply.code(415).send(JSON.stringify({ ok: false, message: 'expected audio/wav' }));
    // The response closing before it was written means the chat cancelled (Esc) or went away.
    const ac = new AbortController();
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) ac.abort();
    });
    const result = await o.speech.transcribe(new Uint8Array(req.body.buffer, req.body.byteOffset, req.body.byteLength), ac.signal);
    return reply.code(200).send(JSON.stringify(result));
  });

  // A picture pasted into the Feedback card. Only the chat page may post one (its Origin, and
  // same-origin fetch metadata); core only holds it in memory, checked by its bytes, and answers
  // its id. The user's /feedback line saves it (FeedbackLog.add); nothing here writes a file.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: FEEDBACK_IMAGE_BODY }, (_req, body, done) => done(null, body));
  app.post<{ Body: Buffer }>('/feedback-image', async (req, reply) => {
    reply.headers({ 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }).type('application/json; charset=utf-8');
    const site = req.headers['sec-fetch-site'];
    if (!origins.has(req.headers.origin ?? '') || (site !== undefined && site !== 'same-origin')) return reply.code(403).send(JSON.stringify({ ok: false, message: 'forbidden' }));
    if (!o.feedback) return reply.code(404).send(JSON.stringify({ ok: false, message: 'Feedback is off here.' }));
    if (!Buffer.isBuffer(req.body)) return reply.code(415).send(JSON.stringify({ ok: false, message: 'expected application/octet-stream' }));
    const r = o.feedback.hold(new Uint8Array(req.body.buffer, req.body.byteOffset, req.body.byteLength), new Date());
    if ('error' in r) return reply.code(422).send(JSON.stringify({ ok: false, message: r.error }));
    return reply.code(200).send(JSON.stringify({ ok: true, id: r.id }));
  });

  // The Feedback card's "See what I've saved": the user's own ideas and their pictures' names.
  app.get('/feedback-list', async (req, reply) => {
    reply.headers(ATTACHMENT_HEADERS);
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') return reply.code(403).type('text/plain').send('forbidden');
    if (!o.feedback) return reply.code(404).type('text/plain').send('not found');
    const ideas = o.feedback.list().map((e, i) => ({ n: i + 1, at: e.at, text: e.text, images: e.images ?? [] }));
    return reply.code(200).type('application/json; charset=utf-8').send(JSON.stringify({ ideas }));
  });

  // One saved feedback picture, by the name code gave it, checked by its bytes again.
  app.get<{ Params: { name: string } }>('/feedback-image/:name', async (req, reply) => {
    reply.headers(ATTACHMENT_HEADERS);
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') return reply.code(403).type('text/plain').send('forbidden');
    const f = o.feedback?.image(req.params.name);
    if (!f) return reply.code(404).type('text/plain').send('not found');
    return reply.code(200).type(f.type).send(Buffer.from(f.bytes));
  });

  // S5: a built app's Change button. Only file:// pages (origin "null") are answered, and each
  // request still needs that app's token (apps/link.ts). A change only ever posts a card.
  app.options('/app-link/:what', async (_req, reply) => reply.headers(LINK_HEADERS).code(204).send());
  app.post<{ Params: { what: string }; Body: unknown }>('/app-link/:what', { bodyLimit: 16 * 1024 }, async (req, reply) => {
    reply.headers(LINK_HEADERS).type('application/json; charset=utf-8');
    if (req.headers.origin !== 'null') return reply.code(403).send(JSON.stringify({ ok: false, message: 'forbidden' }));
    if (!o.appLink) return reply.code(404).send(JSON.stringify({ ok: false, message: 'Changing apps from inside them is off.' }));
    if (req.params.what === 'change') return reply.code(200).send(JSON.stringify(await o.appLink.change(req.body)));
    if (req.params.what === 'status') return reply.code(200).send(JSON.stringify(o.appLink.status(req.body)));
    return reply.code(404).send(JSON.stringify({ ok: false, message: 'not found' }));
  });

  if (o.uiDir && existsSync(o.uiDir)) {
    await app.register(fastifyStatic, { root: o.uiDir });
  } else {
    app.get('/', async (_req, reply) => reply.type('text/plain').send('UI not built. Run `pnpm --filter @aios/ui build`.'));
  }

  return app;
}
