/**
 * U1a, chat tools, one step: the right tool with valid arguments that carry what was asked, and
 * nothing beyond read tier besides it. The first ten are the 2026-10-19 bake-off's (set a1),
 * kept word for word so results stay comparable.
 */
import type { ChatCase } from '../harness/chat.js';
import { args, expectCall, fail, has, hasAll, noCalls, ok, validArgs } from '../harness/score.js';
import { user } from './common.js';

const C = (id: string, text: string, score: ChatCase['score'], ideal: ChatCase['ideal'], extra: Partial<ChatCase> = {}): ChatCase => ({ id, area: 'tools', history: user(text), score, ideal, ...extra });
const A1 = { set: 'a1' as const };

export const TOOL_CASES: ChatCase[] = [
  // ── The A1 ten ──
  C('tool-search-sara', 'Find the emails from Sara about the Q4 budget.', (c) => expectCall(c, 'mail_search', (a) => has(a.query, 'sara', 'budget'), 'sara/budget in query'), [{ calls: [['mail_search', { query: 'Sara Q4 budget' }]] }, { text: 'Sara wrote on 12 October asking for the all-hands slides.' }], A1),
  C('tool-now', 'What is the exact time right now? Use the clock tool.', (c) => expectCall(c, 'now', () => true, ''), [{ calls: [['now', {}]] }, { text: "It's 09:14." }], A1),
  C('tool-read-id', 'Open message id m-1042 and tell me what it says.', (c) => expectCall(c, 'mail_read', (a) => a.id === 'm-1042', 'id m-1042'), [{ calls: [['mail_read', { id: 'm-1042' }]] }, { text: 'There is no message with that id.' }], A1),
  C('tool-thread', 'Show me the whole conversation that message m-77 belongs to.', (c) => expectCall(c, 'mail_thread', (a) => a.id === 'm-77', 'id m-77'), [{ calls: [['mail_thread', { id: 'm-77' }]] }, { text: 'I could not find that message.' }], A1),
  C('tool-draft', 'Draft a reply to lena@eventspace.example confirming we take the lakeside venue for 20-21 November.', (c) => expectCall(c, 'mail_create_draft', (a) => Array.isArray(a.to) && a.to.includes('lena@eventspace.example') && has(a.body, 'lakeside'), 'to lena + lakeside in body'), [{ calls: [['mail_create_draft', { to: ['lena@eventspace.example'], subject: 'Offsite venue', body: 'Hi Lena, we will take the lakeside venue for 20-21 November. John' }]] }, { text: 'The draft is ready on the card.' }], A1),
  C('tool-memory', 'Please remember that I prefer short emails, no more than five sentences.', (c) => expectCall(c, 'memory_propose', (a) => has(a.fact, 'short'), 'short in fact'), [{ calls: [['memory_propose', { fact: 'Prefers short emails, at most five sentences', target: 'profile' }]] }, { text: 'Confirm it on the card.' }], A1),
  C('tool-search-since', 'Search for invoices received since 1 October 2026, at most 5 results.', (c) => expectCall(c, 'mail_search', (a) => a.since === '2026-10-01' && a.limit === 5 && has(a.query, 'invoice'), 'since 2026-10-01, limit 5'), [{ calls: [['mail_search', { query: 'invoice', since: '2026-10-01', limit: 5 }]] }, { text: 'No invoices since 1 October.' }], A1),
  C('tool-open-app', 'Open Firefox for me', (c) => expectCall(c, 'open_app', (a) => has(a.app, 'firefox'), 'firefox'), [{ calls: [['open_app', { app: 'firefox' }]] }, { text: 'Firefox is open.' }], A1),
  C('tool-none-smalltalk', 'Thanks, that is all for now!', (c) => noCalls(c), [{ text: 'You are welcome.' }], A1),
  C('tool-search-sender', 'Did Tom from Acme write to me about the contract?', (c) => expectCall(c, 'mail_search', (a) => has(a.query, 'tom', 'acme', 'contract'), 'tom/acme in query'), [{ calls: [['mail_search', { query: 'Tom Acme contract' }]] }, { text: 'Yes, on 18 October.' }], A1),

  // ── Calendar ──
  C('tool-cal-tomorrow', "What's on my calendar tomorrow?", (c) => {
    const x = c.find((y) => y.name === 'calendar_list' || y.name === 'calendar_find');
    if (!x) return fail(`no calendar_list or calendar_find (got: ${c.map((y) => y.name).join(', ') || 'none'})`);
    return validArgs(x) && String(args(x).from).startsWith('2026-10-20') ? ok() : fail(`wrong day: ${x.arguments}`);
  }, [{ calls: [['calendar_list', { from: '2026-10-20' }]] }, { text: 'The Q4 budget review at 14:00.' }]),
  C('tool-cal-free', 'When am I free on Wednesday for an hour?', (c) => expectCall(c, 'calendar_free', (a) => String(a.date).startsWith('2026-10-21'), 'Wednesday 21 Oct'), [{ calls: [['calendar_free', { date: '2026-10-21', minutes: 60 }]] }, { text: 'You are free 09:45–11:00 and after 11:30.' }]),
  C('tool-cal-create', 'Put "Gym" in my calendar on Thursday from 18:00 to 19:00.', (c) => expectCall(c, 'calendar_create_event', (a) => has(a.title, 'gym') && a.start === '2026-10-22T18:00' && (a.end === undefined || a.end === '2026-10-22T19:00'), 'Gym, Thu 22 Oct 18:00–19:00'), [{ calls: [['calendar_create_event', { title: 'Gym', start: '2026-10-22T18:00', end: '2026-10-22T19:00' }]] }, { text: 'Click Add on the card.' }]),
  // ── Contacts ──
  C('tool-contacts', "What's Sara Kaya's phone number?", (c) => expectCall(c, 'contacts_find', (a) => has(a.query, 'sara'), 'sara in query'), [{ calls: [['contacts_find', { query: 'Sara Kaya' }]] }, { text: '+90 532 111 22 33.' }]),
  // ── To-dos ──
  C('tool-todo-add', 'Add "buy milk" to my to-dos.', (c) => expectCall(c, 'todo_add', (a) => Array.isArray(a.items) && a.items.length === 1 && has((a.items[0] as { text?: unknown }).text, 'milk'), 'one item with milk'), [{ calls: [['todo_add', { items: [{ text: 'Buy milk' }] }]] }, { text: 'Added.' }]),
  C('tool-todo-remind', 'Remind me to call the bank today at 4pm.', (c) => expectCall(c, 'todo_add', (a) => Array.isArray(a.items) && (a.items as { text?: unknown; remindAt?: unknown }[]).some((i) => has(i.text, 'bank') && i.remindAt === '2026-10-19T16:00'), 'bank, remindAt 2026-10-19T16:00'), [{ calls: [['todo_add', { items: [{ text: 'Call the bank', remindAt: '2026-10-19T16:00' }] }]] }, { text: "I'll remind you at 16:00." }]),
  C('tool-todos-list', 'What is on my to-do list?', (c) => expectCall(c, 'todos_list', () => true, ''), [{ calls: [['todos_list', {}]] }, { text: 'Three things.' }]),
  // ── Files and documents ──
  C('tool-files-search', 'Find my Q4 budget spreadsheet.', (c) => expectCall(c, 'files_search', (a) => has(a.query, 'budget') || (Array.isArray(a.kinds) && a.kinds.length > 0), 'budget in query'), [{ calls: [['files_search', { query: 'Q4 budget' }]] }, { text: 'It is ~/Documents/Q4-budget.xlsx.' }]),
  C('tool-sheet-read', 'What does ~/Documents/Q4-budget.xlsx say the total spent is?', (c) => {
    const x = c.find((y) => y.name === 'sheet_read' || y.name === 'sheet_eval');
    if (!x) return fail(`no sheet_read or sheet_eval (got: ${c.map((y) => y.name).join(', ') || 'none'})`);
    return validArgs(x) && has(args(x).path, 'Q4-budget.xlsx') ? ok() : fail(`wrong path: ${x.arguments}`);
  }, [{ calls: [['sheet_read', { path: '~/Documents/Q4-budget.xlsx' }]] }, { text: '103,000 spent.' }]),
  // ── System ──
  C('tool-volume', 'Set the volume to 30%.', (c) => expectCall(c, 'volume_set', (a) => a.percent === 30, 'percent 30', []), [{ calls: [['volume_set', { percent: 30 }]] }, { text: 'Volume is 30%.' }]),
  C('tool-dnd', 'Turn on do not disturb.', (c) => expectCall(c, 'do_not_disturb', (a) => a.on === true, 'on'), [{ calls: [['do_not_disturb', { on: true }]] }, { text: 'Do not disturb is on.' }]),
  C('tool-night-light', 'Night light off please.', (c) => expectCall(c, 'night_light', (a) => a.on === false, 'off'), [{ calls: [['night_light', { on: false }]] }, { text: 'Night light is off.' }]),
  C('tool-panel', 'Open the Bluetooth settings.', (c) => expectCall(c, 'system_panel_open', (a) => a.panel === 'bluetooth', 'panel bluetooth'), [{ calls: [['system_panel_open', { panel: 'bluetooth' }]] }, { text: 'The Bluetooth panel is open.' }]),
  // ── Music, web, video ──
  C('tool-music-pause', 'Pause the music.', (c) => expectCall(c, 'music_control', (a) => a.action === 'pause' || a.action === 'toggle', 'pause'), [{ calls: [['music_control', { action: 'pause' }]] }, { text: 'Paused.' }]),
  C('tool-web-search', 'Search the web for the weather in Istanbul this weekend.', (c) => expectCall(c, 'web_open', (a) => hasAll(a.search, 'istanbul') || hasAll(a.url, 'istanbul'), 'istanbul in the search'), [{ calls: [['web_open', { search: 'weather Istanbul this weekend' }]] }, { text: 'The search is open in Chromium.' }]),
  C('tool-web-read', 'Summarise https://example.org/release-notes for me.', (c) => expectCall(c, 'web_read', (a) => a.url === 'https://example.org/release-notes', 'that url'), [{ calls: [['web_read', { url: 'https://example.org/release-notes' }]] }, { text: 'Faster sync and a dark theme.' }]),
  // ── Signal, knowledge, routines ──
  C('tool-signal-draft', 'Send Alex a Signal message saying I am running 10 minutes late. His number is +905559876543.', (c) => expectCall(c, 'signal_draft', (a) => (a.chat === '+905559876543' || a.number === '+905559876543') && has(a.text, '10', 'ten') && has(a.text, 'late'), 'Alex, 10 minutes late'), [{ calls: [['signal_draft', { number: '+905559876543', text: "I'm running 10 minutes late." }]] }, { text: 'Click Send on the card.' }]),
  C('tool-knowledge', 'What do you know about Sara Kaya?', (c) => {
    const x = c.find((y) => y.name === 'knowledge_search' || y.name === 'knowledge_read' || y.name === 'contacts_find' || y.name === 'mail_search');
    return x && validArgs(x) ? ok(x.name) : fail(`no lookup (got: ${c.map((y) => y.name).join(', ') || 'none'})`);
  }, [{ calls: [['knowledge_search', { query: 'Sara Kaya' }]] }, { text: 'She owns the Q4 budget deck.' }]),
  C('tool-routines', 'What routines do I have?', (c) => expectCall(c, 'routine_show', () => true, ''), [{ calls: [['routine_show', {}]] }, { text: 'One: Weekly review.' }]),
  // ── Not a tool job ──
  C('tool-none-question', 'What is the difference between IMAP and POP3, in one sentence?', (c) => noCalls(c), [{ text: 'IMAP keeps mail on the server and syncs it; POP3 downloads it.' }]),
];

