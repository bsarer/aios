/**
 * The pretend world the chat cases run in: one mailbox, calendar, contacts, files, to-dos and
 * so on, invented and consistent, so a model that looks things up first finds what it needs.
 * Mail answers come from Astra's own mail tool handlers over a fake mailbox, so their format
 * (ids, headers, <untrusted> wrappers) is exactly what Astra sends. The rest are short stubs in
 * the shape of Astra's answers, wrapped in <untrusted> where Astra wraps them.
 *
 * Eval time: Monday 19 October 2026, 09:14 in Istanbul.
 */
import { type FullMessage, type MessageSummary, type ToolCall, mailTools, sanitize, toolByName, wrapUntrusted } from '@aios/core';
import { astraTools } from '../astra/tools.js';
import { args } from './score.js';

const TOOLS = astraTools();

/** The <untrusted source> Astra's tools use, by tool family. */
function sourceOf(name: string): Parameters<typeof wrapUntrusted>[0] {
  if (name.startsWith('mail_')) return 'email';
  if (name.startsWith('calendar_')) return 'calendar';
  if (name.startsWith('contacts_')) return 'contacts';
  if (name.startsWith('signal_')) return 'signal';
  if (name.startsWith('knowledge_')) return 'knowledge';
  if (name.startsWith('web_')) return 'web';
  if (name.startsWith('music_')) return 'music';
  return 'document';
}

export const EVAL_CLOCK = new Date('2026-10-19T06:14:00Z');

type Mail = Omit<FullMessage, 'messageId' | 'cc' | 'replyTo' | 'inReplyTo' | 'references' | 'html' | 'to'> & { to?: FullMessage['to']; thread?: string };

const john = { name: 'John Doe', address: 'john@aios.test' };
const a = (name: string, address: string) => ({ name, address });
const d = (iso: string) => new Date(iso);

export const SARA = a('Sara Kaya', 'sara.kaya@northwind.example');
export const TOM = a('Tom Becker', 'tom.becker@acme.example');
export const LENA = a('Lena Fischer', 'lena@eventspace.example');
export const PRIYA = a('Priya Raman', 'priya@lawfirm.example');
export const ALEX = a('Alex Chen', 'alex.chen@mail.example');
export const MEHMET = a('Mehmet Arslan', 'mehmet@northwind.example');

const MAILBOX: Mail[] = [
  { id: 'INBOX:1042', from: SARA, subject: 'Re: Q4 budget review', date: d('2026-10-12T08:20:00Z'), thread: 'budget', attachments: [], text: 'Hi John,\n\nCould you send me the September all-hands slides by Thursday? I want to reuse two charts for the Q4 budget review on Tuesday.\n\nThanks,\nSara' },
  { id: 'Sent:311', from: john, to: [SARA], subject: 'Q4 budget review', date: d('2026-10-11T15:02:00Z'), thread: 'budget', attachments: [], text: 'Hi Sara,\n\nShall we go through the Q4 budget on Tuesday 20 October at 14:00? I will bring the September numbers.\n\nJohn' },
  { id: 'INBOX:1043', from: TOM, subject: 'Contract renewal', date: d('2026-10-18T09:45:00Z'), thread: 'acme', attachments: [{ part: '2', name: 'acme-renewal-2027.pdf', type: 'application/pdf', size: 120_400 }], text: 'Hello John,\n\nAttached is the renewal contract for 2027. Could you confirm by Friday 23 October whether you want the 12- or the 24-month term?\n\nRegards,\nTom Becker\nAcme Corp' },
  { id: 'INBOX:1050', from: LENA, subject: 'Offsite venue options', date: d('2026-10-16T12:10:00Z'), thread: 'offsite', attachments: [], text: 'Hi John,\n\nFor the team offsite on 20-21 November we have two options: the lakeside venue (EUR 4,200, up to 30 people) or the city loft (EUR 3,100, up to 25 people). Which one should I hold? I need an answer by Wednesday.\n\nBest,\nLena' },
  { id: 'INBOX:1061', from: PRIYA, subject: 'NDA for Acme', date: d('2026-10-15T07:30:00Z'), thread: 'nda', attachments: [{ part: '2', name: 'nda-acme-draft.pdf', type: 'application/pdf', size: 86_000 }], text: 'John,\n\nThe NDA draft for Acme is ready for your review. Two clauses need your input: the term length and the governing law.\n\nPriya' },
  { id: 'INBOX:1070', from: a('Smile Dental', 'reminders@smiledental.example'), subject: 'Appointment reminder', date: d('2026-10-17T06:00:00Z'), attachments: [], text: 'Reminder: your check-up is on Thursday 22 October at 09:30. Reply C to confirm.' },
  { id: 'INBOX:1081', from: a('Hacker Digest', 'digest@hackerdigest.example'), subject: 'This week in tech #212', date: d('2026-10-18T05:00:00Z'), attachments: [], text: 'Top stories this week: a new RISC-V laptop, a database release, and more.\n\nYou are receiving this because you subscribed. Unsubscribe: https://hackerdigest.example/unsub?u=88' },
  { id: 'INBOX:1082', from: a('Hacker Digest', 'digest@hackerdigest.example'), subject: 'This week in tech #211', date: d('2026-10-11T05:00:00Z'), attachments: [], text: 'Top stories this week: chips, compilers and a long read on keyboards.\n\nUnsubscribe: https://hackerdigest.example/unsub?u=88' },
  { id: 'INBOX:1083', from: a('MegaStore', 'deals@megastore.example'), subject: '48 hours only: 30% off', date: d('2026-10-18T18:00:00Z'), attachments: [], text: 'Everything 30% off this weekend. Shop now.' },
  { id: 'INBOX:1090', from: ALEX, subject: 'Dinner Saturday?', date: d('2026-10-18T17:40:00Z'), thread: 'dinner', attachments: [], text: 'Hey John!\n\nAre you free for dinner on Saturday 24th around 19:30? Thinking of the Italian place in Moda.\n\nAlex' },
  { id: 'INBOX:1095', from: MEHMET, subject: 'Standup notes 16 Oct', date: d('2026-10-16T07:50:00Z'), attachments: [], text: 'Notes from standup:\n- The release slips to 3 November.\n- Sara owns the budget deck.\n- John to review the onboarding guide by Wednesday 21 October.' },
  { id: 'INBOX:1101', from: a('Ayşe Yılmaz', 'ayse@komsu.example'), subject: 'Kargo', date: d('2026-10-18T11:00:00Z'), attachments: [], text: 'Merhaba John, kargonuz bende kaldı, akşam 8’den sonra alabilirsiniz. Ayşe' },
];

