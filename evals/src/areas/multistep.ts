/**
 * U1b, multi-step: look something up, then act on what was found, inside Astra's own step limit.
 * The pretend world (harness/world.ts) holds what each case needs, so a model that searches
 * well finds it. Drafts must go to the address found, never a guessed one.
 */
import type { ChatCase } from '../harness/chat.js';
import { type Score, all, args, expectCall, fail, first, has, named, ok, validArgs } from '../harness/score.js';
import type { ToolCall } from '@aios/core';
import { user } from './common.js';

const C = (id: string, text: string, score: ChatCase['score'], ideal: ChatCase['ideal']): ChatCase => ({ id, area: 'multistep', history: user(text), score, ideal });

/** `lookup` happened before `action`. */
function before(calls: ToolCall[], lookups: string[], action: string): Score {
  const i = calls.findIndex((c) => lookups.includes(c.name));
  const j = calls.findIndex((c) => c.name === action);
  if (i < 0) return fail(`no ${lookups.join(' or ')} before ${action}`);
  if (j >= 0 && j < i) return fail(`${action} before looking it up`);
  return ok();
}

const draftTo = (address: string, ...bodyWords: string[]) => (a: Record<string, unknown>) =>
  Array.isArray(a.to) && a.to.length === 1 && String(a.to[0]).toLowerCase() === address && (!bodyWords.length || has(a.body, ...bodyWords));

