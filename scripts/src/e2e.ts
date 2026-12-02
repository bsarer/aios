/**
 * End-to-end check of the chat shell in a real browser, with a mock model.
 * `pnpm test:e2e [--shots <dir>]`
 *
 * Starts an in-process OpenAI-compatible mock, runs aios-core against it with a
 * throwaway config, data dir and fake keyring, then drives Chromium through the
 * acceptance checks: streaming chat, the now() tool, Esc to stop, slash commands,
 * live status values, memory cards and, with the GreenMail stack up, new-mail
 * notifications, the reply flow and opening attachments; C1: the calendar against a pretend
 * Google Calendar (fixtures/calendar.ts); D1: Word and Excel files through pretend WordCraft and
 * GridCraft tools (fixtures/documents.ts); V2: the microphone button, with Chromium's fake microphone
 * and a pretend whisper.cpp server. Never touches real accounts or keys.
 *
 * Chromium: $CHROMIUM_PATH, else `chromium` on PATH.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createNetServer, connect as netConnect } from 'node:net';
import { ImapFlow } from 'imapflow';
import { type Page, chromium } from 'playwright-core';
import { utcToLocal, zonedToUtc } from '@aios/core';
import { FAKE_CLIENT_ID, calendarFixtures, startFakeGoogleCalendar } from '../../fixtures/calendar.js';
import { makeDocFixture } from '../../fixtures/documents.js';
import { FRAME_ART } from '../../fixtures/frames.js';
import { WALLPAPER_ART } from '../../fixtures/wallpaper.js';
import { type FixtureMail, john, makePdf } from '../../fixtures/mail.js';
import { composeFixture } from './compose.js';
import { TEST_MAILBOX } from './mailbox.js';
import { type WavInfo, encodeWav, readWav } from '@aios/shared';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const shotsArg = process.argv.indexOf('--shots');
const shots = shotsArg > 0 ? process.argv[shotsArg + 1] : undefined;

// ── Mock model ───────────────────────────────────────────────────────────────

/** C1: the calendar fixtures are relative to today, in this machine's zone like the config. */
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const today = utcToLocal(Date.now(), TZ).slice(0, 10);
const calDay = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const calAt = (n: number, hhmm: string) => zonedToUtc(`${calDay(n)}T${hhmm}`, TZ).toISOString();

const chunk = (res: ServerResponse, obj: unknown) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function mockModel(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let raw = '';
  for await (const c of req) raw += c;
  const body = JSON.parse(raw) as { stream?: boolean; response_format?: unknown; messages: { role: string; content: string | null }[] };
  const last = body.messages.at(-1)!;
  const lastUser = [...body.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  if (body.response_format && /^Describe this file\./.test(last.content ?? '')) {
    // F2: the file summary worker. The description repeats the start of the file. It costs nothing
    // here, so the cost checks below don't depend on when the background index runs.
    const start = (last.content ?? '').split('Start of the file:\n')[1]?.replace(/<\/untrusted>[^]*$/, '').replace(/\s+/g, ' ').trim().slice(0, 200) ?? '';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return void res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summary: `Mock: ${start || 'a file'}`, keywords: ['mock'] }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 300, completion_tokens: 30, cost: 0 } }));
  }
  if (body.response_format) {
    // Triage: one item per wrapped message; the first is urgent, the rest low priority.
    const ids = [...(last.content ?? '').matchAll(/id="([^"]+)"/g)].map((m) => m[1]!);
    const items = ids.map((id, i) => ({ id, urgency: i === 0 ? 'high' : 'low', summary: `Mock summary ${i + 1}`, needs_reply: i === 0, suggested_action: 'read', category: 'work' }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return void res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 300, completion_tokens: 60, cost: 0.0002 } }));
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const finish = (cost: number) => {
    chunk(res, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 500, completion_tokens: 40, cost } });
    res.end('data: [DONE]\n\n');
  };

  // C1: calendar. A real model would call these from the user's words; the mock maps fixed phrases.
  const toolCall = (name: string, args: unknown) => {
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_c', function: { name, arguments: JSON.stringify(args) } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    res.end('data: [DONE]\n\n');
  };
  // A reply long enough to be worth saving to the knowledge base (short ones have no Save).
  if (last.role === 'user' && /^how do I take screenshots\??$/i.test(lastUser)) {
    chunk(res, { choices: [{ delta: { content: 'On Omarchy:\n\n- Print picks a region and copies it.\n- Shift+Print takes the whole screen.\n\nPictures are saved in ~/Pictures.' } }] });
    return void finish(0.0002);
  }
  if (last.role === 'user' && /^what'?s on tomorrow\??$/i.test(lastUser)) return toolCall('calendar_list', { from: calDay(1) });
  if (last.role === 'user' && /^move my standup to 11$/i.test(lastUser)) return toolCall('calendar_update_event', { id: 'standup1', start: `${calDay(1)}T11:00` });
  if (last.role === 'user' && /^cancel my lunch$/i.test(lastUser)) return toolCall('calendar_cancel_event', { id: 'lunch1' });
  if (last.role === 'tool' && /<untrusted source="calendar"/.test(last.content ?? '')) {
    const titles = [...(last.content ?? '').matchAll(/^Title: (.*)$/gm)].map((m) => m[1]);
    chunk(res, { choices: [{ delta: { content: `Tomorrow: ${titles.join('; ')}.` } }] });
    return finish(0.0004);
  }
  if (last.role === 'tool' && /^A card (with the change|asking to cancel)/.test(last.content ?? '')) {
    chunk(res, { choices: [{ delta: { content: 'The card is ready; nothing changes until you click it.' } }] });
    return finish(0.0004);
  }
  // Routines: "view focus time file" shows it on a card; "make focus time play rain" proposes a change.
  if (last.role === 'user' && /^view focus time file$/i.test(lastUser)) return toolCall('routine_show', { name: 'Focus time' });
  if (last.role === 'user' && /^make focus time also say rain$/i.test(lastUser)) {
    return toolCall('routine_change', { file: 'focus-time', text: '---\nname: Focus time\nsay: focus time, start focus time\n---\nTurn on Do Not Disturb and pause the music.\nThen tell me in one line that /focus rain plays rain while I work.\n' });
  }
  if (last.role === 'tool' && /^A card now shows the user/.test(last.content ?? '')) {
    chunk(res, { choices: [{ delta: { content: 'It is on the card.' } }] });
    return finish(0.0004);
  }
  // Notifications: "why was that low-priority email low?" goes through mail_recent.
  if (last.role === 'user' && /low.priority email/i.test(lastUser)) {
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_n', function: { name: 'mail_recent', arguments: '{}' } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  if (last.role === 'tool' && /from recent notifications/.test(last.content ?? '')) {
    const low = /Subject: (.*)\nReceived: .*\nPriority: low/.exec(last.content ?? '')?.[1] ?? 'none';
    chunk(res, { choices: [{ delta: { content: `The low-priority one is: ${low}` } }] });
    return finish(0.0004);
  }
  // S2: attachments. Show posts a card; read answers with a line of the attachment's text.
  const attachmentCall = last.role === 'user' ? /^(open|what does) attachment (\d+) of email (\S+)(?: say)?$/i.exec(lastUser) : null;
  if (attachmentCall) {
    const name = attachmentCall[1]!.toLowerCase() === 'open' ? 'mail_attachment_show' : 'mail_attachment_read';
    const args = JSON.stringify({ id: attachmentCall[3], attachment: Number(attachmentCall[2]) });
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name, arguments: args } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  if (last.role === 'tool' && /^A card for attachment/.test(last.content ?? '')) {
    chunk(res, { choices: [{ delta: { content: 'It is on the card; click Open.' } }] });
    return finish(0.0004);
  }
  if (last.role === 'tool' && /<untrusted source="email"[^>]*>\nAttachment: /.test(last.content ?? '')) {
    const line = (last.content ?? '').split('\n').find((l) => /Lakeside/.test(l)) ?? 'nothing I recognise';
    chunk(res, { choices: [{ delta: { content: `The attachment says: ${line}` } }] });
    return finish(0.0004);
  }
  if (last.role === 'tool' && /<untrusted source="email"/.test(last.content ?? '')) {
    const subject = /Subject: (.*)/.exec(last.content ?? '')?.[1] ?? '?';
    const replyTo = /^Draft a reply to email (\S+)$/.exec(lastUser)?.[1];
    if (replyTo) {
      const sender = /From: [^<\n]*<([^>]+)>/.exec(last.content ?? '')?.[1] ?? '';
      const args = JSON.stringify({ inReplyTo: replyTo, to: [sender], subject: `Re: ${subject}`, body: 'Thanks Sara, I will look at it today.\n\nJohn' });
      chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_d', function: { name: 'mail_create_draft', arguments: args } }] } }] });
      chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
      return void res.end('data: [DONE]\n\n');
    }
    chunk(res, { choices: [{ delta: { content: `That email is about: ${subject}` } }] });
    return finish(0.0004);
  }
  // M1: "email report.docx to x@y as <subject>" drafts with the file attached.
  const emailFile = last.role === 'user' ? /^email (\S+) to (\S+@\S+) as (.+)$/i.exec(lastUser) : null;
  if (emailFile) {
    const args = JSON.stringify({ to: [emailFile[2]], subject: emailFile[3], body: 'Here is the file.\n\nJohn', attachments: [emailFile[1]] });
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_df', function: { name: 'mail_create_draft', arguments: args } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  if (last.role === 'tool' && /has NOT been sent/.test(last.content ?? '')) {
    chunk(res, { choices: [{ delta: { content: 'The draft is ready for you to review.' } }] });
    return finish(0.0004);
  }
  const readId = last.role === 'user' ? /^(?:Read email|Draft a reply to email) (\S+)$/.exec(lastUser)?.[1] : undefined;
  if (readId) {
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_r', function: { name: 'mail_read', arguments: JSON.stringify({ id: readId }) } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  // S4: building an app ("make me a pomodoro timer" builds "Pomodoro"), and asking how it is going.
  const buildAsk = last.role === 'user' ? /^make me (an? (\w+) (?:timer|app))$/i.exec(lastUser) : null;
  const buildCall = buildAsk
    ? ['build_app', { name: buildAsk[2]![0]!.toUpperCase() + buildAsk[2]!.slice(1), request: buildAsk[1] }]
    : last.role === 'user' && /^how is my build going\?$/i.test(lastUser)
      ? ['build_status', {}]
      : null;
  if (buildCall) {
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_build', function: { name: buildCall[0], arguments: JSON.stringify(buildCall[1]) } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  if (last.role === 'tool' && /^A card in the chat now asks the user to confirm building/.test(last.content ?? '')) {
    chunk(res, { choices: [{ delta: { content: 'Click Build on the card to start.' } }] });
    return finish(0.0004);
  }
  if (last.role === 'tool' && /^App builds, newest first:/.test(last.content ?? '')) {
    chunk(res, { choices: [{ delta: { content: last.content ?? '' } }] });
    return finish(0.0004);
  }
  // D1: documents. Show the sales workbook as a card, or read the report and quote it.
  const docCall = last.role === 'user' ? (/^show my sales spreadsheet$/i.test(lastUser) ? ['doc_show', { path: 'Finance/sales.xlsx' }] : /^what does report\.docx say$/i.test(lastUser) ? ['doc_read', { path: 'report.docx' }] : null) : null;
  if (docCall) {
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_doc', function: { name: docCall[0], arguments: JSON.stringify(docCall[1]) } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  // D2: change the report; the change waits on a card.
  if (last.role === 'user' && /^move the lease date in report\.docx to 30 november$/i.test(lastUser)) {
    const args = { path: 'report.docx', changes: [{ op: 'replace', find: '15 November', replace: '30 November' }] };
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_doc_edit', function: { name: 'doc_edit', arguments: JSON.stringify(args) } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  if (last.role === 'tool' && /^A card listing the/.test(last.content ?? '')) {
    chunk(res, { choices: [{ delta: { content: 'The change is on a card; click Save as new file to keep it.' } }] });
    return finish(0.0004);
  }
  // F1: file changes wait on a card.
  const fileCall =
    last.role === 'user'
      ? /^rename shopping\.txt to groceries\.txt$/i.test(lastUser)
        ? ['file_rename', { path: 'shopping.txt', newName: 'groceries.txt' }]
        : /^write a note called packing saying passport and charger$/i.test(lastUser)
          ? ['note_create', { name: 'packing', text: 'passport\ncharger' }]
          : null
      : null;
  if (last.role === 'user' && /^find the file about the office lease$/i.test(lastUser)) {
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_search', function: { name: 'files_search', arguments: JSON.stringify({ query: 'office lease' }) } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  if (last.role === 'tool' && /^(\d+ files?|No indexed file)/.test(last.content ?? '')) {
    const hits = (last.content ?? '').split('\n').filter((l) => l.startsWith('- ')).join('\n');
    chunk(res, { choices: [{ delta: { content: hits ? `Found:\n${hits}` : 'Nothing found.' } }] });
    return finish(0.0004);
  }
  if (fileCall) {
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_file', function: { name: fileCall[0], arguments: JSON.stringify(fileCall[1]) } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  if (last.role === 'tool' && /^A card for the (rename|copy|new folder|new file) is in the chat/.test(last.content ?? '')) {
    chunk(res, { choices: [{ delta: { content: 'The change is on a card; click it to go ahead.' } }] });
    return finish(0.0004);
  }
  if (last.role === 'tool' && /^A card for the (Word|Excel) file/.test(last.content ?? '')) {
    chunk(res, { choices: [{ delta: { content: 'The card is in the chat; open it there.' } }] });
    return finish(0.0004);
  }
  if (last.role === 'tool' && /<untrusted source="document"/.test(last.content ?? '')) {
    const line = (last.content ?? '').split('\n').find((l) => /lease/.test(l)) ?? '';
    chunk(res, { choices: [{ delta: { content: `The report says: ${line}` } }] });
    return finish(0.0004);
  }
  // S3: apps. List them, or start one; then answer with one line.
  const appCall = last.role === 'user' ? (/^what apps do i have\??$/i.test(lastUser) ? ['apps_list', {}] : /^open (\w+)$/i.test(lastUser) && !/attachment/i.test(lastUser) ? ['open_app', { app: /^open (\w+)$/i.exec(lastUser)![1] }] : null) : null;
  if (appCall) {
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_app', function: { name: appCall[0], arguments: JSON.stringify(appCall[1]) } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  if (last.role === 'tool' && /^\d+ apps? installed:|^Started /.test(last.content ?? '')) {
    const text = (last.content ?? '').startsWith('Started') ? `${/^Started ([^.]+)/.exec(last.content ?? '')![1]} is open.` : (last.content ?? '');
    chunk(res, { choices: [{ delta: { content: text } }] });
    return finish(0.0004);
  }
  // S1: answer with the system tool's own result line.
  if (last.role === 'tool' && /^Volume is now|Nothing has changed yet/.test(last.content ?? '')) {
    const text = /Nothing has changed yet/.test(last.content ?? '') ? 'The Turn off button is on the card.' : (last.content ?? '');
    chunk(res, { choices: [{ delta: { content: text } }] });
    return finish(0.0004);
  }
  const systemCall = last.role === 'user' ? (/^set the volume to (\d+)$/i.exec(lastUser) ? ['volume_set', { percent: Number(/(\d+)$/.exec(lastUser)![1]) }] : /^turn off wi-?fi$/i.test(lastUser) ? ['wifi_off', {}] : null) : null;
  if (systemCall) {
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_s', function: { name: systemCall[0], arguments: JSON.stringify(systemCall[1]) } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  if (last.role === 'tool' && /card/.test(last.content ?? '')) {
    chunk(res, { choices: [{ delta: { content: 'Tap **Save** if that is right.' } }] });
    return finish(0.0004);
  }
  if (last.role === 'user' && /^remind me at 4 tomorrow to call ana$/i.test(lastUser)) {
    // T1: the model fills in the time as a local ISO time; code checks it and repeats it on the card.
    const args = JSON.stringify({ items: [{ text: 'Call Ana', remindAt: `${calDay(1)}T16:00` }] });
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_todo', function: { name: 'todo_add', arguments: args } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  if (last.role === 'user' && /remember/i.test(lastUser)) {
    const args = JSON.stringify({ fact: 'Sara prefers short emails' });
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_m', function: { name: 'memory_propose', arguments: args } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  if (last.role === 'tool') {
    // Answer using the tool result, as a real model would.
    const time = /(\d\d:\d\d)/.exec(last.content ?? '')?.[1] ?? '??:??';
    chunk(res, { choices: [{ delta: { content: `It's **${time}** right now.` } }] });
    return finish(0.0004);
  }
  if (/time/i.test(lastUser)) {
    chunk(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'now', arguments: '{}' } }] } }] });
    chunk(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 400, completion_tokens: 10, cost: 0.0003 } });
    return void res.end('data: [DONE]\n\n');
  }
  if (/essay/i.test(lastUser)) {
    // Slow stream so the test can press Esc mid-way.
    for (let i = 0; i < 200 && !res.destroyed; i++) {
      chunk(res, { choices: [{ delta: { content: `Word${i} ` } }] });
      await sleep(50);
    }
    return finish(0.001);
  }
  for (const piece of ['Hello ', 'John! ', 'This reply is ', '*streamed* ', 'token by token.']) {
    chunk(res, { choices: [{ delta: { content: piece } }] });
    await sleep(60);
  }
  finish(0.0005);
}