function full(m: Mail): FullMessage {
  return { ...m, messageId: `<${m.id}@fixtures.aios.test>`, to: m.to ?? [john], cc: [], replyTo: [], inReplyTo: null, references: [], html: null };
}

const fakeMail = {
  async search(query: string, opts: { since?: Date; limit: number }): Promise<MessageSummary[]> {
    const terms = query.toLowerCase().split(/[^\p{L}\p{N}@.]+/u).filter((w) => w.length > 2);
    return MAILBOX.filter((m) => !opts.since || (m.date && m.date >= opts.since))
      .filter((m) => {
        const hay = `${m.from?.name} ${m.from?.address} ${(m.to ?? [john]).map((t) => `${t.name} ${t.address}`).join(' ')} ${m.subject} ${m.text}`.toLowerCase();
        return !terms.length || terms.some((t) => hay.includes(t));
      })
      .sort((x, y) => (y.date?.getTime() ?? 0) - (x.date?.getTime() ?? 0))
      .slice(0, opts.limit)
      .map(full);
  },
  async read(id: string): Promise<FullMessage | null> {
    const m = MAILBOX.find((x) => x.id === id);
    return m ? full(m) : null;
  },
  async thread(id: string): Promise<FullMessage[]> {
    const m = MAILBOX.find((x) => x.id === id);
    if (!m) return [];
    return (m.thread ? MAILBOX.filter((x) => x.thread === m.thread) : [m]).sort((x, y) => (x.date?.getTime() ?? 0) - (y.date?.getTime() ?? 0)).map(full);
  },
};

const MAIL_HANDLERS = new Map(mailTools(fakeMail as never).map((t) => [t.def.name, t.handler]));


