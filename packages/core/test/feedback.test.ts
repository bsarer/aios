/**
 * /feedback: the user's own improvement ideas, saved as JSON lines and listed back in the chat.
 * Only the user's typing adds one: there is no tool for it, and the ideas never reach the model.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ServerEvent } from '@aios/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { AuditLog } from '../src/audit.js';
import { HELP_TEXT, parseCommand } from '../src/commands.js';
import { FEEDBACK_HOLD_MS, FEEDBACK_MAX_CHARS, FeedbackLog, feedbackListText, splitPictures } from '../src/feedback.js';
import { createServer } from '../src/server.js';
import type { Delta, ModelRequest, ModelResult } from '../src/model.js';
import { Shell } from '../src/shell.js';
import { Store } from '../src/store.js';
import { ALPHA_TOOLS } from '../src/tools/definitions.js';
import { ToolRegistry } from '../src/tools/registry.js';

function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'aios-feedback-'));
  const auditPath = join(dir, 'audit.jsonl');
  const audit = new AuditLog(auditPath);
  const feedback = new FeedbackLog(join(dir, 'config', 'feedback.jsonl'));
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
  let now = new Date('2026-11-15T09:30:00Z');
  const shell = new Shell({
    store: new Store(':memory:'),
    model,
    tools: new ToolRegistry(audit),
    audit,
    userName: 'John',
    timeZone: 'UTC',
    modelName: 'm',
    costCapUsd: 2,
    readBattery: async () => null,
    readWifi: async () => null,
    feedback,
    clock: () => now,
  });
  shell.subscribe((e) => events.push(e));
  // Kept notices and passing notes (Agent.notice 'note') alike: both are lines code wrote for the user.
  const notices = () => events.flatMap((e) => (e.type === 'item' && e.item.kind === 'notice' ? [e.item.text] : e.type === 'note' ? [e.text] : []));
  const send = (text: string) => shell.handle({ type: 'send', text });
  return { shell, feedback, notices, send, requests, setNow: (d: string) => (now = new Date(d)), audit: () => readFileSync(auditPath, 'utf8') };
}

describe('/feedback parsing', () => {
  it('keeps the idea as typed and treats only a bare "list" as the list', () => {
    expect(parseCommand('/feedback  Show the weather\n on the brief ')).toEqual({ name: 'feedback', list: false, text: 'Show the weather\n on the brief' });
    expect(parseCommand('/feedback list')).toEqual({ name: 'feedback', list: true });
    expect(parseCommand('/Feedback LIST')).toEqual({ name: 'feedback', list: true });
    expect(parseCommand('/feedback list view needs dates')).toEqual({ name: 'feedback', list: false, text: 'list view needs dates' });
    expect(parseCommand('/feedback')).toEqual({ name: 'feedback', list: false, text: '' });
    expect(parseCommand('/feedback remove 3')).toEqual({ name: 'feedback_remove', n: 3 });
    expect(parseCommand('/feedback Delete #12')).toEqual({ name: 'feedback_remove', n: 12 });
    // Only a bare number removes; anything else is an idea.
    expect(parseCommand('/feedback remove the old tiles')).toEqual({ name: 'feedback', list: false, text: 'remove the old tiles' });
    expect(parseCommand('/feedback Problem: remove 3')).toEqual({ name: 'feedback', list: false, text: 'Problem: remove 3' });
    expect(HELP_TEXT).toContain('/feedback <idea>');
  });
});

describe('FeedbackLog', () => {
  it('appends one JSON line per idea, private to the user, and reads them back in order', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-feedback-'));
    const log = new FeedbackLog(join(dir, 'nested', 'feedback.jsonl'));
    expect(log.list()).toEqual([]);
    log.add('first', new Date('2026-11-14T08:00:00Z'));
    log.add('  second\nline  ', new Date('2026-11-15T08:00:00Z'));
    const raw = readFileSync(log.path, 'utf8').trim().split('\n');
    expect(raw).toHaveLength(2);
    expect(JSON.parse(raw[1] ?? '')).toEqual({ at: '2026-11-15T08:00:00.000Z', text: 'second\nline' });
    expect(statSync(log.path).mode & 0o777).toBe(0o600);
    expect(log.list().map((e) => e.text)).toEqual(['first', 'second\nline']);
  });

  it('refuses empty and oversized ideas, and skips lines broken by a hand edit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-feedback-'));
    const log = new FeedbackLog(join(dir, 'feedback.jsonl'));
    expect(log.add('   ', new Date())).toHaveProperty('error');
    expect(log.add('x'.repeat(FEEDBACK_MAX_CHARS + 1), new Date())).toHaveProperty('error');
    expect(log.list()).toEqual([]);
    writeFileSync(log.path, '{"at":"2026-11-01T00:00:00.000Z","text":"kept"}\nnot json\n{"text":"no time"}\n');
    expect(log.list()).toEqual([{ at: '2026-11-01T00:00:00.000Z', text: 'kept' }]);
  });

  it('removes one idea by its list number and keeps every other line as it was', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-feedback-'));
    const log = new FeedbackLog(join(dir, 'feedback.jsonl'));
    expect(log.remove(1)).toHaveProperty('error');
    writeFileSync(log.path, '{"at":"2026-11-01T00:00:00.000Z","text":"one"}\nnot json\n{"at":"2026-11-02T00:00:00.000Z","text":"two"}\n{"at":"2026-11-03T00:00:00.000Z","text":"three"}\n');
    expect(log.remove(0)).toHaveProperty('error');
    expect(log.remove(4)).toHaveProperty('error');
    expect(log.remove(2)).toEqual({ at: '2026-11-02T00:00:00.000Z', text: 'two' });
    expect(readFileSync(log.path, 'utf8')).toBe('{"at":"2026-11-01T00:00:00.000Z","text":"one"}\nnot json\n{"at":"2026-11-03T00:00:00.000Z","text":"three"}\n');
    expect(statSync(log.path).mode & 0o777).toBe(0o600);
    expect(log.list().map((e) => e.text)).toEqual(['one', 'three']);
  });

  it('lists ideas numbered with their date', () => {
    expect(feedbackListText([], '/f')).toContain('No ideas saved yet');
    const text = feedbackListText([{ at: '2026-11-14T08:00:00.000Z', text: 'a' }, { at: '2026-11-15T08:00:00.000Z', text: 'b' }], '/f');
    expect(text).toBe('2 ideas saved in /f:\n1. 2026-11-14  a\n2. 2026-11-15  b\nTo delete one, type /feedback remove and its number.');
  });
});

describe('/feedback in the chat', () => {
  it('saves the idea, lists it back, and never calls the model', async () => {
    const r = rig();
    await r.send('/feedback');
    expect(r.notices().at(-1)).toContain('Nothing saved yet');
    await r.send('/feedback Show the weather on the brief');
    expect(r.notices().at(-1)).toContain('#1');
    r.setNow('2026-11-16T10:00:00Z');
    await r.send('/feedback Let me snooze a to-do to next week');
    expect(r.notices().at(-1)).toContain('#2');
    await r.send('/feedback list');
    expect(r.notices().at(-1)).toContain('1. 2026-11-15  Show the weather on the brief\n2. 2026-11-16  Let me snooze a to-do to next week');
    expect(r.requests).toHaveLength(0);
    // The audit log records that an idea was saved, not its words.
    expect(r.audit()).toContain('"kind":"feedback"');
    expect(r.audit()).not.toContain('Show the weather');
  });

  it('/feedback remove deletes the numbered idea, by the user\'s typing only', async () => {
    const r = rig();
    await r.send('/feedback first idea');
    await r.send('/feedback second idea');
    await r.send('/feedback remove 1');
    expect(r.notices().at(-1)).toBe('Removed idea #1: first idea. The ones after it moved up by one.');
    expect(r.feedback.list().map((e) => e.text)).toEqual(['second idea']);
    await r.send('/feedback remove 5');
    expect(r.notices().at(-1)).toContain('no idea #5');
    expect(r.requests).toHaveLength(0);
    expect(r.audit()).toContain('"event":"remove"');
    expect(r.audit()).not.toContain('first idea');
  });

  it('has no tool, so the model and outside text cannot add an idea', () => {
    expect(ALPHA_TOOLS.some((t) => /feedback/i.test(t.name))).toBe(false);
  });
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

describe('feedback pictures', () => {
  const at = new Date('2026-12-02T03:00:00Z');
  const log = () => new FeedbackLog(join(mkdtempSync(join(tmpdir(), 'aios-feedback-')), 'config', 'feedback.jsonl'));
  const held = (l: FeedbackLog, b: Uint8Array, now = at) => {
    const r = l.hold(b, now);
    if ('error' in r) throw new Error(r.error);
    return r.id;
  };

  it('splits the card\'s marker off the words, only at the end', () => {
    const id = '0f8e2c4a-1b2c-4d5e-8f90-123456789abc';
    expect(splitPictures(`Idea: x [pictures: ${id}]`)).toEqual({ text: 'Idea: x', ids: [id] });
    expect(splitPictures(`Idea: x [pictures: ${id} ${id}]`).ids).toEqual([id]);
    expect(splitPictures(`Idea: [pictures: ${id}] then more`)).toEqual({ text: `Idea: [pictures: ${id}] then more`, ids: [] });
    expect(splitPictures('Idea: [pictures: nope]').ids).toEqual([]);
  });

  it('holds only pictures by their bytes and writes nothing until the idea is saved', () => {
    const l = log();
    expect(l.hold(SVG, at)).toHaveProperty('error');
    expect(l.hold(new Uint8Array(), at)).toHaveProperty('error');
    expect(l.hold(new Uint8Array(15 * 1024 * 1024 + 1).fill(0x89), at)).toHaveProperty('error');
    held(l, PNG);
    expect(existsSync(l.imagesDir)).toBe(false);
    expect(existsSync(l.path)).toBe(false);
  });

  it('saves held pictures with the idea, under names code makes, private to the user', () => {
    const l = log();
    const a = held(l, PNG);
    const b = held(l, JPEG);
    const r = l.add(`Problem: the brief opened twice [pictures: ${a} ${b}]`, at);
    if ('error' in r) throw new Error(r.error);
    expect(r).toEqual({ at: at.toISOString(), text: 'Problem: the brief opened twice', images: [`${a}.png`, `${b}.jpg`] });
    expect(readdirSync(l.imagesDir).sort()).toEqual([`${a}.png`, `${b}.jpg`].sort());
    expect(statSync(join(l.imagesDir, `${a}.png`)).mode & 0o777).toBe(0o600);
    expect(l.image(`${a}.png`)?.type).toBe('image/png');
    expect(Buffer.from(l.image(`${b}.jpg`)?.bytes ?? []).equals(Buffer.from(JPEG))).toBe(true);
    // A held picture is used once: the same id again finds nothing.
    expect(l.add(`again [pictures: ${a}]`, at)).toHaveProperty('error');
    expect(l.list()).toHaveLength(1);
  });

  it('refuses unknown, expired and too many pictures, saving nothing', () => {
    const l = log();
    expect(l.add('x [pictures: 0f8e2c4a-1b2c-4d5e-8f90-123456789abc]', at)).toHaveProperty('error');
    const old = held(l, PNG);
    expect(l.add(`x [pictures: ${old}]`, new Date(at.getTime() + FEEDBACK_HOLD_MS + 1))).toHaveProperty('error');
    const ids = [1, 2, 3, 4].map(() => held(l, PNG));
    expect(l.add(`x [pictures: ${ids.join(' ')}]`, at)).toHaveProperty('error');
    expect(l.list()).toEqual([]);
    expect(existsSync(l.imagesDir)).toBe(false);
  });

  it('serves only names code made, regular files whose bytes match, never a link', () => {
    const l = log();
    const id = held(l, PNG);
    l.add(`x [pictures: ${id}]`, at);
    expect(l.image('../feedback.jsonl')).toBeNull();
    expect(l.image(`${id}.jpg`)).toBeNull();
    const other = '0f8e2c4a-1b2c-4d5e-8f90-123456789abc';
    const outside = join(dirname(l.path), 'secret.png');
    writeFileSync(outside, PNG);
    symlinkSync(outside, join(l.imagesDir, `${other}.png`));
    expect(l.image(`${other}.png`)).toBeNull();
    writeFileSync(join(l.imagesDir, '1f8e2c4a-1b2c-4d5e-8f90-123456789abc.png'), SVG);
    expect(l.image('1f8e2c4a-1b2c-4d5e-8f90-123456789abc.png')).toBeNull();
  });

  it('removing an idea deletes its pictures and leaves a link\'s target alone', () => {
    const l = log();
    const id = held(l, PNG);
    l.add(`x [pictures: ${id}]`, at);
    l.add('y', at);
    expect(l.remove(1)).toHaveProperty('images');
    expect(existsSync(join(l.imagesDir, `${id}.png`))).toBe(false);
    const target = join(dirname(l.path), 'keep.png');
    writeFileSync(target, PNG);
    mkdirSync(l.imagesDir, { recursive: true });
    const linked = '2f8e2c4a-1b2c-4d5e-8f90-123456789abc.png';
    symlinkSync(target, join(l.imagesDir, linked));
    writeFileSync(l.path, `${JSON.stringify({ at: at.toISOString(), text: 'z', images: [linked] })}\n`);
    l.remove(1);
    expect(existsSync(target)).toBe(true);
  });

  it('the list counts pictures and says where they are', () => {
    const text = feedbackListText([{ at: '2026-11-14T08:00:00.000Z', text: 'a', images: ['2f8e2c4a-1b2c-4d5e-8f90-123456789abc.png', '3f8e2c4a-1b2c-4d5e-8f90-123456789abc.png'] }], '/c/feedback.jsonl');
    expect(text).toContain('1. 2026-11-14  a  (2 pictures)');
    expect(text).toContain('Pictures are in /c/feedback-images');
  });

  it('saves pictures through the chat\'s /feedback, never calling the model or logging words', async () => {
    const r = rig();
    const id = held(r.feedback, PNG);
    await r.send(`/feedback Idea: show this [pictures: ${id}]`);
    expect(r.notices().at(-1)).toContain('with its picture');
    expect(r.feedback.list()[0]?.images).toEqual([`${id}.png`]);
    expect(r.requests).toHaveLength(0);
    expect(r.audit()).toContain('"pictures":1');
    expect(r.audit()).not.toContain(id);
  });
});

describe('/feedback-image and /feedback-list', () => {
  let app: FastifyInstance | null = null;
  afterEach(async () => {
    await app?.close();
    app = null;
  });

  it('take pictures from the chat page only, and serve the list and pictures to it only', async () => {
    const r = rig();
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    app = await createServer(r.shell, { port, feedback: r.feedback });
    await app.listen({ host: '127.0.0.1', port });
    const base = `http://127.0.0.1:${port}`;
    const post = (body: Uint8Array, headers: Record<string, string> = { origin: base, 'sec-fetch-site': 'same-origin' }) =>
      fetch(`${base}/feedback-image`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...headers }, body });
    expect((await post(PNG, { origin: 'http://evil.test' })).status).toBe(403);
    expect((await post(PNG, { origin: base, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post(SVG)).status).toBe(422);
    const ok = await post(PNG);
    expect(ok.status).toBe(200);
    const { id } = (await ok.json()) as { id: string };
    // Posting alone saves nothing.
    expect(r.feedback.list()).toEqual([]);
    await r.send(`/feedback Problem: see this [pictures: ${id}]`);

    const get = (path: string, site = 'same-origin') => fetch(`${base}${path}`, { headers: { 'sec-fetch-site': site } });
    const list = await get('/feedback-list');
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ ideas: [{ n: 1, at: '2026-11-15T09:30:00.000Z', text: 'Problem: see this', images: [`${id}.png`] }] });
    expect((await get('/feedback-list', 'cross-site')).status).toBe(403);
    const pic = await get(`/feedback-image/${id}.png`);
    expect(pic.status).toBe(200);
    expect(pic.headers.get('content-type')).toBe('image/png');
    expect(pic.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await get(`/feedback-image/${id}.png`, 'cross-site')).status).toBe(403);
    for (const bad of [`/feedback-image/${id}.jpg`, '/feedback-image/..%2Ffeedback.jsonl', '/feedback-image/x.png']) expect((await get(bad)).status).toBe(404);
  });

  it('answer 404 when feedback is off', async () => {
    const r = rig();
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    app = await createServer(r.shell, { port });
    await app.listen({ host: '127.0.0.1', port });
    const base = `http://127.0.0.1:${port}`;
    expect((await fetch(`${base}/feedback-image`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', origin: base }, body: PNG })).status).toBe(404);
    expect((await fetch(`${base}/feedback-list`)).status).toBe(404);
  });
});