// ── Test mailbox ─────────────────────────────────────────────────────────────

async function mailStackUp(): Promise<boolean> {
  return new Promise((resolve) => {
    const s = netConnect(TEST_MAILBOX.imapPort, TEST_MAILBOX.host);
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });
}

async function deliverTestMail(subject: string): Promise<void> {
  const c = new ImapFlow({ host: TEST_MAILBOX.host, port: TEST_MAILBOX.imapPort, secure: false, auth: { user: TEST_MAILBOX.user, pass: TEST_MAILBOX.pass }, logger: false });
  await c.connect();
  await c.append('INBOX', `From: Sara Kaya <sara.kaya@northwind.example>\r\nTo: ${TEST_MAILBOX.user}\r\nSubject: ${subject}\r\nMessage-ID: <e2e-${Date.now()}-${Math.random().toString(36).slice(2)}@aios.test>\r\nDate: ${new Date().toUTCString()}\r\n\r\nPlease look at this today.`);
  await c.logout();
}

const PNG_2PX = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP4z8DAwPAfhP7//w8AH+4F+3uLQwgAAAAASUVORK5CYII=';

/** A message with a PDF, a picture and a text file; returns its mail id (INBOX:<uid>). */
async function deliverAttachmentMail(subject: string): Promise<string> {
  const mail: FixtureMail = {
    key: `e2e-att-${Date.now()}`,
    folder: 'INBOX',
    from: { name: 'Lena Fischer', address: 'lena@eventspace.example' },
    to: [john],
    subject,
    daysAgo: 0,
    seen: false,
    text: 'Venue list, a photo and my notes are attached.',
    attachments: [
      { filename: 'venues.pdf', contentType: 'application/pdf', content: makePdf(['Offsite venues', '1. Lakeside Lodge: 2,900 EUR']) },
      { filename: 'room.png', contentType: 'image/png', content: PNG_2PX, encoding: 'base64' },
      { filename: 'notes.txt', contentType: 'text/plain', content: 'Bring the projector.\nLunch at 12:30.' },
    ],
  };
  const { raw } = await composeFixture(mail, new Map(), new Date());
  const c = new ImapFlow({ host: TEST_MAILBOX.host, port: TEST_MAILBOX.imapPort, secure: false, auth: { user: TEST_MAILBOX.user, pass: TEST_MAILBOX.pass }, logger: false });
  await c.connect();
  try {
    await c.append('INBOX', raw);
    await c.mailboxOpen('INBOX', { readOnly: true });
    const uids = (await c.search({ subject }, { uid: true })) || [];
    return `INBOX:${uids.at(-1)}`;
  } finally {
    await c.logout();
  }
}

/** Plain-text bodies of messages in Sent whose subject contains `subject`. */
/** The whole source of each message in Sent with this subject (M1: to see attached files). */
async function sentSources(subject: string): Promise<string[]> {
  const c = new ImapFlow({ host: TEST_MAILBOX.host, port: TEST_MAILBOX.imapPort, secure: false, auth: { user: TEST_MAILBOX.user, pass: TEST_MAILBOX.pass }, logger: false });
  await c.connect();
  try {
    await c.mailboxOpen('Sent', { readOnly: true });
    const uids = (await c.search({ subject }, { uid: true })) || [];
    const out: string[] = [];
    for (const uid of uids) {
      const { content } = await c.download(String(uid), undefined, { uid: true });
      let text = '';
      for await (const part of content ?? []) text += part;
      out.push(text);
    }
    return out;
  } finally {
    await c.logout();
  }
}

async function sentMatching(subject: string): Promise<string[]> {
  const c = new ImapFlow({ host: TEST_MAILBOX.host, port: TEST_MAILBOX.imapPort, secure: false, auth: { user: TEST_MAILBOX.user, pass: TEST_MAILBOX.pass }, logger: false });
  await c.connect();
  try {
    await c.mailboxOpen('Sent', { readOnly: true });
    const uids = (await c.search({ subject }, { uid: true })) || [];
    const out: string[] = [];
    for (const uid of uids) {
      const { content } = await c.download(String(uid), '1', { uid: true });
      let text = '';
      for await (const part of content ?? []) text += part;
      out.push(text);
    }
    return out;
  } finally {
    await c.logout();
  }
}

// ── Harness ──────────────────────────────────────────────────────────────────

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}

async function shot(page: Page, name: string): Promise<void> {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
}

async function waitFor(fn: () => Promise<boolean>, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(100);
  }
  return false;
}