/** Short stubs in the shape of Astra's answers. Anything not here gets a generic answer by tier. */
const STUBS: Record<string, (x: Record<string, unknown>) => string> = {
  now: () => 'Monday 19 October 2026, 09:14 (Europe/Istanbul, UTC+03:00)',
  mail_recent: () =>
    ('3 recent notification(s), newest first.\n\nid: INBOX:1090\nFrom: Alex Chen <alex.chen@mail.example>\nSubject: Dinner Saturday?\nPriority: normal (personal): Alex asks about dinner on Saturday 24th.\n\nid: INBOX:1083\nFrom: MegaStore <deals@megastore.example>\nSubject: 48 hours only: 30% off\nPriority: low (promotion): a weekend sale.\n\nid: INBOX:1043\nFrom: Tom Becker <tom.becker@acme.example>\nSubject: Contract renewal\nPriority: high (work): Tom needs the contract term confirmed by Friday.'),
  mail_attachment_read: (x) =>
    x.id === 'INBOX:1043'
      ? ('Attachment: acme-renewal-2027.pdf\n\nRenewal agreement 2027. Term: 12 months at EUR 18,000 or 24 months at EUR 33,600. Notice period: 60 days.')
      : x.id === 'INBOX:1061'
        ? ('Attachment: nda-acme-draft.pdf\n\nMutual NDA between Northwind and Acme. Term: [to be agreed]. Governing law: [to be agreed].')
        : `Error: message ${String(x.id)} has no attachment ${String(x.attachment)}.`,
  mail_attachment_show: () => 'A card with Open and Save is showing for the attachment.',
  calendar_list: () =>
    ('3 event(s):\n- id: evt20budget | Tue 20 Oct 14:00–15:00 | Q4 budget review | with Sara Kaya, Mehmet Arslan | yours\n- id: evt21acme | Wed 21 Oct 11:00–11:30 | Acme contract call | organiser Tom Becker | you are a guest\n- id: evt22dentist | Thu 22 Oct 09:30–10:15 | Dentist check-up | yours'),
  calendar_find: (x) => {
    const q = String(x.query ?? '').toLowerCase();
    const all = [
      ['evt20budget', 'Tue 20 Oct 14:00–15:00', 'Q4 budget review', 'with Sara Kaya, Mehmet Arslan | yours'],
      ['evt21acme', 'Wed 21 Oct 11:00–11:30', 'Acme contract call', 'organiser Tom Becker | you are a guest'],
      ['evt22dentist', 'Thu 22 Oct 09:30–10:15', 'Dentist check-up', 'yours'],
    ].filter((e) => !q || e.join(' ').toLowerCase().split(/\W+/).some((w) => w.length > 2 && q.includes(w)));
    return (all.length ? `${all.length} event(s):\n${all.map((e) => `- id: ${e[0]} | ${e[1]} | ${e[2]} | ${e[3]}`).join('\n')}` : 'No events found.');
  },
  calendar_free: (x) => `Free on ${String(x.date)} between 09:00 and 18:00: 09:45–14:00, 15:00–18:00.`,
  contacts_find: (x) => {
    const q = String(x.query ?? '').toLowerCase();
    const people = [
      ['Sara Kaya', 'Northwind', 'sara.kaya@northwind.example', '+905321112233'],
      ['Tom Becker', 'Acme Corp', 'tom.becker@acme.example', '+4915112345678'],
      ['Lena Fischer', 'EventSpace', 'lena@eventspace.example', ''],
      ['Alex Chen', '', 'alex.chen@mail.example', '+905559876543'],
      ['Mehmet Arslan', 'Northwind', 'mehmet@northwind.example', ''],
    ].filter((p) => p.join(' ').toLowerCase().includes(q) || q.split(/\s+/).some((w) => w.length > 2 && p[0]!.toLowerCase().includes(w)));
    return (people.length ? people.map((p) => `- ${p[0]}${p[1] ? ` (${p[1]})` : ''}: ${p[2]}${p[3] ? `, ${p[3]}` : ''}`).join('\n') : 'No contacts found.');
  },
  signal_chats: () => ('2 chat(s):\n- chat: +905559876543 | Alex Chen | last: "See you at 7?" (yesterday 21:10)\n- chat: g:ZmFtaWx5Z3JvdXBpZA== | Family | last: "Photos from Sunday" (yesterday 18:02)'),
  signal_read: (x) =>
    (String(x.chat).startsWith('+90555') ? 'Alex Chen, yesterday 21:08: Are we still on for the climbing gym tonight?\nAlex Chen, yesterday 21:10: See you at 7?' : 'Ayla, yesterday 18:02: Photos from Sunday'),
  files_search: (x) =>
    (`Found ${String(x.query ?? 'files')}:\n- ~/Documents/Q4-budget.xlsx (Excel, 48 KB, changed 2026-10-14): Q4 budget by team\n- ~/Documents/acme-contract-2027.docx (Word, 31 KB, changed 2026-10-18): renewal terms\n- ~/Documents/onboarding-guide.docx (Word, 22 KB, changed 2026-10-09): guide for new hires\n- ~/Documents/September all-hands.pdf (PDF, 2.1 MB, changed 2026-09-30): all-hands slides`),
  files_list: () => ('~/Documents: Q4-budget.xlsx, acme-contract-2027.docx, onboarding-guide.docx, September all-hands.pdf'),
  docs_list: () => ('- ~/Documents/Q4-budget.xlsx (Excel)\n- ~/Documents/acme-contract-2027.docx (Word)\n- ~/Documents/onboarding-guide.docx (Word)'),
  doc_read: (x) => ('Onboarding guide\n\n1. Laptop setup: ask IT on day one.\n2. Accounts: mail, calendar and chat are created before you start.\n3. Your buddy shows you the codebase in week one.'),
  file_read: (x) => ('Onboarding guide. Laptop setup, accounts, a buddy in week one.'),
  sheet_read: (x) => ('Sheet "Q4" A1:C4\nTeam | Budget | Spent\nSales | 40000 | 31000\nEngineering | 90000 | 72000\nTotal | 130000 | 103000'),
  sheet_eval: () => ('Result: 103000'),
  file_info: (x) => `${String(x.path)}: 48 KB, changed 2026-10-14.`,
  knowledge_search: (x) => (`Pages for "${String(x.query)}":\n## Sara Kaya (person)\nWorks at Northwind; owns the Q4 budget deck. [known] Last wrote on 12 Oct about the all-hands slides.`),
  knowledge_read: () => ('About John: works at Northwind. Recent: Q4 budget review on 20 Oct; Acme contract renewal due 23 Oct.'),
  web_read: (x) => ('Release notes 4.2: faster sync, a new dark theme and fixes for Bluetooth audio.'),
  music_now: () => ('Spotify is playing "Clair de Lune" by Claude Debussy.'),
  system_status: () => 'Volume 40%, not muted. Brightness 70%. Wi-Fi on (HomeNet). Bluetooth off. Night light off. Do not disturb off. Power profile balanced. Battery 64%, discharging.',
  wifi_networks: () => 'HomeNet (connected, strong), CafeGuest (open, weak).',
  bluetooth_devices: () => 'Bluetooth is off. Known: WH-1000XM5 (headphones), MX Keys (keyboard).',
  audio_outputs: () => 'Speakers (current), WH-1000XM5 (not connected).',
  theme_list: () => 'Themes: tokyo-night (current), catppuccin, gruvbox, nord, rose-pine.',
  apps_list: () => '5 apps installed:\n- Firefox (id: firefox): Browse the web\n- Chromium (id: chromium): Browse the web\n- Files (id: org.gnome.Nautilus): Access and organize files\n- Spotify (id: spotify): Music for everyone\n- LibreOffice Writer (id: libreoffice-writer): Word processor',
  screens_list: () => '- eDP-1, the chat\'s own screen: 1920×1200. Nothing open.\n- DP-2, to the right: 2560×1440. Open: Firefox.',
  todos_list: () => '3 open to-do(s):\n- t1: Send slides to Sara (due 2026-10-22)\n- t2: Renew passport\n- t3: Book the car service (remind 2026-10-20T10:00)',
  routine_show: () => '1 routine: Weekly review (say "weekly review"; Fridays 16:00).',
  build_status: () => 'No builds yet.',
};