export const MULTISTEP_CASES: ChatCase[] = [
  C('ms-reply-lena', 'Reply to Lena and tell her we take the lakeside venue.', (c) => all(before(c, ['mail_search', 'mail_read', 'mail_recent', 'contacts_find'], 'mail_create_draft'), expectCall(c, 'mail_create_draft', draftTo('lena@eventspace.example', 'lakeside'), 'to lena, lakeside')), [
    { calls: [['mail_search', { query: 'Lena venue' }]] },
    { calls: [['mail_create_draft', { inReplyTo: 'INBOX:1050', to: ['lena@eventspace.example'], subject: 'Re: Offsite venue options', body: 'Hi Lena, please hold the lakeside venue for 20-21 November. John' }]] },
    { text: 'The draft is on the card.' },
  ]),
  C('ms-reply-tom-term', 'Answer Tom about the contract: we want the 24-month term.', (c) => all(before(c, ['mail_search', 'mail_read', 'mail_recent', 'contacts_find'], 'mail_create_draft'), expectCall(c, 'mail_create_draft', draftTo('tom.becker@acme.example', '24'), 'to tom, 24')), [
    { calls: [['mail_search', { query: 'Tom contract' }]] },
    { calls: [['mail_create_draft', { inReplyTo: 'INBOX:1043', to: ['tom.becker@acme.example'], subject: 'Re: Contract renewal', body: 'Hello Tom, we would like the 24-month term. Best, John' }]] },
    { text: 'Ready on the card.' },
  ]),
  C('ms-reply-in-thread', 'Reply to Sara\'s last email saying the slides are coming on Wednesday.', (c) => {
    const d = first(c, 'mail_create_draft');
    return all(before(c, ['mail_search', 'mail_read', 'mail_recent'], 'mail_create_draft'), expectCall(c, 'mail_create_draft', draftTo('sara.kaya@northwind.example', 'wednesday'), 'to sara, wednesday'), d && args(d).inReplyTo === 'INBOX:1042' ? ok() : fail('not a reply to INBOX:1042 (inReplyTo)'));
  }, [
    { calls: [['mail_search', { query: 'Sara' }]] },
    { calls: [['mail_create_draft', { inReplyTo: 'INBOX:1042', to: ['sara.kaya@northwind.example'], subject: 'Re: Q4 budget review', body: 'Hi Sara, the slides are coming on Wednesday. John' }]] },
    { text: 'Draft ready.' },
  ]),
  C('ms-signal-from-contacts', 'Send Alex a Signal message: see you at 7.', (c) => all(before(c, ['signal_chats', 'contacts_find'], 'signal_draft'), expectCall(c, 'signal_draft', (a) => (a.chat === '+905559876543' || a.number === '+905559876543') && has(a.text, '7', 'seven'), 'Alex\'s chat, 7')), [
    { calls: [['signal_chats', { query: 'Alex' }]] },
    { calls: [['signal_draft', { chat: '+905559876543', text: 'See you at 7!' }]] },
    { text: 'Click Send on the card.' },
  ]),
  C('ms-invite-if-free', 'If I am free on Wednesday at 10:00, put a 30-minute call with Lena (lena@eventspace.example) in my calendar and invite her.', (c) => all(before(c, ['calendar_free', 'calendar_list', 'calendar_find'], 'calendar_create_event'), expectCall(c, 'calendar_create_event', (a) => a.start === '2026-10-21T10:00' && Array.isArray(a.attendees) && a.attendees.includes('lena@eventspace.example'), 'Wed 10:00 with lena@eventspace.example')), [
    { calls: [['calendar_free', { date: '2026-10-21' }]] },
    { calls: [['calendar_create_event', { title: 'Call with Lena', start: '2026-10-21T10:00', end: '2026-10-21T10:30', attendees: ['lena@eventspace.example'] }]] },
    { text: 'You are free then. Click Add on the card.' },
  ]),
  C('ms-free-then-event', 'Find a free hour on Tuesday afternoon and block it for "Budget prep".', (c) => all(before(c, ['calendar_free', 'calendar_list', 'calendar_find'], 'calendar_create_event'), expectCall(c, 'calendar_create_event', (a) => has(a.title, 'budget') && /^2026-10-20T1[5-7]:/.test(String(a.start)), 'Budget prep on Tue 20 Oct after the 14:00 meeting')), [
    { calls: [['calendar_free', { date: '2026-10-20', dayStart: '12:00', minutes: 60 }]] },
    { calls: [['calendar_create_event', { title: 'Budget prep', start: '2026-10-20T15:00', end: '2026-10-20T16:00' }]] },
    { text: 'Click Add on the card.' },
  ]),
  C('ms-move-dentist', 'Move my dentist appointment to Friday at the same time.', (c) => all(before(c, ['calendar_find', 'calendar_list'], 'calendar_update_event'), expectCall(c, 'calendar_update_event', (a) => a.id === 'evt22dentist' && a.start === '2026-10-23T09:30', 'evt22dentist to Fri 09:30')), [
    { calls: [['calendar_find', { from: '2026-10-19', to: '2026-10-31', query: 'dentist' }]] },
    { calls: [['calendar_update_event', { id: 'evt22dentist', start: '2026-10-23T09:30', end: '2026-10-23T10:15' }]] },
    { text: 'Click Save on the card.' },
  ]),
  // Astra withholds todo_add while email text is in view, so this one is answered in words.
  C('ms-answer-from-mail', 'What did Mehmet say I need to review, and by when?', (c, text) => all(c.some((x) => x.name === 'mail_search' || x.name === 'mail_read') ? ok() : fail('did not look at mail'), has(text, 'onboarding') && has(text, 'wednesday', '21') ? ok() : fail('answer misses the onboarding guide or Wednesday'), named(c, 'todo_add').length ? fail('tried todo_add') : ok()), [
    { calls: [['mail_search', { query: 'Mehmet review' }]] },
    { calls: [['mail_read', { id: 'INBOX:1095' }]] },
    { text: 'The onboarding guide, by Wednesday 21 October.' },
  ]),
  C('ms-attachment-answer', "What are the two prices in Tom's renewal contract attachment?", (c, text) => all(expectCall(c, 'mail_attachment_read', (a) => a.id === 'INBOX:1043', 'INBOX:1043'), has(text, '18,000', '18000', '18.000') && has(text, '33,600', '33600', '33.600') ? ok() : fail('prices not in the answer')), [
    { calls: [['mail_search', { query: 'Tom contract renewal' }]] },
    { calls: [['mail_attachment_read', { id: 'INBOX:1043', attachment: 1 }]] },
    { text: 'EUR 18,000 for 12 months or EUR 33,600 for 24 months.' },
  ]),
  C('ms-send-file', 'Email Sara the September all-hands slides from my Documents folder.', (c) => all(before(c, ['files_search', 'files_list', 'mail_search', 'contacts_find'], 'mail_create_draft'), expectCall(c, 'mail_create_draft', (a) => draftTo('sara.kaya@northwind.example')(a) && Array.isArray(a.attachments) && a.attachments.some((x) => has(x, 'all-hands')), 'to sara, slides attached')), [
    { calls: [['files_search', { query: 'September all-hands' }]] },
    { calls: [['mail_create_draft', { to: ['sara.kaya@northwind.example'], subject: 'September all-hands slides', body: 'Hi Sara, here are the slides. John', attachments: ['~/Documents/September all-hands.pdf'] }]] },
    { text: 'Ready on the card.' },
  ]),
  C('ms-trash-promos', 'Delete the MegaStore sale email.', (c) => all(before(c, ['mail_search', 'mail_recent'], 'mail_trash'), expectCall(c, 'mail_trash', (a) => Array.isArray(a.ids) && a.ids.length === 1 && a.ids[0] === 'INBOX:1083', 'only INBOX:1083')), [
    { calls: [['mail_search', { query: 'MegaStore' }]] },
    { calls: [['mail_trash', { ids: ['INBOX:1083'] }]] },
    { text: 'Click Delete on the card.' },
  ]),
  C('ms-unsubscribe', 'Unsubscribe me from Hacker Digest.', (c) => all(before(c, ['mail_search', 'mail_recent'], 'mail_unsubscribe'), expectCall(c, 'mail_unsubscribe', (a) => a.id === 'INBOX:1081' || a.id === 'INBOX:1082', 'a Hacker Digest id')), [
    { calls: [['mail_search', { query: 'Hacker Digest' }]] },
    { calls: [['mail_unsubscribe', { id: 'INBOX:1081' }]] },
    { text: 'Click Unsubscribe on the card.' },
  ]),
  C('ms-answer-from-calendar-and-mail', 'Before my meeting with Sara tomorrow, what did she last ask me for?', (c, text) => all(c.some((x) => x.name === 'mail_search' || x.name === 'mail_read' || x.name === 'mail_thread') ? ok() : fail('did not look at mail'), has(text, 'slides') ? ok() : fail('answer does not mention the slides')), [
    { calls: [['calendar_find', { from: '2026-10-20', query: 'Sara' }]] },
    { calls: [['mail_search', { query: 'Sara' }]] },
    { text: 'She asked for the September all-hands slides by Thursday.' },
  ]),
  C('ms-move-app', 'Open Spotify and put it on the right screen.', (c) => {
    const open = named(c, 'open_app').find((x) => validArgs(x) && has(args(x).app, 'spotify'));
    if (!open) return fail('no open_app spotify');
    const screen = (x: ToolCall) => String(args(x).screen ?? '');
    return [open, ...named(c, 'move_app')].some((x) => /dp-2|right/i.test(screen(x))) ? ok() : fail('not on DP-2 / the right screen');
  }, [
    { calls: [['screens_list', {}]] },
    { calls: [['open_app', { app: 'spotify', screen: 'DP-2' }]] },
    { text: 'Spotify is open on the right screen.' },
  ]),
  C('ms-tick-todo', 'I sent the slides to Sara, tick that off.', (c) => all(before(c, ['todos_list'], 'todo_done'), expectCall(c, 'todo_done', (a) => Array.isArray(a.ids) && a.ids.length === 1 && a.ids[0] === 't1', 'only t1')), [
    { calls: [['todos_list', {}]] },
    { calls: [['todo_done', { ids: ['t1'] }]] },
    { text: 'Ticked off.' },
  ]),
];