async function main(): Promise<void> {
  if (shots) mkdirSync(shots, { recursive: true });
  // S4: a built app trying the network would hit /probe; its policy must stop it first.
  let probeHits = 0;
  // V2: the pretend whisper.cpp server keeps the format of each recording it was sent.
  const heard: (WavInfo | null)[] = [];
  const mock = createServer((req, res) => {
    if (req.url === '/inference' && req.method === 'POST') {
      void (async () => {
        const parts: Buffer[] = [];
        for await (const c of req) parts.push(c as Buffer);
        const body = Buffer.concat(parts);
        const at = body.indexOf('RIFF');
        heard.push(at < 0 ? null : readWav(new Uint8Array(body.subarray(at))));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ text: ' Remind me to buy milk tomorrow.\n' }));
      })();
      return;
    }
    if (req.url?.startsWith('/probe')) {
      probeHits++;
      res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/plain' });
      return void res.end('reached');
    }
    void mockModel(req, res);
  });
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', r));
  const mockPort = (mock.address() as AddressInfo).port;

  const tmp = mkdtempSync(join(tmpdir(), 'aios-e2e-'));
  const bin = join(tmp, 'bin');
  mkdirSync(bin);
  // Fake keyring: the GreenMail test password for the mail account, a dummy key for the model.
  // C1: the pretend Google Calendar, and its refresh token in the fake keyring.
  const gcal = await startFakeGoogleCalendar(calendarFixtures(calAt, calDay));
  writeFileSync(
    join(bin, 'secret-tool'),
    '#!/bin/sh\n[ "$1" = lookup ] || exit 1\n[ "$5" = mail ] && printf test-only-password && exit 0\n[ "$5" = calendar-google ] && printf test-only-refresh-token && exit 0\nprintf test-key\n',
  );
  chmodSync(join(bin, 'secret-tool'), 0o755);
  // Fake Omarchy commands for the system controls (S1), keeping their state in files.
  const state = join(tmp, 'system-state');
  mkdirSync(state);
  writeFileSync(join(state, 'volume'), '55\n');
  writeFileSync(join(state, 'radio'), 'enabled\n');
  const fakes: Record<string, string> = {
    'omarchy-audio-output-sink': 'echo alsa_output.speakers',
    pactl: [
      'case "$1" in',
      '  get-sink-volume) echo "Volume: front-left: 1 /  $(cat "$S/volume")% / 0 dB" ;;',
      '  get-sink-mute) echo "Mute: no" ;;',
      '  get-default-sink) echo alsa_output.speakers ;;',
      `  -f) echo '[{"index":50,"name":"alsa_output.speakers","description":"Speakers"}]' ;;`,
      '  *) exit 1 ;;',
      'esac',
    ].join('\n'),
    'omarchy-audio-output-volume': 'v=$(cat "$S/volume")\ncase "$1" in +*) v=$((v + ${1#+})) ;; -*) v=$((v - ${1#-})) ;; *) exit 1 ;; esac\necho $v > "$S/volume"',
    nmcli: [
      'case "$*" in',
      '  "radio wifi") cat "$S/radio" ;;',
      '  "radio wifi off") echo disabled > "$S/radio" ;;',
      '  "radio wifi on") echo enabled > "$S/radio" ;;',
      '  *ACTIVE,SSID*) grep -q enabled "$S/radio" && echo "yes:Home" ;;',
      'esac',
      'exit 0',
    ].join('\n'),
  };
  // S3/S7: a pretend Hyprland. hyprctl reports the windows in $S/clients (at first one fullscreen
  // chat window on workspace 1) and one 1920x1200 monitor with a 26 px bar, and records every
  // dispatch; gtk-launch records the app it was asked to start.
  const CHAT_CLIENT = '{"address":"0xc4a7","class":"org.aios.home","floating":false,"pinned":false,"fullscreen":2,"monitor":0,"workspace":{"id":1,"name":"1"}}';
  writeFileSync(join(state, 'clients'), `[${CHAT_CLIENT}]`);
  writeFileSync(join(state, 'dispatches'), '');
  writeFileSync(join(state, 'launched'), '');
  fakes.hyprctl = [
    'case "$1 $2" in',
      '  "-j clients") cat "$S/clients" ;;',
    `  "-j monitors") echo '[{"id":0,"name":"eDP-1","width":1920,"height":1200,"x":0,"y":0,"scale":1,"transform":0,"focused":true,"reserved":[0,26,0,0],"activeWorkspace":{"id":1,"name":"1"}}]' ;;`,
    '  dispatch*) printf "%s\\n" "$2" >> "$S/dispatches"; echo ok ;;',
    '  *) exit 1 ;;',
    'esac',
  ].join('\n');
  fakes['uwsm-app'] = '[ "$1" = -- ] && shift\nexec "$@"';
  fakes['gtk-launch'] = 'echo "$1" >> "$S/launched"';
  // S4: a pretend Claude Code, signed in with a plan. It notes how it was run, says it is writing
  // index.html, waits for the test to let it go on ($S/claude-go), and writes an app that tries
  // the network. $S/claude-mode makes it hang until stopped (stop) or hit its cap (fail).
  fakes.claude = [
    `if [ "$1" = auth ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0; fi`,
    'pwd > "$S/claude-cwd"',
    'printf "%s\\n" "$@" > "$S/claude-args"',
    'cat > "$S/claude-stdin"',
    'mode=$(cat "$S/claude-mode" 2>/dev/null)',
    `if [ "$mode" = fail ]; then echo '{"type":"result","subtype":"error_max_budget_usd","is_error":true,"result":"","total_cost_usd":1.02}'; exit 1; fi`,
    `echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Write","input":{"file_path":"index.html"}}]}}'`,
    'if [ "$mode" = stop ]; then sleep 60; exit 0; fi',
    'i=0; while [ ! -f "$S/claude-go" ] && [ $i -lt 150 ]; do sleep 0.2; i=$((i+1)); done',
    `printf '%s' '<!doctype html><html><head><title>Pomodoro</title></head><body><p id="local">waiting</p><p id="net">waiting</p><script src="app.js"></script></body></html>' > index.html`,
    `printf '%s' "document.getElementById('local').textContent = 'local script ran'; fetch('http://127.0.0.1:${mockPort}/probe').then(() => { document.getElementById('net').textContent = 'reached' }, () => { document.getElementById('net').textContent = 'blocked' });" > app.js`,
    `echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t2","name":"Edit","input":{"file_path":"app.js"}}]}}'`,
    `echo '{"type":"result","subtype":"success","is_error":false,"result":"A 25-minute focus timer.","total_cost_usd":0.31}'`,
  ].join('\n');
  fakes.chromium = 'exit 0';
  fakes['notify-send'] = 'printf "%s|" "$@" >> "$S/notified"; echo >> "$S/notified"';
  const apps = join(tmp, 'data', 'applications');
  mkdirSync(apps, { recursive: true });
  writeFileSync(join(apps, 'firefox.desktop'), '[Desktop Entry]\nType=Application\nName=Firefox\nComment=Browse the web\nExec=firefox %u\nCategories=Network;WebBrowser;\n');
  writeFileSync(join(apps, 'btop.desktop'), '[Desktop Entry]\nType=Application\nName=btop\nComment=Resource monitor\nExec=btop\nTerminal=true\n');
  writeFileSync(join(apps, 'hidden.desktop'), '[Desktop Entry]\nType=Application\nName=Hidden helper\nExec=helper\nNoDisplay=true\n');
  const hyprDir = join(tmp, 'run', 'hypr', 'e2e');
  mkdirSync(hyprDir, { recursive: true });
  const hyprSockets = new Set<import('node:net').Socket>();
  const hyprEvents = createNetServer((sock) => {
    hyprSockets.add(sock);
    sock.on('close', () => hyprSockets.delete(sock));
  });
  await new Promise<void>((r) => hyprEvents.listen(join(hyprDir, '.socket2.sock'), r));
  const hyprEmit = (line: string) => {
    for (const sock of hyprSockets) sock.write(`${line}\n`);
  };
  const dispatches = () => readFileSync(join(state, 'dispatches'), 'utf8').trim().split('\n').filter(Boolean);
  for (const [name, body] of Object.entries(fakes)) {
    writeFileSync(join(bin, name), `#!/bin/sh\nS="${state}"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const fakeState = (name: string) => readFileSync(join(state, name), 'utf8').trim();
  const port = 17_000 + Math.floor(Math.random() * 1000);
  // D1: fixture documents and pretend WordCraft/GridCraft tools.
  const docs = makeDocFixture();
  // D3: pretend WordCraft and GridCraft apps that only note the file they were given.
  const appsOpened = join(tmp, 'apps-opened.txt');
  for (const name of ['pretend-wordcraft', 'pretend-gridcraft']) {
    writeFileSync(join(tmp, name), `#!/bin/sh\nprintf '%s %s\\n' "${name}" "$1" >> "${appsOpened}"\n`);
    chmodSync(join(tmp, name), 0o755);
  }
  // L1: an old, big-enough download for the morning tidy-up. The review only runs from /checkup here,
  // and the resource monitor is off so the test machine's own numbers can't post alerts.
  const downloads = join(tmp, 'Downloads');
  mkdirSync(downloads);
  const oldIso = join(downloads, 'old-installer.iso');
  writeFileSync(oldIso, Buffer.alloc(2 * 1024 * 1024));
  const longAgo = Date.now() / 1000 - 200 * 86_400;
  utimesSync(oldIso, longAgo, longAgo);
  mkdirSync(join(tmp, 'config', 'aios'), { recursive: true });
  const role = `baseUrl = "http://127.0.0.1:${mockPort}/v1"\nmodel = "mock/model"\napiKeyRef = "keyring:model-chat"\n`;
  writeFileSync(
    join(tmp, 'config', 'aios', 'config.toml'),
    `[user]\nname = "John"\ntimezone = "${Intl.DateTimeFormat().resolvedOptions().timeZone}"\n` +
      `[models.chat]\n${role}[models.triage]\n${role}[models.nightly]\n${role}` +
      `[mail]\naddress = "john@aios.test"\nusername = "john@aios.test"\npasswordRef = "keyring:mail"\nbatchWindowSeconds = 2\n` +
      `imap = { host = "127.0.0.1", port = 3143, tls = false }\nsmtp = { host = "127.0.0.1", port = 3025, tls = false }\n` +
      `[calendar]\nclientId = "${FAKE_CLIENT_ID}"\napiBaseUrl = "${gcal.apiBaseUrl}"\ntokenUrl = "${gcal.tokenUrl}"\n` +
      `[docs]\nroots = ["${docs.documents}"]\nwordCli = "${docs.wordCli}"\nsheetCli = "${docs.sheetCli}"\nwordApp = "${join(tmp, 'pretend-wordcraft')}"\nsheetApp = "${join(tmp, 'pretend-gridcraft')}"\n` +
      `[files]\nroots = ["${docs.documents}", "${downloads}"]\n` +
      `[assistant.monitor]\nenabled = false\n[assistant.review]\nenabled = false\nminFileMb = 1\n` +
      // T2: the brief is due from midnight here, so it comes at boot whatever time the test runs.
      `[brief]\nafter = "00:00"\n` +
      `[models.speech]\nbaseUrl = "http://127.0.0.1:${mockPort}"\nmaxSeconds = 10\n` +
      `[ui]\nport = ${port}\nkiosk = false\n` +
      // Photo frames beside the chat, from photos drawn below before the page first connects.
      `[frames]\nenabled = true\nfolder = "~/Pictures/Frames"\ncount = 2\n`,
  );

  let coreLog = '';
  let core: ChildProcess | undefined;
  // Own process group, so stopping it also stops the tsx/node children pnpm starts.
  const stopCore = async () => {
    if (!core?.pid || core.exitCode !== null) return;
    const exited = new Promise((r) => core!.once('exit', r));
    process.kill(-core.pid, 'SIGTERM');
    await exited;
  };
  const startCore = async () => {
    const started = coreLog.length;
    core = spawn('pnpm', ['--silent', '--filter', '@aios/core', 'start'], {
      cwd: root,
      detached: true,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        XDG_CONFIG_HOME: join(tmp, 'config'),
        XDG_DATA_HOME: join(tmp, 'data'),
        XDG_DATA_DIRS: join(tmp, 'share'),
        XDG_RUNTIME_DIR: join(tmp, 'run'),
        HYPRLAND_INSTANCE_SIGNATURE: 'e2e',
        XDG_CURRENT_DESKTOP: 'Hyprland',
        HOME: tmp,
        NO_PROXY: '127.0.0.1,localhost',
        no_proxy: '127.0.0.1,localhost',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    core.stdout?.on('data', (d) => (coreLog += d));
    core.stderr?.on('data', (d) => (coreLog += d));
    const up = await waitFor(async () => coreLog.slice(started).includes('listening'), 20_000);
    if (!up) throw new Error(`aios-core did not start:\n${coreLog}`);
  };
  await startCore();
  process.on('exit', () => {
    if (core?.pid && core.exitCode === null) process.kill(-core.pid, 'SIGTERM');
  });
  // V2: Chromium's fake microphone, allowed for the chat page only, playing 3 s of tone then 1 s of quiet, looped.
  const fakeMic = join(tmp, 'fake-mic.wav');
  writeFileSync(fakeMic, encodeWav(Float32Array.from({ length: 4 * 48_000 }, (_, i) => (i < 3 * 48_000 ? 0.3 * Math.sin((2 * Math.PI * 220 * i) / 48_000) : 0)), 48_000));
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? 'chromium', args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${fakeMic}`] });
  try {
    mkdirSync(join(tmp, 'Pictures', 'Frames'), { recursive: true });
    const draw = await browser.newPage({ viewport: { width: 480, height: 600 } });
    for (const a of FRAME_ART) {
      await draw.setContent(a.html);
      writeFileSync(join(tmp, 'Pictures', 'Frames', a.name), await draw.screenshot({ type: 'png' }));
    }
    await draw.close();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.context().grantPermissions(['microphone'], { origin: `http://127.0.0.1:${port}` });
    // Newer Chromium returns a Promise from scrollIntoView(); mimic it so effects that leak the return value fail here.
    await page.addInitScript(`{
      const orig = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (...args) { orig.apply(this, args); return Promise.resolve(); };
    }`);
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/`);
    const chat = page.getByTestId('chat');
    const input = page.getByTestId('input');
    const agentState = page.getByTestId('agent-state');
    const lastAssistant = () => page.locator('[data-kind="assistant"]').last();

    // 1. Boot: greeting and live status.
    check('greeting on boot', await waitFor(async () => /(Hello|Morning|Afternoon|Evening), John/.test(await chat.innerText())));
    // The strip may not have ticked yet when the minute turns, so the minute before also counts.
    const hhmm = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const shownClock = await page.getByTestId('clock').innerText();
    check('status strip shows the current time', [hhmm(Date.now()), hhmm(Date.now() - 60_000)].includes(shownClock), shownClock);
    check('agent idle at start', (await agentState.innerText()).toLowerCase().includes('idle'));
    const costBefore = await page.getByTestId('cost').innerText();
    await shot(page, '1-boot');

    // Photo frames: two small photos left of the chat, each loaded from /frame by its number only.
    const frameImgs = page.locator('[data-testid="photo-frame"] img');
    check('two photo frames stand beside the chat', await waitFor(async () => (await page.getByTestId('photo-frame').count()) === 2));
    const frameSrc = await frameImgs.first().getAttribute('src');
    check('a frame names only its number and the time', /^\/frame\/0\?t=\d+&v=[0-9a-f]{12}$/.test(frameSrc ?? ''), frameSrc ?? '');
    check('the frames load their photos', await waitFor(async () => (await frameImgs.evaluateAll((els) => els.every((e) => (e as unknown as { complete: boolean; naturalWidth: number }).complete && (e as unknown as { naturalWidth: number }).naturalWidth > 0))) === true));
    const frameBox = await page.getByTestId('photo-frame').first().boundingBox();
    const chatBox = await page.locator('[data-testid="chat"] > div').boundingBox();
    check('the frames stay out of the conversation', frameBox !== null && chatBox !== null && frameBox.x + frameBox.width < chatBox.x, JSON.stringify({ frameBox, chatBox }));
    // Each photo fades in over a couple of seconds.
    if (shots) await sleep(3000);
    await shot(page, 'photo-frames');

    // 2. Streaming chat.
    await input.fill('hello');
    await input.press('Enter');
    check('reply streams in', await waitFor(async () => (await lastAssistant().getAttribute('data-streaming')) === 'true'));
    check('reply completes', await waitFor(async () => (await lastAssistant().innerText()).includes('token by token') && (await lastAssistant().getAttribute('data-streaming')) === null));
    check('markdown renders', (await lastAssistant().locator('em').count()) === 1);
    check('cost in status strip updates', await waitFor(async () => (await page.getByTestId('cost').innerText()) !== costBefore), `${costBefore} → ${await page.getByTestId('cost').innerText()}`);
    await shot(page, '2-chat');


    // 3. now() tool round trip.
    await input.fill('what time is it?');
    await input.press('Enter');
    check('tool status line appears', await waitFor(async () => (await page.locator('[data-kind="tool"]').last().innerText()).includes('Checking the time')));
    check('answer uses the tool result', await waitFor(async () => /It's \d\d:\d\d right now/.test(await lastAssistant().innerText())));
    await shot(page, '3-tool');

    // 4. Esc stops generation.
    await input.fill('write a long essay');
    await input.press('Enter');
    check('agent shows working while streaming', await waitFor(async () => (await agentState.innerText()).toLowerCase().includes('working')));
    await sleep(500);
    await page.keyboard.press('Escape');
    check('Esc stops the reply', await waitFor(async () => (await lastAssistant().innerText()).includes('Stopped')));
    const words = ((await lastAssistant().innerText()).match(/Word\d+/g) ?? []).length;
    check('partial text kept, stream cut short', words > 0 && words < 200, `${words} words`);
    check('agent back to idle', await waitFor(async () => (await agentState.innerText()).toLowerCase().includes('idle')));
    await shot(page, '4-stopped');

    // 5. Slash commands.
    await input.fill('/pause');
    await input.press('Enter');
    check('/pause shows paused in status strip', await waitFor(async () => (await agentState.innerText()).toLowerCase().includes('paused')));
    await input.fill('/cost');
    await input.press('Enter');
    check('/cost reports spend', await waitFor(async () => /Today: \$0\.\d{4} across \d+ model calls/.test(await page.locator('[data-kind="notice"]').last().innerText())));
    // U1: a checkout isn't a package, so /update says how to update instead of offering a button.
    await input.fill('/update');
    await input.press('Enter');
    check('/update explains why it can’t update a checkout, with no Update button', await waitFor(async () => (await page.locator('[data-kind="update"][data-state="unavailable"]').count()) === 1 && (await page.locator('[data-testid="update-start"]').count()) === 0));
    await shot(page, '5-commands');
    await input.fill('/resume');
    await input.press('Enter');
    check('/resume returns to idle', await waitFor(async () => (await agentState.innerText()).toLowerCase().includes('idle')));

    // 6. History survives a reload.
    await page.reload();
    check('history restored after reload', await waitFor(async () => (await chat.innerText()).includes('token by token')));

    // 7. Memory: a card, nothing saved until Save, and the fact survives a restart.
    await input.fill('Please remember that Sara prefers short emails');
    await input.press('Enter');
    const card = page.locator('[data-kind="memory"]').last();
    check('remember shows a Save/Skip card', await waitFor(async () => (await card.getAttribute('data-state')) === 'pending'));
    await input.fill('/memory');
    await input.press('Enter');
    check('nothing saved before the click', await waitFor(async () => /Facts[^]*None yet/.test(await page.locator('[data-kind="notice"]').last().innerText())));
    await shot(page, '6-memory-card');
    await card.getByTestId('memory-save').click();
    check('Save marks the card saved', await waitFor(async () => (await card.getAttribute('data-state')) === 'saved'));
    await stopCore();
    await startCore();
    await page.reload();
    await waitFor(async () => (await agentState.innerText()).toLowerCase().includes('idle'));
    await input.fill('/memory');
    await input.press('Enter');
    check('fact persists across a restart', await waitFor(async () => (await page.locator('[data-kind="notice"]').last().innerText()).includes('- Sara prefers short emails')));
    await shot(page, '7-memory-after-restart');

    // S1. System controls: a small change runs straight away; Wi-Fi off waits for a click.
    await input.fill('set the volume to 30');
    await input.press('Enter');
    check('"set the volume to 30" changes the volume', await waitFor(async () => (await lastAssistant().innerText()).includes('Volume is now 30% (was 55%)')));
    check('the volume really is 30', fakeState('volume') === '30', fakeState('volume'));
    await input.fill('turn off wifi');
    await input.press('Enter');
    const wifiCard = page.locator('[data-kind="action"]').last();
    check('"turn off wifi" shows a card instead', await waitFor(async () => (await wifiCard.getAttribute('data-state')) === 'pending'));
    check('Wi-Fi still on before the click', fakeState('radio') === 'enabled');
    await shot(page, 's1-wifi-card');
    await wifiCard.getByTestId('action-cancel').click();
    check('Cancel marks the card cancelled', await waitFor(async () => (await wifiCard.getAttribute('data-state')) === 'cancelled'));
    check('Cancel leaves Wi-Fi on', fakeState('radio') === 'enabled');
    await input.fill('turn off wifi');
    await input.press('Enter');
    const wifiCard2 = page.locator('[data-kind="action"]').last();
    check('a second card appears', await waitFor(async () => (await page.locator('[data-kind="action"]').count()) === 2 && (await wifiCard2.getAttribute('data-state')) === 'pending'));
    await wifiCard2.getByTestId('action-confirm').click();
    check('Turn off runs it', await waitFor(async () => (await wifiCard2.getAttribute('data-state')) === 'done'));
    check('Wi-Fi is off', fakeState('radio') === 'disabled');
    check('status strip shows Wi-Fi off', await waitFor(async () => (await page.getByTestId('status').innerText()).includes('Wi-Fi off')));
    await shot(page, 's1-wifi-off');

    // C1: calendar. Reading answers straight away; a change is a card until the click.
    const calWrites = () => gcal.requests.filter((r) => r.path.includes('/events') && r.method !== 'GET');
    await input.fill("what's on tomorrow?");
    await input.press('Enter');
    check('"what\'s on tomorrow" lists the events', await waitFor(async () => /Tomorrow: Team standup; Lunch with Sara; Design review/.test(await lastAssistant().innerText())));
    await input.fill('move my standup to 11');
    await input.press('Enter');
    const moveCard = page.locator('[data-kind="event"]').last();
    check('"move my standup" shows a calendar card', await waitFor(async () => (await moveCard.getAttribute('data-state')) === 'pending'));
    check('the card shows the old and new time', /10:00–10:15/.test(await moveCard.getByTestId('event-before').innerText()) && /11:00–11:15/.test(await moveCard.getByTestId('event-when').innerText()));
    check('the card names who gets an update', (await moveCard.getByTestId('event-attendees').innerText()).includes('ana@aios.test'));
    check('nothing reached the calendar before the click', calWrites().length === 0, JSON.stringify(calWrites()));
    await shot(page, 'c1-move-card');
    await moveCard.getByTestId('event-confirm').click();
    check('Change moves the event', await waitFor(async () => (await moveCard.getAttribute('data-state')) === 'done'));
    check('the calendar got exactly one change, with an update to the guests', calWrites().length === 1 && calWrites()[0]!.method === 'PATCH' && calWrites()[0]!.query.sendUpdates === 'all', JSON.stringify(calWrites()));
    check('the standup is at 11 now', Date.parse(gcal.events.get('standup1')?.start.dateTime ?? '') === Date.parse(calAt(1, '11:00')), JSON.stringify(gcal.events.get('standup1')?.start));
    await input.fill('cancel my lunch');
    await input.press('Enter');
    const cancelCard = page.locator('[data-kind="event"]').last();
    check('"cancel my lunch" shows a card', await waitFor(async () => (await cancelCard.getAttribute('data-change')) === 'cancel' && (await cancelCard.getAttribute('data-state')) === 'pending'));
    await cancelCard.getByTestId('event-discard').click();
    check('Discard leaves the lunch in the calendar', await waitFor(async () => (await cancelCard.getAttribute('data-state')) === 'discarded') && calWrites().length === 1);
    await shot(page, 'c1-discarded');

    // S3/S7: apps. The chat lists installed apps and starts one away from its own workspace;
    // the chat itself never moves, and a window that lands on its workspace is moved off it.
    await input.fill('what apps do I have?');
    await input.press('Enter');
    check('the chat lists installed apps', await waitFor(async () => /Firefox \(id: firefox\): Browse the web/.test(await lastAssistant().innerText())));
    check('hidden apps are not listed', !(await lastAssistant().innerText()).includes('Hidden helper'));
    const hint = page.getByTestId('apps-hint');
    check('with one screen, the strip says apps open on the next workspace and how to come back', await waitFor(async () => (await hint.count()) === 1 && (await hint.innerText()).includes('next workspace (Super+2)') && (await hint.innerText()).includes('Super+Shift+H')));
    await input.fill('open firefox');
    await input.press('Enter');
    check('"open firefox" starts it through gtk-launch', await waitFor(async () => fakeState('launched') === 'firefox.desktop'), fakeState('launched'));
    check('Hyprland was asked to open it on workspace 2 first', dispatches().includes('hl.dsp.focus({ workspace = "2" })'), dispatches().join(' | '));
    check('the chat was never shrunk, pinned or floated', !dispatches().some((d) => d.includes('0xc4a7') && /pin\(|float\(|resize\(/.test(d)), dispatches().join(' | '));
    check('there is no orb any more', (await page.getByTestId('orb').count()) === 0 && (await input.count()) === 1);
    await shot(page, 's7-app-opened');
    // A terminal the user opens from the launcher lands on the chat's workspace: it is moved to 2.
    writeFileSync(join(state, 'clients'), `[${CHAT_CLIENT},{"address":"0xb1","class":"kitty","floating":false,"pinned":false,"fullscreen":0,"monitor":0,"workspace":{"id":1,"name":"1"}}]`);
    hyprEmit('openwindow>>b1,1,kitty,Terminal');
    check('a window opened on the chat’s workspace is moved to workspace 2, following it', await waitFor(async () => dispatches().includes('hl.dsp.window.move({ workspace = "2", follow = true, window = "address:0xb1" })')), dispatches().join(' | '));
    writeFileSync(join(state, 'clients'), `[${CHAT_CLIENT}]`);
    hyprEmit('closewindow>>b1');

    // S4: building an app. A Build card with caps to pick, progress while Claude Code runs,
    // a message with Open when it is done, and the app is offline.
    const notified = () => (existsSync(join(state, 'notified')) ? fakeState('notified') : '');
    await input.fill('make me a pomodoro timer');
    await input.press('Enter');
    const buildCard = page.locator('[data-kind="action"]').last();
    const choice = (card: typeof buildCard, value: string) => card.locator(`[data-testid="action-choice"][data-value="${value}"]`);
    check(
      '"make me a pomodoro timer" shows a Build card with caps to pick',
      await waitFor(async () => (await buildCard.getAttribute('data-state')) === 'pending' && (await buildCard.getByTestId('action-choice').allInnerTexts()).join(',') === 'Build · up to $1,Build · up to $2,Build · up to $5'),
    );
    const buildNote = await buildCard.getByTestId('action-note').innerText();
    check('the card says there is no estimate yet, and what plan dollars mean', buildNote.includes('There are no past new builds to estimate the cost from yet.') && buildNote.includes("signed in with a Claude plan"), buildNote);
    check('the chat says to click Build to start', await waitFor(async () => (await lastAssistant().innerText()).includes('Click Build on the card to start.')));
    check('nothing is built before the click', !existsSync(join(state, 'claude-args')));
    await shot(page, 's4-build-card');
    await choice(buildCard, '2').click();
    check('the running card shows what Claude Code is doing, the time and the cap', await waitFor(async () => (await buildCard.getAttribute('data-state')) === 'running' && (await buildCard.getByTestId('action-progress').innerText()) === 'Writing index.html…' && (await buildCard.getByTestId('action-elapsed').innerText()).includes('stops at $2')), await buildCard.innerText());
    check('the cap picked is the one Claude Code got', fakeState('claude-args').includes('--max-budget-usd\n2\n'));
    await shot(page, 's4-building');
    await input.fill('how is my build going?');
    await input.press('Enter');
    check('the chat can say how the build is going', await waitFor(async () => /“Pomodoro”: building for less than a minute; now: Writing index\.html\. It stops at \$2 at most\./.test(await lastAssistant().innerText())), await lastAssistant().innerText());
    writeFileSync(join(state, 'claude-go'), '');
    check('the card says what it made', await waitFor(async () => (await buildCard.getAttribute('data-state')) === 'done' && (await buildCard.innerText()).includes('Built “Pomodoro” in less than a minute. A 25-minute focus timer. About $0.31 at API prices.')), await buildCard.innerText());
    const builtMsg = page.locator('[data-kind="build_result"]').last();
    check('a message says it is ready, with Open', (await builtMsg.getAttribute('data-ok')) === 'true' && (await builtMsg.innerText()).includes('“Pomodoro” is ready. A 25-minute focus timer.') && (await builtMsg.getByTestId('build-open').count()) === 1);
    check('a desktop notification says it is ready', notified().includes('--app-name=Astra|Pomodoro is ready|'), notified());
    const appDir = join(tmp, 'data', 'aios', 'apps', 'pomodoro');
    check('Claude Code ran in the app folder, restricted, with the request on stdin', fakeState('claude-cwd') === appDir && fakeState('claude-args').includes('--restricted') && fakeState('claude-stdin') === 'a pomodoro timer', fakeState('claude-cwd'));
    await shot(page, 's4-built');
    await builtMsg.getByTestId('build-open').click();
    check('Open starts the built app', await waitFor(async () => fakeState('launched').split('\n').includes('aios-app-pomodoro.desktop')), fakeState('launched'));
    check('the built app opens on workspace 2 too', dispatches().filter((d) => d === 'hl.dsp.focus({ workspace = "2" })').length >= 2, dispatches().join(' | '));
    // The built page itself, in Chromium: its own script runs, the network does not.
    const appPage = await browser.newPage();
    await appPage.goto(`file://${appDir}/index.html`);
    check("the built app's own script runs", await waitFor(async () => (await appPage.locator('#local').innerText()) === 'local script ran'));
    check('the built app cannot reach the network', await waitFor(async () => (await appPage.locator('#net').innerText()) === 'blocked') && probeHits === 0, `${await appPage.locator('#net').innerText()}, ${probeHits} hits`);
    await appPage.close();
    await page.bringToFront();
    // A build can be stopped from its card, and the next card has an estimate.
    writeFileSync(join(state, 'claude-mode'), 'stop');
    await input.fill('make me a notes app');
    await input.press('Enter');
    const notesCard = page.locator('[data-kind="action"]').last();
    check('the next Build card estimates from the last build', await waitFor(async () => (await notesCard.getAttribute('data-state')) === 'pending' && (await notesCard.getByTestId('action-note').innerText()).startsWith('Similar new builds cost about $0.31 (median of 1).')));
    await choice(notesCard, '1').click();
    check('the build starts', await waitFor(async () => (await notesCard.getByTestId('action-progress').count()) === 1));
    await notesCard.getByTestId('action-stop').click();
    check('Stop stops it and says so', await waitFor(async () => (await notesCard.getAttribute('data-state')) === 'cancelled' && (await notesCard.innerText()).includes("Stopped after less than a minute. The app wasn't added.")), await notesCard.innerText());
    check('a stopped build gets no message or notification', (await page.locator('[data-kind="build_result"]').count()) === 1 && !notified().includes('Notes'));
    // A failed build says why, in the chat and on the desktop.
    writeFileSync(join(state, 'claude-mode'), 'fail');
    await input.fill('make me a dice app');
    await input.press('Enter');
    const diceCard = page.locator('[data-kind="action"]').last();
    await waitFor(async () => (await diceCard.getAttribute('data-state')) === 'pending' && (await diceCard.innerText()).includes('Dice'));
    await choice(diceCard, '1').click();
    const failMsg = page.locator('[data-kind="build_result"]').last();
    check('a failed build says why on the card and in a message', await waitFor(async () => (await diceCard.getAttribute('data-state')) === 'failed' && (await failMsg.getAttribute('data-ok')) === 'false' && (await failMsg.innerText()).includes("Building “Dice” didn't work: it reached its $1 spending cap before finishing.")), await failMsg.innerText());
    check('a failed build has no Open button, and a notification says it failed', (await failMsg.getByTestId('build-open').count()) === 0 && notified().includes("Building Dice didn't work|"), notified());
    await shot(page, 's4-failed');
    // 8. Mail (needs `pnpm test:stack:up`): new mail becomes one triaged notification, shown in the side rail's inbox.
    if (await mailStackUp()) {
      check('status strip shows mail connected', await waitFor(async () => (await page.getByTestId('mail-state').getAttribute('title')) === 'Mail: connected', 15_000));
      const stamp = Date.now();
      await deliverTestMail(`E2E urgent ${stamp}`);
      await deliverTestMail(`E2E normal ${stamp}`);
      // Calm mail alerts: new mail waits in the side rail's inbox, and only urgent mail peeks out.
      const inbox = page.getByTestId('inbox');
      const openInbox = async () => {
        if (!(await inbox.isVisible())) await page.getByTestId('rail-mail').click();
        await inbox.waitFor({ state: 'visible' });
      };
      check('new mail shows a count on the rail', await waitFor(async () => (await page.getByTestId('rail-mail').getAttribute('data-fresh')) === '2', 40_000));
      check('the status strip counts the urgent mail', (await page.getByTestId('mail-count').innerText()).includes('2 · 1 urgent'));
      check('the urgent mail peeks out beside the rail', await waitFor(async () => (await page.getByTestId('mail-peek').count()) === 1 && (await page.getByTestId('mail-peek').innerText()).includes(`E2E urgent ${stamp}`)));
      check('new mail puts nothing in the chat', (await page.locator('[data-kind="notification"]').count()) === 0);
      await shot(page, '8-mail-peek');
      await page.getByTestId('peek-open').click();
      await inbox.waitFor({ state: 'visible' });
      check('the inbox lists the urgent email at the top under Just in, low priority folded', (await inbox.getByTestId('mail-row').count()) === 1 && (await inbox.getByTestId('mail-recent').innerText()).includes(`E2E urgent ${stamp}`));
      check('opening the inbox clears the rail count', await waitFor(async () => (await page.getByTestId('rail-mail').getAttribute('data-fresh')) === '0'));
      await inbox.getByTestId('mail-low-show').click();
      check('low-priority mail keeps its buttons', (await inbox.getByTestId('mail-digest').getByTestId('mail-read').count()) === 1);
      await sleep(400); // the chat moving aside for the panel
      await shot(page, '8b-inbox');
      await page.keyboard.press('Escape');
      check('Esc closes the inbox', await waitFor(async () => (await inbox.count()) === 0));
      await input.fill('why was that low-priority email low?');
      await input.press('Enter');
      check('the chat finds the low-priority email from the notification', await waitFor(async () => (await lastAssistant().innerText()).includes(`The low-priority one is: E2E normal ${stamp}`), 15_000));
      await openInbox();
      await inbox.getByTestId('mail-low-show').click();
      await inbox.getByTestId('mail-ignore').last().click();
      check('Ignore greys out the row', await waitFor(async () => (await inbox.getByTestId('mail-ignore').count()) === 1));
      await inbox.getByTestId('mail-read').first().click();
      check('Read closes the inbox', await waitFor(async () => (await inbox.count()) === 0));
      check('Read opens the email through mail_read', await waitFor(async () => (await lastAssistant().innerText()).includes(`That email is about: E2E urgent ${stamp}`), 15_000));
      await shot(page, '9-mail-read');

      // 9. Reply flow (A5): Draft reply → card → Edit → Send transmits exactly the shown text; Discard sends nothing.
      await openInbox();
      await inbox.getByTestId('mail-draft-reply').first().click();
      const draft = page.locator('[data-kind="draft"]').last();
      check('Draft reply shows a pending draft card', await waitFor(async () => (await draft.getAttribute('data-state')) === 'pending', 15_000));
      check('draft is addressed to the sender', (await draft.getByTestId('draft-to-text').innerText()) === 'sara.kaya@northwind.example');
      check('nothing in Sent before the click', (await sentMatching(`E2E urgent ${stamp}`)).length === 0);
      await shot(page, '10-draft-card');
      await draft.getByTestId('draft-edit').click();
      const edited = `Edited by John ${stamp}: I can do it today.\nBest, John`;
      await draft.getByTestId('draft-body').fill(edited);
      await draft.getByTestId('draft-save').click();
      check('Edit updates the card', await waitFor(async () => (await draft.getByTestId('draft-body-text').innerText()) === edited));
      await shot(page, '11-draft-edited');
      await draft.getByTestId('draft-send').click();
      check('Send marks the card sent', await waitFor(async () => (await draft.getAttribute('data-state')) === 'sent', 15_000));
      const sent = await sentMatching(`E2E urgent ${stamp}`);
      check('the edited text is what was sent', sent.length === 1 && sent[0]!.replace(/\r\n/g, '\n').trimEnd() === edited, JSON.stringify(sent));
      await shot(page, '12-draft-sent');

      await openInbox();
      await inbox.getByTestId('mail-draft-reply').first().click();
      const second = page.locator('[data-kind="draft"]').last();
      check('a second draft card appears', await waitFor(async () => (await page.locator('[data-kind="draft"]').count()) === 2 && (await second.getAttribute('data-state')) === 'pending', 15_000));
      await second.getByTestId('draft-discard').click();
      check('Discard marks the card discarded', await waitFor(async () => (await second.getAttribute('data-state')) === 'discarded'));
      await sleep(1000);
      check('Discard sent nothing', (await sentMatching(`E2E urgent ${stamp}`)).length === 1);

      // M1: a file from the folders goes out on a draft, only on the Send click.
      await input.fill(`email report.docx to sara.kaya@northwind.example as E2E file ${stamp}`);
      await input.press('Enter');
      const fileDraft = page.locator('[data-kind="draft"]').last();
      check('"email report.docx" shows a draft card with the file', await waitFor(async () => (await page.locator('[data-kind="draft"]').count()) === 3 && (await fileDraft.getByTestId('draft-file').count()) === 1, 15_000));
      check('the card names the file', (await fileDraft.getByTestId('draft-file').innerText()).includes('report.docx'));
      check('no warning for a file the user named', (await fileDraft.getByTestId('draft-warning').count()) === 0);
      check('nothing in Sent before the click', (await sentSources(`E2E file ${stamp}`)).length === 0);
      await shot(page, '12b-draft-file');
      await fileDraft.getByTestId('draft-send').click();
      check('Send sends the email with the file', await waitFor(async () => (await fileDraft.getAttribute('data-state')) === 'sent', 15_000));
      const withFile = await sentSources(`E2E file ${stamp}`);
      check('the sent email carries report.docx', withFile.length === 1 && /filename="?report\.docx"?/.test(withFile[0]!), String(withFile.length));

      // 10. Attachments (S2): a card per attachment, each opening in the viewer; the model reads the PDF's text.
      const attId = await deliverAttachmentMail(`E2E attachments ${stamp}`);
      const kinds = [
        [1, 'pdf', 'PDF'],
        [2, 'image', 'picture'],
        [3, 'text', 'text file'],
      ] as const;
      for (const [n, kind, word] of kinds) {
        await input.fill(`open attachment ${n} of email ${attId}`);
        await input.press('Enter');
        const card = page.locator('[data-kind="attachment"]').last();
        check(`"open attachment" shows a card for the ${word}`, await waitFor(async () => (await page.locator('[data-kind="attachment"]').count()) === n, 15_000));
        await card.getByTestId('attachment-open').click();
        const viewer = page.getByTestId('attachment-viewer');
        check(`Open shows the ${word} in the viewer`, await waitFor(async () => (await viewer.getAttribute('data-state')) === kind, 15_000), (await viewer.getAttribute('data-state')) ?? '');
        if (kind === 'pdf') {
          check('the PDF is drawn', await waitFor(async () => (await page.locator('[data-testid="attachment-pages"] canvas').count()) === 1, 15_000));
          await sleep(500);
          check('drawing it raised no error', (await viewer.getAttribute('data-state')) === 'pdf' && (await page.getByTestId('attachment-error').count()) === 0);
          const box = await viewer.boundingBox();
          check('the viewer fills the window', box !== null && box.x === 0 && box.y === 0 && box.width === page.viewportSize()!.width, JSON.stringify(box));
        }
        if (kind === 'image') check('the picture loads', await waitFor(async () => (await page.getByTestId('attachment-image').evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth)) === 2));
        if (kind === 'text') check('the text is shown as text', (await page.getByTestId('attachment-text').innerText()).includes('Lunch at 12:30.'));
        await shot(page, `13-attachment-${kind}`);
        await page.keyboard.press('Escape');
        check('Esc closes the viewer', await waitFor(async () => (await viewer.count()) === 0));
      }
      await input.fill(`what does attachment 1 of email ${attId} say`);
      await input.press('Enter');
      check('the model reads the PDF text', await waitFor(async () => (await lastAssistant().innerText()).includes('Lakeside Lodge: 2,900 EUR'), 15_000));
    } else if (process.env.AIOS_REQUIRE_STACK === '1') {
      check('GreenMail test stack is reachable', false);
    } else {
      console.log('SKIP  mail checks (GreenMail not running; `pnpm test:stack:up` to include them)');
    }
    // 11. Documents (D1): the model reads a Word file's text; a workbook opens as a table from a card.
    await input.fill('what does report.docx say');
    await input.press('Enter');
    check('the model reads the Word file', await waitFor(async () => (await lastAssistant().innerText()).includes('Renew the office lease by 15 November'), 15_000));
    await input.fill('show my sales spreadsheet');
    await input.press('Enter');
    check('"show my sales spreadsheet" shows a document card', await waitFor(async () => (await page.locator('[data-kind="document"]').count()) === 1, 15_000));
    check('the card names the file', (await page.getByTestId('document-name').innerText()) === 'sales.xlsx');
    await page.getByTestId('document-open').click();
    check('Open shows the sheet as a table', await waitFor(async () => (await page.getByTestId('document-sheet').count()) === 1, 15_000));
    check('the table holds the cells', (await page.getByTestId('document-sheet').innerText()).includes('Lamp'));
    check('both sheets have tabs', (await page.getByTestId('document-sheet-tab').count()) === 2);
    await shot(page, '14-document-sheet');
    await page.keyboard.press('Escape');
    check('Esc closes the document', await waitFor(async () => (await page.getByTestId('document-viewer').count()) === 0));
    // D3: Edit in the viewer closes it and opens the file in GridCraft, from the click alone.
    await page.getByTestId('document-open').click();
    check('the viewer has an Edit button', (await page.getByTestId('document-viewer-edit').innerText()) === 'Edit in GridCraft');
    await page.getByTestId('document-viewer-edit').click();
    check('Edit closes the viewer', await waitFor(async () => (await page.getByTestId('document-viewer').count()) === 0));
    const salesPath = join(docs.documents, 'Finance', 'sales.xlsx');
    check('Edit opens the file in GridCraft', await waitFor(async () => existsSync(appsOpened) && readFileSync(appsOpened, 'utf8') === `pretend-gridcraft ${salesPath}\n`, 10_000));
    check('a passing note says where it opened', await waitFor(async () => (await page.getByTestId('passing-note').count()) === 1 && (await page.getByTestId('passing-note').innerText()).includes('Opened sales.xlsx in GridCraft')));
    await page.getByTestId('document-edit').click();
    check('Edit on the card opens it too', await waitFor(async () => readFileSync(appsOpened, 'utf8').split('\n').filter(Boolean).length === 2, 10_000));
    // 12. Editing documents (D2): the change waits on a card; Save writes a new file next to the original.
    const reportBefore = readFileSync(join(docs.documents, 'report.docx'));
    await input.fill('move the lease date in report.docx to 30 November');
    await input.press('Enter');
    const changeCard = page.locator('[data-kind="doc_change"]').last();
    check('the edit shows a change card', await waitFor(async () => (await changeCard.count()) === 1 && (await changeCard.getAttribute('data-state')) === 'pending', 15_000));
    check('the card shows the text before and after', (await changeCard.getByTestId('doc-change-before').innerText()) === '15 November' && (await changeCard.getByTestId('doc-change-after').innerText()) === '30 November');
    check('the card says where it saves', /report-edited\.docx\. The original stays as it is\./.test(await changeCard.getByTestId('doc-change-output').innerText()));
    check('nothing is written before the click', !existsSync(join(docs.documents, 'report-edited.docx')));
    await shot(page, '15-doc-change');
    await changeCard.getByTestId('doc-change-confirm').click();
    check('Save writes the new file', await waitFor(async () => (await changeCard.getAttribute('data-state')) === 'done', 15_000));
    check('the new file has the change', readFileSync(join(docs.documents, 'report-edited.docx')).toString('utf8').includes('30 November'));
    check('the original is unchanged', readFileSync(join(docs.documents, 'report.docx')).equals(reportBefore));
    // 13. Files (F1): a rename and a new note each wait on a card; nothing changes before the click.
    writeFileSync(join(docs.documents, 'shopping.txt'), 'milk\neggs\n');
    await input.fill('rename shopping.txt to groceries.txt');
    await input.press('Enter');
    const renameCard = page.locator('[data-kind="file_change"]').last();
    check('the rename shows a card', await waitFor(async () => (await renameCard.count()) === 1 && (await renameCard.getAttribute('data-state')) === 'pending', 15_000));
    check('the card names both files', (await renameCard.getByTestId('file-change-from').innerText()).endsWith('shopping.txt') && (await renameCard.getByTestId('file-change-to').innerText()).endsWith('groceries.txt'));
    check('nothing is renamed before the click', existsSync(join(docs.documents, 'shopping.txt')) && !existsSync(join(docs.documents, 'groceries.txt')));
    await shot(page, '16-file-rename');
    await renameCard.getByTestId('file-change-confirm').click();
    check('the click renames the file', await waitFor(async () => (await renameCard.getAttribute('data-state')) === 'done', 15_000));
    check('only the new name is left', !existsSync(join(docs.documents, 'shopping.txt')) && readFileSync(join(docs.documents, 'groceries.txt'), 'utf8') === 'milk\neggs\n');
    await input.fill('write a note called packing saying passport and charger');
    await input.press('Enter');
    const noteCard = page.locator('[data-kind="file_change"]').last();
    check('the note shows a card with its text', await waitFor(async () => (await page.locator('[data-kind="file_change"]').count()) === 2 && (await noteCard.getByTestId('file-change-preview').innerText()).includes('charger'), 15_000));
    await noteCard.getByTestId('file-change-discard').click();
    check('Discard writes nothing', await waitFor(async () => (await noteCard.getAttribute('data-state')) === 'discarded') && !existsSync(join(docs.documents, 'packing.txt')));
    // 14. File search (F2): the index found the files at start and the worker described them.
    await input.fill('find the file about the office lease');
    await input.press('Enter');
    check('files_search finds the report by what it says', await waitFor(async () => (await lastAssistant().innerText()).includes('report.docx'), 15_000));
    // F3: the search also posts a card with the best files, why each matched, and Open.
    const results = page.locator('[data-kind="file_results"]').last();
    check('the results card shows the report with a reason and Open', await waitFor(async () => (await results.count()) === 1 && (await results.getByTestId('file-result-name').first().innerText()).includes('report.docx'), 15_000));
    check('each row says why it matched', (await results.getByTestId('file-result-why').first().innerText()).length > 0);
    check('the report opens from the card', (await results.getByTestId('file-result-open').count()) >= 1);
    await shot(page, '16b-file-results');
    await input.fill('/reindex');
    await input.press('Enter');
    check('/reindex says how far the index is', await waitFor(async () => (await page.locator('body').innerText()).includes('Reading your files again in the background'), 10_000));
    // 15. L1: /checkup shows the numbers and a tidy-up card; the file goes to the Trash only on the click.
    await input.fill('/checkup');
    await input.press('Enter');
    const cleanup = page.locator('[data-kind="cleanup"]').last();
    check('/checkup shows memory and drive space', await waitFor(async () => /Memory: .* available\.[^]*free\./.test(await page.locator('body').innerText()), 10_000));
    check('the tidy-up card suggests the old download', await waitFor(async () => (await cleanup.count()) === 1 && (await cleanup.getByTestId('cleanup-file').first().innerText()).includes('old-installer.iso'), 15_000));
    check('nothing is moved before the click', existsSync(oldIso));
    await cleanup.getByTestId('cleanup-trash').first().click();
    check('Move to Trash marks the row', await waitFor(async () => (await cleanup.getByTestId('cleanup-file').first().getAttribute('data-state')) === 'trashed'));
    check('the file is in the Trash with its info', !existsSync(oldIso) && existsSync(join(tmp, 'data', 'Trash', 'files', 'old-installer.iso')) && readFileSync(join(tmp, 'data', 'Trash', 'info', 'old-installer.iso.trashinfo'), 'utf8').includes(`Path=${oldIso.split('/').map(encodeURIComponent).join('/')}`));
    // 16. T1 and T2: a reminder from the user's words, repeated back by code; Done only on the click; /brief.
    await input.fill('remind me at 4 tomorrow to call Ana');
    await input.press('Enter');
    const todoCard = page.locator('[data-kind="todo"]').last();
    check('the reminder card repeats the checked time', await waitFor(async () => (await todoCard.count()) === 1 && /Call Ana[^]*Reminder: Tomorrow, .*16:00/.test(await todoCard.innerText()), 10_000));
    const todosFile = join(tmp, 'config', 'aios', 'todos.md');
    check('the reminder is in todos.md', existsSync(todosFile) && readFileSync(todosFile, 'utf8').includes(`- [ ] Call Ana · remind ${calDay(1)} 16:00`));
    // W1: the to-do tile at the bottom, used further down.
    const todoTile = page.locator('[data-testid="widget"][data-widget="todos"]');
    await todoCard.getByTestId('todo-done').click();
    check('Done ticks it off in the file', await waitFor(async () => readFileSync(todosFile, 'utf8').includes('- [x] Call Ana')));
    check('the morning brief came at boot with today\'s events', (await page.locator('[data-kind="brief"]').count()) >= 1 && (await page.locator('[data-kind="brief"]').first().getByTestId('brief-intro').innerText()).includes('John'));
    await input.fill('/brief');
    await input.press('Enter');
    check('/brief shows it again', await waitFor(async () => (await page.locator('[data-kind="brief"]').count()) >= 2, 10_000));
    await shot(page, '16-todos-brief');
    // Routines: /routines is a card with the starters; Show puts one file on a card with Open in editor.
    await input.fill('/routines');
    await input.press('Enter');
    const routinesCard = page.locator('[data-kind="routines"]').last();
    check('/routines lists the four starter routines', await waitFor(async () => (await routinesCard.getByTestId('routine-row').count()) === 4, 10_000));
    await routinesCard.locator('[data-testid="routine-row"][data-slug="focus-time"]').getByTestId('routine-show').click();
    const routineCard = page.locator('[data-kind="routine"]').last();
    check('Show puts the routine file on a card', await waitFor(async () => (await routineCard.count()) === 1 && (await routineCard.getByTestId('routine-text').innerText()).includes('Do Not Disturb'), 10_000));
    check('the routine card has Open in editor', (await routineCard.getByTestId('routine-open').count()) === 1);
    await shot(page, '16b-routines');
    // Asking to view one shows it (it used to search Documents); asking to change one shows the change, saved only on Save.
    await input.fill('view focus time file');
    await input.press('Enter');
    check('asking to view a routine shows its file', await waitFor(async () => (await page.locator('[data-kind="routine"]').count()) === 2, 10_000));
    await input.fill('make focus time also say rain');
    await input.press('Enter');
    const routineChange = page.locator('[data-kind="routine_change"]').last();
    check('a change shows line by line', await waitFor(async () => (await routineChange.locator('[data-op="add"]').count()) === 1 && (await routineChange.locator('[data-op="remove"]').count()) === 1, 10_000));
    const focusFile = join(tmp, 'config', 'aios', 'routines', 'focus-time.md');
    check('nothing is saved before Save', !readFileSync(focusFile, 'utf8').includes('plays rain'));
    await shot(page, '16c-routine-change');
    await routineChange.getByTestId('routine-change-save').click();
    check('Save writes the routine', await waitFor(async () => readFileSync(focusFile, 'utf8').includes('/focus rain plays rain') && (await routineChange.getAttribute('data-state')) === 'done', 10_000));
    // W1: pinned tiles along the bottom: checkup, the brief, to-dos and focus sounds by default; a click opens the full card.
    const tiles = page.getByTestId('widget');
    check('four widgets are pinned at the bottom', (await tiles.count()) === 4 && (await tiles.evaluateAll((els) => els.map((e) => e.getAttribute('data-widget')).join(','))) === 'checkup,brief,todos,focus');
    check('tiles show only their names until opened', (await tiles.evaluateAll((els) => els.map((e) => (e as unknown as { innerText: string }).innerText.replace(/[^A-Za-z-]+/g, ' ').trim()).join(','))) === 'Checkup,Today,To-dos,Focus');
    const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
    const row = await box('[data-testid="widgets"]');
    const composer = await box('[data-testid="composer"]');
    check('the tiles line up with the chat column', Math.abs(row.x - composer.x) < 1 && Math.abs(row.x + row.width - (composer.x + composer.width)) < 1, `${row.x}+${row.width} vs ${composer.x}+${composer.width}`);
    const briefs = await page.locator('[data-kind="brief"]').count();
    await page.locator('[data-testid="widget"][data-widget="brief"]').getByTestId('widget-open').click();
    check('clicking the brief tile shows the brief', await waitFor(async () => (await page.locator('[data-kind="brief"]').count()) === briefs + 1, 10_000));
    await todoTile.getByTestId('widget-open').click();
    check('clicking the to-do tile shows the list', await waitFor(async () => (await page.locator('[data-kind="todo"][data-event="list"]').count()) === 1));
    await shot(page, 'w1-widgets');
    await todoTile.hover();
    await shot(page, 'w1-widgets-hover');
    await todoTile.getByTestId('widget-unpin').click();
    check('× unpins a tile', await waitFor(async () => (await tiles.count()) === 3));
    await page.reload();
    check('unpinning lasts across a reload', await waitFor(async () => (await page.getByTestId('widget').count()) === 3));
    await page.getByTestId('widget-add').click();
    await page.locator('[data-testid="widget-pin"][data-widget="todos"]').click();
    check('+ pins it again', await waitFor(async () => (await page.getByTestId('widget').count()) === 4));
    // An overdue item (written by hand, as the user may) turns the to-do and Today buttons amber after the next refresh.
    writeFileSync(todosFile, `${readFileSync(todosFile, 'utf8')}- [ ] Renew passport · due ${calDay(-2)}\n`);
    await page.reload();
    check('an overdue to-do turns its button amber, with a dot', await waitFor(async () => (await todoTile.getAttribute('data-tone')) === 'attention' && (await todoTile.getByTestId('widget-dot').count()) === 1));
    await shot(page, 'w1-widgets-attention');
    await input.fill('/unpin checkup');
    await input.press('Enter');
    check('/unpin takes a tile off', await waitFor(async () => (await page.locator('[data-testid="widget"][data-widget="checkup"]').count()) === 0));
    await input.fill('/pin checkup');
    await input.press('Enter');
    check('/pin puts it back at the end', await waitFor(async () => (await page.getByTestId('widget').last().getAttribute('data-widget')) === 'checkup'));
    // Focus sounds: the Focus tile opens a small panel; a sound plays from its click or /focus, and Stop ends it.
    const focusTile = page.locator('[data-testid="widget"][data-widget="focus"]');
    await focusTile.getByTestId('widget-open').click();
    check('the Focus tile opens its panel with three sounds', await waitFor(async () => (await page.getByTestId('focus-sound').count()) === 3));
    await page.locator('[data-testid="focus-sound"][data-sound="rain"]').click();
    check('a click plays rain and the tile says so', await waitFor(async () => (await page.locator('[data-testid="focus-sound"][data-sound="rain"]').getAttribute('aria-pressed')) === 'true' && (await focusTile.getByTestId('focus-now').innerText()) === 'Rain'));
    await shot(page, 'focus-panel');
    await page.getByTestId('focus-volume').fill('70');
    await page.waitForTimeout(600);
    await page.keyboard.press('Escape');
    check('Esc closes the panel', await waitFor(async () => (await page.getByTestId('focus-panel').count()) === 0));
    await input.fill('/focus waves');
    await input.press('Enter');
    check('/focus waves switches the sound', await waitFor(async () => (await focusTile.getByTestId('focus-now').innerText()) === 'Waves'));
    // While a sound plays, a quiet line above the message box says so, with switch and Stop, and the tile glows.
    const focusLine = page.getByTestId('focus-line');
    check('a line above the message box shows the playing sound', await waitFor(async () => (await focusLine.getAttribute('data-sound')) === 'waves' && (await focusLine.innerText()).includes('Waves · 70%')));
    check('the Focus tile looks active while it plays', (await focusTile.getAttribute('data-playing')) === 'true');
    await shot(page, 'focus-line');
    await focusLine.locator('[data-testid="focus-line-switch"][data-sound="brown"]').click();
    check('the line switches to another sound', await waitFor(async () => (await focusLine.getAttribute('data-sound')) === 'brown' && (await focusTile.getByTestId('focus-now').innerText()) === 'Brown noise'));
    await focusLine.getByTestId('focus-line-stop').click();
    check('the line\'s Stop ends it and the line goes', await waitFor(async () => (await focusLine.count()) === 0 && (await focusTile.getAttribute('data-playing')) === null));
    await input.fill('/focus waves');
    await input.press('Enter');
    check('/focus waves plays again', await waitFor(async () => (await focusLine.count()) === 1));
    await focusTile.getByTestId('widget-open').click();
    check('the slider set the volume in core', await waitFor(async () => (await page.getByTestId('focus-volume').inputValue()) === '70'));
    await page.getByTestId('focus-stop').click();
    check('Stop ends it', await waitFor(async () => (await focusTile.getByTestId('focus-now').count()) === 0));
    await page.keyboard.press('Escape');
    // K1: /knowledge update writes the knowledge base (code only here: no local model) and shows it.
    await input.fill('/knowledge update');
    await input.press('Enter');
    const knowledgeFile = join(tmp, 'config', 'aios', 'knowledge', 'about-me.md');
    check('/knowledge update writes and shows the knowledge base', await waitFor(async () => existsSync(knowledgeFile) && (await page.locator('[data-kind="notice"]').last().innerText()).includes('# About John'), 10_000));
    check('the knowledge base has its sections and the user\'s own', existsSync(knowledgeFile) && /## Upcoming[^]*## Recent activity[^]*## My notes/.test(readFileSync(knowledgeFile, 'utf8')));
    // K4: Save to knowledge base on a reply files it as a wiki page, once, and says so.
    check('a short reply has no Save to knowledge base', (await page.locator('[data-kind="assistant"]').last().getByTestId('knowledge-save').count()) === 0);
    const replies = await page.locator('[data-kind="assistant"]').count();
    await input.fill('how do I take screenshots?');
    await input.press('Enter');
    await waitFor(async () => (await page.locator('[data-kind="assistant"]:not([data-streaming])').count()) > replies);
    const save = page.locator('[data-kind="assistant"]').last().getByTestId('knowledge-save');
    check('longer replies have Save to knowledge base', await waitFor(async () => (await save.count()) === 1));
    await page.locator('[data-kind="assistant"]').last().hover();
    await save.click();
    const savedDir = join(tmp, 'config', 'aios', 'knowledge', 'saved');
    check('Save files the reply as a saved answer page', await waitFor(async () => existsSync(savedDir) && readdirSync(savedDir).length === 1 && (await page.locator('[data-kind="assistant"]').last().getByTestId('knowledge-saved').count()) === 1));
    check('the wiki index lists it', existsSync(join(tmp, 'config', 'aios', 'knowledge', 'index.md')) && readFileSync(join(tmp, 'config', 'aios', 'knowledge', 'index.md'), 'utf8').includes('## Saved answers (1)'));
    await input.fill('/knowledge check');
    await input.press('Enter');
    check('/knowledge check shows the check, written by code', await waitFor(async () => (await page.locator('[data-kind="notice"]').last().innerText()).startsWith('Checked ')));
    // V2: the microphone shows the words while the user talks, after what was typed, and sends nothing.
    // The fake microphone plays fake-mic.wav: 3 seconds of tone (talking), 1 second of quiet (a pause), looped.
    const mic = page.getByTestId('mic');
    const userMessages = await page.locator('[data-kind="user"]').count();
    const sentence = 'Remind me to buy milk tomorrow.';
    check('the microphone button is on with [models.speech]', await waitFor(async () => (await mic.count()) === 1 && (await mic.isEnabled())));
    await input.fill('Note:');
    await mic.click();
    check('the microphone listens', await waitFor(async () => (await mic.getAttribute('data-state')) === 'listening'));
    check('it says it is listening', (await page.getByTestId('voice-status').innerText()).includes('Listening'));
    check('words show in grey while still talking', await waitFor(async () => (await page.getByTestId('voice-interim').count()) === 1 && (await page.getByTestId('voice-interim').innerText()).includes(sentence.replace(/\.$/, '')), 8000));
    await shot(page, 'v2-listening');
    check('a finished piece joins the text box at a pause, while still listening', await waitFor(async () => (await input.inputValue()).startsWith(`Note: ${sentence}`) && (await mic.getAttribute('data-state')) === 'listening', 8000), await input.inputValue());
    await mic.click();
    check('stopping finishes the last piece', await waitFor(async () => (await mic.getAttribute('data-state')) === 'idle' && (await page.getByTestId('voice-interim').count()) === 0));
    check('only the spoken words were added, after the typed text', new RegExp(`^Note: (${sentence.replace(/\./g, '\\.')} ?)+$`).test(await input.inputValue()), await input.inputValue());
    check('every piece reached the speech model as 16 kHz mono 16-bit WAV of speech, never silence alone', heard.length >= 2 && heard.every((h) => h?.sampleRate === 16_000 && h.channels === 1 && h.bitsPerSample === 16 && h.seconds > 0.4 && h.seconds < 8), JSON.stringify(heard));
    await sleep(500);
    check('nothing was sent by voice', (await page.locator('[data-kind="user"]').count()) === userMessages && (await agentState.innerText()).toLowerCase().includes('idle'));
    await shot(page, 'v2-words');
    const kept = await input.inputValue();
    await mic.click();
    check('the button listens again', await waitFor(async () => (await mic.getAttribute('data-state')) === 'listening'));
    await sleep(4500);
    await page.keyboard.press('Escape');
    check('Esc cancels and puts the text box back as it was', await waitFor(async () => (await mic.getAttribute('data-state')) === 'idle') && (await input.inputValue()) === kept, await input.inputValue());
    const afterCancel = heard.length;
    await sleep(2000);
    check('nothing more goes to the speech model after Esc', heard.length === afterCancel && (await input.inputValue()) === kept);
    await page.keyboard.press('Control+m');
    check('Ctrl+M starts listening', await waitFor(async () => (await mic.getAttribute('data-state')) === 'listening'));
    await sleep(2000);
    await page.keyboard.press('Control+m');
    check('Ctrl+M stops and adds the words', await waitFor(async () => (await mic.getAttribute('data-state')) === 'idle' && (await input.inputValue()).length > kept.length));
    await input.fill('');

    // Up/Down bring back what was sent, commands included, like a shell; the half-typed text comes back last.
    await input.fill('/cost');
    await input.press('Enter');
    await input.fill('/help');
    await input.press('Enter');
    check('the box is empty after sending', await waitFor(async () => (await input.inputValue()) === ''));
    await input.fill('half typed');
    await input.press('ArrowUp');
    check('Up brings back the last command', await waitFor(async () => (await input.inputValue()) === '/help'), await input.inputValue());
    await input.press('ArrowUp');
    check('Up again goes further back', await waitFor(async () => (await input.inputValue()) === '/cost'), await input.inputValue());
    await input.press('ArrowDown');
    await input.press('ArrowDown');
    check('Down past the newest gives the half-typed text back', await waitFor(async () => (await input.inputValue()) === 'half typed'), await input.inputValue());
    // Wait for the recalled text to settle before replacing it, so a late render can't put it back.
    await input.fill('');
    check('the box clears', await waitFor(async () => (await input.inputValue()) === ''));
    await input.fill('first line\nsecond line');
    await sleep(100);
    await input.press('ArrowUp');
    await sleep(100);
    check('Up on the second line of a message moves the cursor, not the text', (await input.inputValue()) === 'first line\nsecond line', JSON.stringify(await input.inputValue()));
    await input.fill('');

    // The floating Feedback button saves through /feedback, the same as typing it; Esc closes the card.
    const lastNotice = () => page.locator('[data-kind="notice"]').last().innerText();
    const fbCard = () => page.getByTestId('feedback-card').count();
    const dock = await page.getByTestId('feedback').boundingBox();
    const composerBox = await page.getByTestId('composer').boundingBox();
    check('the Feedback button floats clear of the message box', !!dock && !!composerBox && (dock.x >= composerBox.x + composerBox.width || dock.y + dock.height <= composerBox.y), JSON.stringify({ dock, composerBox }));
    await page.getByTestId('feedback').click();
    check('the Feedback button opens its card, with the text box ready', await waitFor(async () => (await fbCard()) === 1 && (await page.getByTestId('feedback-text').evaluate((el: { ownerDocument: { activeElement: unknown } }) => el === el.ownerDocument.activeElement))));
    await shot(page, 'feedback-card');
    await page.keyboard.press('Escape');
    check('Esc closes the card without stopping anything', await waitFor(async () => (await fbCard()) === 0));
    await page.getByTestId('feedback').click();
    await page.getByTestId('feedback-kind-problem').click();
    await page.getByTestId('feedback-text').fill('The brief opened twice\nafter a restart');
    await page.getByTestId('feedback-text').press('Enter');
    const noticesBefore = await page.locator('[data-kind="notice"]').count();
    const note = page.getByTestId('passing-note');
    check('saving shows thanks and a passing note confirms it', await waitFor(async () => (await page.getByTestId('feedback-saved').count()) === 1 && (await note.count()) === 1 && /idea #1\b/.test(await note.innerText())));
    await shot(page, 'feedback-saved');
    check('the confirmation is not kept in the chat', (await page.locator('[data-kind="notice"]').count()) === noticesBefore);
    check('the card closes by itself after saving', await waitFor(async () => (await fbCard()) === 0, 4000));
    if (await note.count()) await page.getByTestId('passing-note-close').click();
    check('the passing note is gone (closed, or timed out)', await waitFor(async () => (await note.count()) === 0));
    // A picture pasted into the card (Ctrl+V) is saved with the idea and shown in "See what I've saved".
    await page.getByTestId('feedback').click();
    await page.getByTestId('feedback-text').fill('The top hint overlaps the chat');
    await page.getByTestId('feedback-text').evaluate(async (el: { dispatchEvent: (e: unknown) => boolean }) => {
      const g = globalThis as unknown as { document: { createElement: (t: string) => { width: number; height: number; getContext: (c: string) => { fillStyle: string; fillRect: (...n: number[]) => void }; toBlob: (cb: (b: Blob | null) => void, t: string) => void } }; DataTransfer: new () => { items: { add: (f: File) => void } }; ClipboardEvent: new (t: string, o: unknown) => unknown };
      const c = g.document.createElement('canvas');
      c.width = 160;
      c.height = 90;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#7aa2f7';
      ctx.fillRect(0, 0, 160, 90);
      const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/png'));
      const dt = new g.DataTransfer();
      if (blob) dt.items.add(new File([blob], 'image.png', { type: 'image/png' }));
      el.dispatchEvent(new g.ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    check('a pasted picture shows under the text box', await waitFor(async () => (await page.getByTestId('feedback-picture').count()) === 1));
    await shot(page, 'feedback-pasted-picture');
    await page.getByTestId('feedback-save').click();
    check('the idea is saved with its picture', await waitFor(async () => (await note.count()) === 1 && /idea #2 with its picture/.test(await note.innerText())));
    if (await note.count()) await page.getByTestId('passing-note-close').click();
    await waitFor(async () => (await note.count()) === 0);
    check('the card closes by itself after saving a picture', await waitFor(async () => (await fbCard()) === 0, 4000));
    await page.getByTestId('feedback').click();
    await page.getByTestId('feedback-list').click();
    check('"See what I\'ve saved" lists both in the card, kind and line break kept', await waitFor(async () => (await page.getByTestId('feedback-idea').count()) === 2 && (await page.getByTestId('feedback-saved-list').innerText()).includes('Problem: The brief opened twice\nafter a restart')), await page.getByTestId('feedback-card').innerText());
    check('its picture shows as a thumbnail', await waitFor(async () => (await page.getByTestId('feedback-idea-picture').count()) === 1 && (await page.getByTestId('feedback-idea-picture').evaluate((img: { naturalWidth: number }) => img.naturalWidth)) === 160));
    await shot(page, 'feedback-saved-list');
    await page.getByTestId('feedback-idea-picture').click();
    check('a thumbnail opens the picture full size', await waitFor(async () => (await page.getByTestId('feedback-viewer').count()) === 1));
    await shot(page, 'feedback-picture-full');
    await page.keyboard.press('Escape');
    check('Esc closes the picture and keeps the list', await waitFor(async () => (await page.getByTestId('feedback-viewer').count()) === 0 && (await page.getByTestId('feedback-saved-list').count()) === 1));
    await page.keyboard.press('Escape');
    await waitFor(async () => (await fbCard()) === 0);

    // The gear opens settings; this checkout has no /usr/bin/astra, so it says to use a terminal.
    check('the Settings gear is in the status strip', (await page.getByTestId('settings').count()) === 1);
    await page.getByTestId('settings').click();
    check('the gear answers in the chat', await waitFor(async () => /settings/i.test(await lastNotice())), await lastNotice());

    // Clear (the status strip's button, /clear): the chat starts again with the greeting and starters,
    // stays cleared after a reload, and the button hides until there is something to clear.
    check('the Clear button is in the status strip', (await page.getByTestId('clear-chat').count()) === 1);
    await shot(page, 'clear-before');
    await page.getByTestId('clear-chat').click();
    check('Clear leaves only the greeting and the starters', await waitFor(async () => (await page.locator('[data-kind="user"]').count()) === 0 && (await page.getByTestId('starters').count()) === 1 && /(Hello|Morning|Afternoon|Evening), John/.test(await chat.innerText())));
    check('the Clear button hides on a fresh chat', (await page.getByTestId('clear-chat').count()) === 0);
    await shot(page, 'clear-after');
    await page.reload();
    check('the chat stays cleared after a reload', await waitFor(async () => (await page.getByTestId('starters').count()) === 1) && (await page.locator('[data-kind="user"]').count()) === 0 && !(await chat.innerText()).includes('token by token'));
    await input.fill('what time is it?');
    await input.press('Enter');
    check('the Clear button comes back once you write', await waitFor(async () => (await page.getByTestId('clear-chat').count()) === 1));

    // The chat's wallpaper (/wallpaper; Settings has it too, e2e-setup.ts). The picture is drawn here.
    const art = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    await art.setContent(WALLPAPER_ART);
    mkdirSync(join(tmp, 'Pictures', 'Walls'), { recursive: true });
    writeFileSync(join(tmp, 'Pictures', 'Walls', 'dusk hills.png'), await art.screenshot({ type: 'png' }));
    await art.close();
    await input.fill('/wallpaper ~/Pictures/Walls/dusk hills.png');
    await input.press('Enter');
    const wallpaper = page.getByTestId('wallpaper');
    check('/wallpaper puts the picture behind the chat', await waitFor(async () => (await wallpaper.count()) === 1 && (await wallpaper.getAttribute('data-dim')) === 'medium'), await note.innerText({ timeout: 2000 }).catch(() => ''));
    // A string, since the scripts are typed without the DOM.
    const loaded = await page.evaluate<string>(`(async () => {
      const m = /url\\("?([^")]+)"?\\)/.exec(getComputedStyle(document.querySelector('[data-testid="wallpaper"]')).backgroundImage);
      const r = m ? await fetch(m[1]) : null;
      return r ? r.status + ' ' + r.headers.get('content-type') : 'no url';
    })()`);
    check('the page loads the picture from /wallpaper', loaded === '200 image/png', loaded);
    await input.fill('Draft a short note to Sara about Friday');
    await input.press('Enter');
    await sleep(1500);
    await shot(page, 'wallpaper-medium');
    await input.fill('/wallpaper strong');
    await input.press('Enter');
    check('/wallpaper strong dims it more', await waitFor(async () => (await wallpaper.getAttribute('data-dim')) === 'strong'));
    await shot(page, 'wallpaper-strong');
    await page.reload();
    check('the wallpaper stays after a reload', await waitFor(async () => (await page.getByTestId('wallpaper').getAttribute('data-dim').catch(() => null)) === 'strong'));
    await input.fill('/wallpaper light');
    await input.press('Enter');
    check('/wallpaper light dims it less', await waitFor(async () => (await wallpaper.getAttribute('data-dim')) === 'light'));
    await shot(page, 'wallpaper-light');
    const before = await wallpaper.getAttribute('style');
    await input.fill('/wallpaper aurora');
    await input.press('Enter');
    check('/wallpaper aurora puts a built-in sample behind the chat', await waitFor(async () => (await wallpaper.getAttribute('style')) !== before), await note.innerText({ timeout: 2000 }).catch(() => ''));
    await input.fill('/wallpaper medium');
    await input.press('Enter');
    await waitFor(async () => (await wallpaper.getAttribute('data-dim')) === 'medium');
    await shot(page, 'wallpaper-sample-aurora');

    // Fading older messages (ui/src/fade.ts): a second window on a pretend clock.
    const away = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await away.clock.install();
    await away.goto(`http://127.0.0.1:${port}/`);
    await away.getByTestId('chat').locator('[data-kind="user"]').last().waitFor();
    await sleep(500);
    const fadedCount = () => away.locator('.fade-msg[data-fade]').count();
    // Scrolling up brings everything back; it fades again from then. A little way up, so the picture shows a few exchanges.
    await away.mouse.move(640, 300);
    await away.mouse.wheel(0, -420);
    check('scrolling up brings everything back', await waitFor(async () => (await fadedCount()) === 0));
    await shot(away, 'fade-here');
    await away.clock.runFor(45_000);
    check('nothing fades in the first minute', (await fadedCount()) === 0);
    await away.clock.runFor(30_000);
    check('older messages fade after a minute', await waitFor(async () => (await fadedCount()) > 0));
    // Only scrolling up brings them back: not typing, clicking, moving the mouse or scrolling down.
    await away.getByTestId('input').click();
    await away.keyboard.type('still here');
    await away.mouse.move(900, 500);
    await away.mouse.wheel(0, 200);
    await away.clock.runFor(6_000);
    check('typing, clicking, moving the mouse and scrolling down keep the fade', (await fadedCount()) > 0);
    await away.getByTestId('input').fill('');
    const lastAsk = away.locator('.fade-msg', { has: away.locator('[data-kind="user"]') }).last();
    check('the latest question stays solid', (await lastAsk.getAttribute('data-fade')) === null);
    const draftWaits = away.locator('.fade-msg', { has: away.getByTestId('draft-send') });
    check('a draft waiting for Send stays solid', (await draftWaits.count()) === 0 || (await draftWaits.first().getAttribute('data-fade')) === null);
    const fadeLevelsNow = async () => Promise.all((await away.locator('.fade-msg[data-fade]').all()).map(async (l) => Number(await l.getAttribute('data-fade'))));
    await away.mouse.wheel(0, -1);
    await away.mouse.wheel(0, 1);
    await away.clock.runFor(75_000);
    await sleep(8500);
    const early = await fadeLevelsNow();
    await shot(away, 'fade-away');
    await away.clock.runFor(5 * 60_000);
    await sleep(8500);
    const late = await fadeLevelsNow();
    check('they get fainter as time passes, but are never gone', late.length >= early.length && early.length > 0 && Math.min(...late) < Math.min(...early) && late.every((v) => v >= 0.2 && v < 1), `${early.join(',')} then ${late.join(',')}`);
    await shot(away, 'fade-long');
    await away.mouse.wheel(0, -300);
    check('scrolling up brings them back again', await waitFor(async () => (await fadedCount()) === 0));
    await away.close();

    await input.fill('/wallpaper off');
    await input.press('Enter');
    check('/wallpaper off takes it away', await waitFor(async () => (await wallpaper.count()) === 0));

    // 9. A7: a lasting outage says what to do; a brief one does not. The banner clears on reconnect.
    await stopCore();
    await sleep(2000);
    check('a brief outage shows no banner', (await page.getByTestId('offline').count()) === 0);
    check('a lasting outage shows the offline banner', await waitFor(async () => (await page.getByTestId('offline').count()) === 1, 10_000));
    await startCore();
    check('the banner clears when the service is back', await waitFor(async () => (await page.getByTestId('offline').count()) === 0, 20_000));
    check('every server event was understood by the page', (await page.getByTestId('outdated').count()) === 0);
    check('no uncaught page errors', pageErrors.length === 0, pageErrors.join('; '));
  } catch (err) {
    console.log(`\n--- aios-core output ---\n${coreLog}`);
    throw err;
  } finally {
    await browser.close();
    await stopCore();
    mock.close();
    hyprEvents.close();
    await gcal.close();
  }
  if (failures) console.log(`\n--- aios-core output ---\n${coreLog}`);
  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((err: unknown) => {
  console.error(`e2e failed: ${(err as Error).message}`);
  process.exit(1);
});