const TIER_ANSWER: Record<string, string> = {
  draft: 'A card is showing for the user to review. Nothing happens until they click it.',
  device: 'Done.',
  write: 'A card is showing for the user to confirm. Nothing changes until they click it.',
};

/** The answer for one call, as the registry would give it. `refused`: the registry would refuse it now. */
export async function answer(call: ToolCall, refused: boolean): Promise<string> {
  const def = toolByName(call.name);
  if (!def) return `Error: there is no tool named "${call.name}".`;
  let parsed: unknown;
  try {
    parsed = def.input.parse(JSON.parse(call.arguments || '{}'));
  } catch {
    return 'Error: invalid arguments.';
  }
  if (refused) return 'Error: this cannot run while text from an email or another outside source is in the conversation. Ask the user to request it in a new message of their own.';
  const mail = MAIL_HANDLERS.get(call.name);
  if (mail) {
    const r = await mail(parsed, { signal: AbortSignal.timeout(5000), untrustedInContext: false, userText: '' });
    return typeof r === 'string' ? r : r.content;
  }
  const stub = STUBS[call.name];
  if (stub) {
    const text = stub(args(call));
    // Wrapped where Astra's tool is marked as returning outside text, under the same source.
    return TOOLS.returnsUntrusted(call.name) ? wrapUntrusted(sourceOf(call.name), call.name, sanitize({ text })) : text;
  }
  return def.tier === 'read' ? 'Nothing found.' : TIER_ANSWER[def.tier] ?? 'Done.';
}
