/**
 * WebSocket protocol between aios-core and the chat UI. Both sides validate with
 * these schemas; the reducer at the bottom is the UI's single source of chat state.
 */
import { z } from 'zod';

/** W1: the system features that can be pinned as tiles along the bottom of the chat screen. */
export const WIDGET_KINDS = ['checkup', 'brief', 'todos', 'focus'] as const;
export const WidgetKind = z.enum(WIDGET_KINDS);
export type WidgetKind = z.infer<typeof WidgetKind>;

// ── Chat items (what the UI renders) ─────────────────────────────────────────

/** One triaged email in a new-mail notification. from/subject/summary come from email: show as plain text only. */
export const MailRow = z.strictObject({
  id: z.string(),
  from: z.string(),
  subject: z.string(),
  summary: z.string(),
  urgency: z.enum(['low', 'normal', 'high']),
  needsReply: z.boolean(),
  ignored: z.boolean().optional(),
  /** Moved to Trash from a mail action card's click (shown greyed, like ignored). */
  trashed: z.boolean().optional(),
  /** When the email was sent (its Date header, else when it arrived), ms. Shown in the inbox. */
  date: z.number().optional(),
});
export type MailRow = z.infer<typeof MailRow>;

/** A Signal chat: "+905551234567", "u:<uuid>" (no number shared) or "g:<group id>". Checked by code before it is shown or sent back. */
export const SIGNAL_CHAT_ID = /^(\+[1-9]\d{6,14}|u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|g:[A-Za-z0-9+/_-]{8,120}={0,2})$/i;

/**
 * SG1: one new Signal message in a notification, for the side rail. name, sender and text are
 * chosen by whoever wrote them: show as plain text only. The chat id is checked by code, and is
 * the only part a button sends back ("Read my Signal chat <id>").
 */
export const SignalRow = z.strictObject({
  /** The chat, the sender and signal-cli's timestamp: one per message. */
  id: z.string().max(400),
  chat: z.string().regex(SIGNAL_CHAT_ID),
  kind: z.enum(['person', 'group']),
  /** The person's or group's name, one short line. */
  name: z.string().max(80),
  /** Who wrote it, in a group; empty for a person's own chat. */
  sender: z.string().max(80),
  /** The start of the message, one line. */
  text: z.string().max(300),
  attachments: z.int().min(0),
  /** When it was sent, ms. */
  date: z.number(),
});
export type SignalRow = z.infer<typeof SignalRow>;

/** L1: one file the morning review suggests removing. Names come from anywhere: plain text only. */
export const CleanupFile = z.strictObject({
  n: z.int().min(1),
  name: z.string(),
  folder: z.string(),
  /** Written by code, e.g. "2.4 GB" and "last used 14 Mar". */
  size: z.string(),
  lastUsed: z.string(),
  /** Why, from the local model (or code): plain text only. */
  reason: z.string(),
  /** sha256 of the file's path, size and modification time; the click echoes it back. */
  hash: z.string(),
  state: z.enum(['pending', 'running', 'trashed', 'kept', 'failed']),
  result: z.string().optional(),
});
export type CleanupFile = z.infer<typeof CleanupFile>;

/** L1: one open window the morning review suggests closing. Titles come from web pages and apps: plain text only. */
export const CleanupApp = z.strictObject({
  n: z.int().min(1),
  name: z.string(),
  title: z.string(),
  /** Written by code, e.g. "1.2 GB" and "not used for 3 days". */
  memory: z.string().optional(),
  idle: z.string(),
  reason: z.string(),
  /** sha256 of the window's address, class and process; the click echoes it back. */
  hash: z.string(),
  state: z.enum(['pending', 'running', 'closed', 'kept', 'failed']),
  result: z.string().optional(),
});
export type CleanupApp = z.infer<typeof CleanupApp>;

/** T1: one item on a to-do card. The text is the user's own words; still shown as plain text only. */
export const TodoRow = z.strictObject({
  todoId: z.string(),
  text: z.string(),
  /** Written by code from the checked time, e.g. "Today, Sat 7 Nov, 16:00". */
  when: z.string().optional(),
  /** Written by code, e.g. "Mon 10 Nov". */
  due: z.string().optional(),
  /** sha256 of the item as the card shows it; a click echoes it back. */
  hash: z.string(),
  state: z.enum(['open', 'done', 'removed']),
  /** Written by code after a click. */
  result: z.string().optional(),
});
export type TodoRow = z.infer<typeof TodoRow>;

/**
 * T1: a to-do card row's buttons. The three snoozes are only on reminder cards: `snooze` is
 * `[todos] snoozeMinutes` (an hour by default), `snooze10` ten minutes, `tomorrow` 9:00 tomorrow.
 */
export const TodoAction = z.enum(['done', 'reopen', 'remove', 'snooze', 'snooze10', 'tomorrow']);
export type TodoAction = z.infer<typeof TodoAction>;

/** T2: one event on the morning brief. Titles come from whoever sent the invite: plain text only. */
export const BriefEvent = z.strictObject({
  /** Written by code, e.g. "09:30–10:00" or "all day". */
  when: z.string(),
  title: z.string(),
  location: z.string().optional(),
});
export type BriefEvent = z.infer<typeof BriefEvent>;

export const ChatItem = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('user'), id: z.string(), text: z.string(), at: z.number() }),
  z.strictObject({
    kind: z.literal('assistant'),
    id: z.string(),
    text: z.string(),
    at: z.number(),
    /** True while tokens are still streaming in. */
    streaming: z.boolean(),
    /** Set when generation was stopped by the user. */
    stopped: z.boolean().optional(),
    /** K4: the user clicked Save to knowledge base on this reply. */
    savedToKnowledge: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal('tool'),
    id: z.string(),
    /** Short human label, e.g. "Checking the time…". */
    label: z.string(),
    state: z.enum(['running', 'done', 'failed']),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('notice'),
    id: z.string(),
    level: z.enum(['info', 'warning', 'error']),
    text: z.string(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('memory'),
    id: z.string(),
    /** The fact or profile line the assistant suggests remembering. */
    text: z.string(),
    target: z.enum(['facts', 'profile']),
    /** 'email' when untrusted email content was in the model's context at the time. */
    source: z.enum(['chat', 'email']),
    /** Only a Save click from the user turns 'pending' into 'saved'. */
    state: z.enum(['pending', 'saved', 'skipped']),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('notification'),
    id: z.string(),
    /** Written by code, never by a model; mail-derived text only appears in `mails`, Signal text only in `signals`. */
    text: z.string(),
    at: z.number(),
    mails: z.array(MailRow).optional(),
    /** SG1: new Signal messages, shown in the side rail beside the inbox. */
    signals: z.array(SignalRow).optional(),
    /** Mail held a while (away, quiet hours, the hourly limit): the chat shows one line for it. */
    catchUp: z.boolean().optional(),
    /** Posted in quiet hours or over `[notifications] maxPerHour` (off unless set): shown in the inbox, never peeks out. */
    quiet: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal('draft'),
    /** Also the draft id the model sees. */
    id: z.string(),
    to: z.array(z.string()),
    subject: z.string(),
    body: z.string(),
    /** Mail id (e.g. INBOX:37) this replies to. */
    inReplyTo: z.string().optional(),
    /** M1: files attached, from the allowed folders. Names come from disk: show as plain text only. */
    attachments: z.array(z.strictObject({ name: z.string(), path: z.string(), bytes: z.number() })).optional(),
    /** sha256 of exactly what is shown, attached files' bytes included; Send echoes it back and only that is sent. */
    hash: z.string(),
    /** Only a Send click moves 'pending' to 'sending'; editing gives a new hash. */
    state: z.enum(['pending', 'sending', 'sent', 'discarded', 'failed']),
    /** Written by code, e.g. a recipient that came from neither the user nor the original email. */
    warnings: z.array(z.string()),
    error: z.string().optional(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('action'),
    /** A change to this computer that waits for a click (S1): Wi-Fi off, switching networks, pairing, forgetting. */
    id: z.string(),
    /** Written by code. Network and device names in it came over the air: show as plain text only. */
    title: z.string(),
    /** Label of the confirm button, e.g. "Turn off". */
    confirm: z.string(),
    /** sha256 of the action and its arguments; the click echoes it back. */
    hash: z.string(),
    /** Only a confirm click moves 'pending' to 'running'. */
    state: z.enum(['pending', 'running', 'done', 'cancelled', 'failed']),
    /** Outcome written by code after it ran. */
    result: z.string().optional(),
    /** S4: a line under the title written by code, e.g. what similar builds cost. */
    note: z.string().optional(),
    /** S4: confirm buttons that each pick an option (a build's spending cap); shown instead of `confirm`. */
    choices: z.array(z.strictObject({ label: z.string(), value: z.string().max(20) })).max(4).optional(),
    /** S4: while running, what it is doing now; the card can be stopped while this is set. */
    progress: z.strictObject({ step: z.string(), startedAt: z.number(), capUsd: z.number().optional() }).optional(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('event'),
    /** C1: a calendar change that waits for a click: create, change or cancel one event. */
    id: z.string(),
    change: z.enum(['create', 'update', 'cancel']),
    /** The event's title. May come from someone else's invite: show as plain text only. */
    title: z.string(),
    /** When, written by code in the user's timezone, e.g. "Mon 2 Nov, 15:00–15:30". */
    when: z.string(),
    /** update: when it was before the change, if the time changes. */
    before: z.string().optional(),
    location: z.string().optional(),
    description: z.string().optional(),
    /** Everyone who gets an invite, update or cancellation email from this click. */
    attendees: z.array(z.string()),
    /** Written by code: an attendee who came from neither the user nor the event, an email in view... */
    warnings: z.array(z.string()),
    /** sha256 of exactly what the card shows; the click echoes it back. */
    hash: z.string(),
    /** Only a confirm click moves 'pending' (or 'failed', to retry) to 'running'. */
    state: z.enum(['pending', 'running', 'done', 'discarded', 'failed']),
    /** Outcome written by code after it ran. */
    result: z.string().optional(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('signal'),
    /** SG1: a Signal message that waits for a Send click. Also the id the model sees. */
    id: z.string(),
    /** Who it goes to. A contact's or group's name can be chosen by them: show as plain text only. */
    to: z.string(),
    /** Written by code: the phone number, or "group" for a group. */
    toDetail: z.string(),
    /** The message, as it will be sent. */
    text: z.string(),
    /** Written by code: a recipient the user didn't name, a message or email in view... */
    warnings: z.array(z.string()),
    /** sha256 of exactly what the card shows and who it goes to; Send echoes it back. */
    hash: z.string(),
    /** Only a Send click moves 'pending' (or 'failed', to retry) to 'sending'. */
    state: z.enum(['pending', 'sending', 'sent', 'discarded', 'failed']),
    /** Outcome written by code after it ran. */
    result: z.string().optional(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('build_result'),
    /** S4: posted when an app build finishes or fails. */
    id: z.string(),
    /** The Build card it came from; Open sends this back. */
    actionId: z.string(),
    /** Written by code. */
    text: z.string(),
    ok: z.boolean(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('attachment'),
    /** Random; the only way to fetch the file (GET /attachments/<id>). */
    id: z.string(),
    /** The file name from the email: show as plain text only. */
    name: z.string(),
    /** What the sender says it is; the server checks the bytes again before serving it. 'other' (F1) can be saved but not opened. */
    fileKind: z.enum(['pdf', 'text', 'image', 'other']),
    /** Which attachment of which message, for the server. */
    mailId: z.string().optional(),
    n: z.int().min(1).optional(),
    /** F1: a file on disk instead (file_show), resolved inside an allowed folder; checked again on every open. */
    path: z.string().optional(),
    /** F1: the folders the Save button offers, as the user would write them; the click names one by its index. */
    folders: z.array(z.string()).optional(),
    /** F1: where the Save click saved it. */
    saved: z.string().optional(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('document'),
    /** D1: a Word or Excel file the user can open. Random; the only way to fetch it (GET /documents/<id>). */
    id: z.string(),
    /** The file's name. Files can come from anywhere: show as plain text only. */
    name: z.string(),
    fileKind: z.enum(['word', 'sheet']),
    /** The file, as the server resolved it inside an allowed folder; checked again on every open. */
    path: z.string(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('file_change'),
    /** F1: renaming or copying a file, a new folder or a new note, waiting for a click. F2: tags for a file. */
    id: z.string(),
    change: z.enum(['rename', 'copy', 'folder', 'note', 'tag']),
    /** The file it starts from (rename, copy), as the user would write it. Names can come from anyone: plain text only. */
    from: z.string().optional(),
    /** What the click creates or renames to. */
    to: z.string(),
    /** The start of a new note's text, as written by the model: plain text only. */
    preview: z.string().optional(),
    /** F2: the file's tags after the click (tag). */
    tags: z.array(z.string()).optional(),
    warnings: z.array(z.string()),
    hash: z.string(),
    state: z.enum(['pending', 'running', 'done', 'discarded', 'failed']),
    result: z.string().optional(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('mail_action'),
    /** Moving emails to Trash, or unsubscribing from a list, waiting for a click. */
    id: z.string(),
    action: z.enum(['trash', 'unsubscribe']),
    /** The emails it is about, as the mail server lists them. Senders write these: plain text only. */
    mails: z.array(z.strictObject({ from: z.string(), subject: z.string(), date: z.number().optional() })),
    /** Unsubscribe: one_click is a request code sends to the sender; link opens their page in the browser. */
    method: z.enum(['one_click', 'link']).optional(),
    /** Unsubscribe: the site the click reaches, e.g. "news.example.com", written by code. */
    site: z.string().optional(),
    /** Written by code. */
    warnings: z.array(z.string()),
    hash: z.string(),
    state: z.enum(['pending', 'running', 'done', 'discarded', 'failed']),
    result: z.string().optional(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('resource_alert'),
    /** L1: the system assistant saw a drive fill up, memory run low or the CPU stay busy. */
    id: z.string(),
    resource: z.enum(['disk', 'memory', 'cpu']),
    /** Written by code, e.g. "Your home drive is almost full: 4.1 GB of 512 GB free." */
    headline: z.string(),
    /** Written by code: the biggest users. Process names are chosen by programs: plain text only. */
    details: z.array(z.string()),
    /** Advice from the local model, added when it answers: plain text only. */
    advice: z.string().optional(),
    /** Set by code when the resource is back to normal. */
    resolved: z.string().optional(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('cleanup'),
    /** L1: the morning review: big unused files and idle windows, each with click-only buttons. */
    id: z.string(),
    /** A line above the lists, from the local model or code: plain text only. */
    intro: z.string(),
    /** 'code' when the local model wasn't available and code picked the suggestions. */
    by: z.enum(['local', 'code']),
    files: z.array(CleanupFile),
    apps: z.array(CleanupApp),
    /** Whether files get a Move to Trash button. */
    trash: z.boolean(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('doc_change'),
    /** D2: a change to a Word or Excel file, or a new one, that waits for a click. */
    id: z.string(),
    change: z.enum(['edit', 'create']),
    fileKind: z.enum(['word', 'sheet']),
    /** The file it changes (edit), as the user would write it. File names can come from anyone: plain text only. */
    file: z.string().optional(),
    /** The file the click writes, e.g. "~/Documents/report-edited.docx". */
    output: z.string(),
    /** True when the click replaces the original (a backup is kept). */
    overwrite: z.boolean(),
    /** Written by code from the changes; text in them may come from a document: plain text only. */
    lines: z.array(z.strictObject({ what: z.string(), before: z.string().optional(), after: z.string().optional() })),
    /** Written by code: suggested while a document was open, may not save cleanly, … */
    warnings: z.array(z.string()),
    /** sha256 of exactly what the card shows; the click echoes it back. */
    hash: z.string(),
    /** Only a confirm click moves 'pending' (or 'failed', to retry) to 'running'. */
    state: z.enum(['pending', 'running', 'done', 'discarded', 'failed']),
    /** Outcome written by code after it ran. */
    result: z.string().optional(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('file_results'),
    /** F3: the best files of a search. Read only; each Open shows a file in the chat's viewer. */
    id: z.string(),
    files: z
      .array(
        z.strictObject({
          /** `<card id>-<n>`: what Open fetches (/attachments or /documents), resolved again inside the folders. */
          id: z.string(),
          /** The file's name and folder. Files can come from anyone: plain text only. */
          name: z.string(),
          folder: z.string(),
          fileKind: z.enum(['pdf', 'image', 'word', 'sheet', 'text', 'other']),
          /** Written by code: where the words were, or that it is close in meaning. */
          why: z.string(),
          /** A few words of the file's text around the match: plain text only. */
          snippet: z.string().optional(),
          /** This file has the same bytes as row `sameAs` (1-based, an earlier row): a copy in another place. */
          sameAs: z.int().min(1).max(5).optional(),
          /** Which viewer Open uses; no Open button without it. */
          open: z.enum(['attachment', 'document']).optional(),
          path: z.string(),
        }),
      )
      .max(5),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('todo'),
    /** T1: items just added, changed or ticked off from the user's own words, or a reminder that is due. */
    id: z.string(),
    /** W1: 'list' is the open items, from a click on the to-do tile or /todos. */
    event: z.enum(['added', 'updated', 'done', 'reminder', 'list']),
    /** Written by code, e.g. "Added to your list" or "Reminder". */
    title: z.string(),
    rows: z.array(TodoRow),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('brief'),
    /** T2: the morning brief. Read only: gathered and ordered by code. */
    id: z.string(),
    /** Written by code, e.g. "Saturday 7 November". */
    title: z.string(),
    /** Two short lines from the local model, or written by code: plain text only. */
    intro: z.string(),
    by: z.enum(['local', 'code']),
    /** Urgent mail from triage. from/subject/summary come from email: plain text only. */
    mails: z.array(MailRow),
    /** Other new mail since the last brief, counted by code. */
    moreMail: z.int().min(0),
    /** 'off' without a calendar, 'error' when it couldn't be read. */
    calendar: z.enum(['ok', 'off', 'error']),
    events: z.array(BriefEvent),
    /** Free gaps in the working day, written by code, e.g. "13:00–15:30". */
    free: z.array(z.string()),
    /** To-dos and reminders due today, and overdue ones. */
    todos: z.array(z.strictObject({ text: z.string(), when: z.string().optional(), overdue: z.boolean() })),
    /** Open items without a date, counted by code. */
    moreTodos: z.int().min(0),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('routines'),
    /** /routines: the user's routines, written by code from their files (names and phrases are the user's own). */
    id: z.string(),
    /** Where the files are, e.g. "~/.config/astra/routines". */
    folder: z.string(),
    rows: z.array(
      z.strictObject({
        slug: z.string(),
        name: z.string(),
        say: z.array(z.string()),
        /** e.g. "fri 16:00". */
        schedule: z.string().optional(),
        /** e.g. "Fri 27 Nov 16:00". */
        next: z.string().optional(),
      }),
    ),
    /** Files that won't run, and why (written by code). */
    problems: z.array(z.strictObject({ file: z.string(), error: z.string() })),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('routine'),
    /** One routine's file, shown as plain text, with Open in editor and Run. */
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    /** e.g. "~/.config/astra/routines/focus-time.md". */
    file: z.string(),
    text: z.string(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('routine_change'),
    /** A new or changed routine file the model wrote, waiting for the user's Save click. Plain text only. */
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    file: z.string(),
    isNew: z.boolean(),
    /** Line by line: ' ' kept, '+' added, '-' taken out. Written by code. */
    diff: z.array(z.strictObject({ op: z.enum([' ', '+', '-']), text: z.string() })),
    hash: z.string(),
    state: z.enum(['pending', 'done', 'discarded', 'failed']),
    result: z.string().optional(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('update'),
    /** U1: /update. Written by code; changes are commit subjects from the repository: plain text only. */
    id: z.string(),
    state: z.enum(['available', 'current', 'unavailable', 'started', 'failed']),
    headline: z.string(),
    changes: z.array(z.string()),
    /** More changes than listed. */
    more: z.int().min(0),
    detail: z.string().optional(),
    at: z.number(),
  }),
  z.strictObject({
    kind: z.literal('app_connect'),
    /**
     * MCP3: an offer to connect an online app, written by code from the app catalog (never an
     * address the model or an app gave). Its button only opens Settings on Connections, where
     * the user signs in on the app's own page; nothing is connected from the chat.
     */
    id: z.string(),
    /** The catalog app's id, or null for "pick one in Settings". */
    app: z.string().regex(/^[a-z][a-z0-9]{0,15}$/).nullable(),
    name: z.string(),
    blurb: z.string(),
    state: z.enum(['offer', 'opened', 'failed']),
    /** Written by code: shown when outside text was in view as the card was asked for. */
    warning: z.string().optional(),
    detail: z.string().optional(),
    at: z.number(),
  }),
]);
export type ChatItem = z.infer<typeof ChatItem>;

// ── Status strip ─────────────────────────────────────────────────────────────

export const Status = z.strictObject({
  battery: z.strictObject({ percent: z.number(), charging: z.boolean() }).nullable(),
  wifi: z.strictObject({ connected: z.boolean(), ssid: z.string().nullable() }).nullable(),
  mail: z.enum(['not_configured', 'connecting', 'connected', 'error']),
  agent: z.enum(['idle', 'working', 'paused']),
  costTodayUsd: z.number(),
  costCapUsd: z.number(),
  model: z.string(),
  /** S7: where apps open now (another screen, or the next workspace), for the hint under the status strip. */
  appsAt: z.enum(['screen', 'workspace']).optional(),
  /** V2: the microphone button's state; left out when [models.speech] is not set. */
  voice: z.strictObject({ maxSeconds: z.int().positive() }).optional(),
  /** K4: the knowledge base is on, so replies show Save to knowledge base. */
  knowledge: z.literal(true).optional(),
  /** SG1: Signal is linked, so the side rail shows its Signal button even before a message comes in. */
  signal: z.literal(true).optional(),
  /** `[ui] fade = false`: older messages don't fade while the user is away (left out: they do). */
  fade: z.literal(false).optional(),
});
export type Status = z.infer<typeof Status>;

// ── Widgets (W1) ─────────────────────────────────────────────────────────────

/**
 * One tile along the bottom of the chat screen. Everything on it is written by code: numbers
 * and counts, and on the to-do tile the user's own item text. No mail, invite or document text.
 */
export const WidgetTile = z.strictObject({
  widget: WidgetKind,
  title: z.string().max(40),
  /** At most four short lines; plain text only. */
  lines: z.array(z.string().max(120)).max(4),
  /** 'attention' when something wants a look (urgent mail, overdue to-do, a drive almost full); 'off' when the feature is turned off. */
  tone: z.enum(['normal', 'attention', 'off']),
});
export type WidgetTile = z.infer<typeof WidgetTile>;

export const Widgets = z.strictObject({
  /** In the order the user pinned them. */
  pinned: z.array(WidgetKind),
  /** Tiles for the pinned widgets, same order. */
  tiles: z.array(WidgetTile),
});
export type Widgets = z.infer<typeof Widgets>;

// ── Focus sounds ─────────────────────────────────────────────────────────────

/**
 * Calm background sounds the chat page makes itself with Web Audio (packages/ui/src/focus.ts):
 * no audio files, nothing downloaded. Only the user's own /focus or clicks on the Focus tile
 * change them (Shell.handle); there is no tool for it. `sound` null: nothing playing.
 */
export const FOCUS_SOUNDS = ['rain', 'waves', 'brown'] as const;
export const FocusSound = z.enum(FOCUS_SOUNDS);
export type FocusSound = z.infer<typeof FocusSound>;
export const FOCUS_LABELS: Record<FocusSound, string> = { rain: 'Rain', waves: 'Waves', brown: 'Brown noise' };
export const Focus = z.strictObject({ sound: FocusSound.nullable(), volume: z.int().min(0).max(100) });
export type Focus = z.infer<typeof Focus>;

export const Theme = z.record(z.string(), z.string());
export type Theme = z.infer<typeof Theme>;

/**
 * The chat's wallpaper: a picture behind the chat, chosen by the user in Settings or with
 * /wallpaper. The page fetches it from /wallpaper?v=<version>; `dim` is how much of the theme's
 * background lies over it so text stays readable. null: no wallpaper.
 */
export const WALLPAPER_DIMS = ['light', 'medium', 'strong'] as const;
export const WallpaperDim = z.enum(WALLPAPER_DIMS);
export type WallpaperDim = z.infer<typeof WallpaperDim>;
export const Wallpaper = z.strictObject({ version: z.string().regex(/^[0-9a-f]{12}$/), dim: WallpaperDim }).nullable();
export type Wallpaper = z.infer<typeof Wallpaper>;

/**
 * Photo frames beside the chat (Settings, `[frames]`). The page fetches frame `slot`'s photo
 * from /frame/<slot>?t=<turn>, where turn counts `minutes` since 1970 (each frame a little
 * later than the one before it), and core picks the photo; the page never names a file.
 * `version` changes when the folder's photos do. null: no frames.
 */
export const Frames = z.strictObject({ count: z.int().min(1).max(3), minutes: z.int().min(1).max(1440), version: z.string().regex(/^[0-9a-f]{12}$/) }).nullable();
export type Frames = z.infer<typeof Frames>;

/**
 * Frame `slot`'s turn at `nowMs`: the number of `minutes` periods since 1970, with each frame
 * changing a little after the one before it so they don't all change at once.
 */
export function frameTurn(nowMs: number, minutes: number, slot: number, count: number): number {
  return Math.max(0, Math.floor(nowMs / (minutes * 60_000) - slot / count));
}

/**
 * The song playing now (MU2), for the quiet line above the message box. The title and artist are
 * the song publisher's words: core strips control and direction characters and caps them, and the
 * page shows them as plain text only. They are never a chat item, so they never reach a model.
 * `app` is written by code from the player's name. null: nothing is playing (or it is off).
 */
export const NowPlaying = z
  .strictObject({
    playing: z.boolean(),
    title: z.string().max(120),
    artist: z.string().max(120),
    app: z.string().max(40),
  })
  .nullable();
export type NowPlaying = z.infer<typeof NowPlaying>;

// ── Messages ─────────────────────────────────────────────────────────────────

export const ClientMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('send'), text: z.string().min(1).max(20_000) }),
  z.strictObject({ type: z.literal('stop') }),
  z.strictObject({ type: z.literal('memory'), id: z.string().max(100), decision: z.enum(['save', 'skip']) }),
  z.strictObject({ type: z.literal('mail_ignore'), itemId: z.string().max(100), mailId: z.string().max(100) }),
  z.strictObject({ type: z.literal('draft_send'), id: z.string().max(100), hash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ type: z.literal('draft_discard'), id: z.string().max(100) }),
  z.strictObject({ type: z.literal('action_confirm'), id: z.string().max(100), hash: z.string().regex(/^[0-9a-f]{64}$/), choice: z.string().max(20).optional() }),
  z.strictObject({ type: z.literal('action_cancel'), id: z.string().max(100) }),
  /** C1: the confirm button on a calendar card, echoing the card's hash. */
  z.strictObject({ type: z.literal('event_confirm'), id: z.string().max(100), hash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ type: z.literal('event_discard'), id: z.string().max(100) }),
  /** SG1: Send on a Signal message card, echoing the card's hash. */
  z.strictObject({ type: z.literal('signal_send'), id: z.string().max(100), hash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ type: z.literal('signal_discard'), id: z.string().max(100) }),
  /** SG1: the user's own edit of a Signal card's message. The recipient can't change; Send still needs the new hash. */
  z.strictObject({ type: z.literal('signal_edit'), id: z.string().max(100), text: z.string().trim().min(1).max(2000) }),
  /** D2: Save on a document change card, echoing the card's hash. */
  z.strictObject({ type: z.literal('doc_change_confirm'), id: z.string().max(100), hash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ type: z.literal('doc_change_discard'), id: z.string().max(100) }),
  /** F1: clicks on a file change card. */
  z.strictObject({ type: z.literal('file_change_confirm'), id: z.string().max(100), hash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ type: z.literal('file_change_discard'), id: z.string().max(100) }),
  /** Mail actions: Delete or Unsubscribe on an inbox row asks for a card (code only, no model); the card's own click does it. */
  z.strictObject({ type: z.literal('mail_action_propose'), mailId: z.string().regex(/^(INBOX|Sent):\d{1,10}$/), action: z.enum(['trash', 'unsubscribe']) }),
  z.strictObject({ type: z.literal('mail_action_confirm'), id: z.string().max(100), hash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ type: z.literal('mail_action_discard'), id: z.string().max(100) }),
  /** F1: Save on an attachment card, into one of the folders the card offers (by index). */
  /** D3: Edit on a document card or in its viewer; names the card, never a path or app. */
  z.strictObject({ type: z.literal('document_edit'), id: z.string().max(100) }),
  z.strictObject({ type: z.literal('attachment_save'), id: z.string().max(100), folder: z.int().min(0).max(20) }),
  /** L1: a button on one row of the morning review, echoing that row's hash. */
  z.strictObject({
    type: z.literal('cleanup_action'),
    id: z.string().max(100),
    list: z.enum(['file', 'app']),
    n: z.int().min(1).max(100),
    action: z.enum(['trash', 'close', 'keep']),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  /** T1: a button on one row of a to-do card, echoing that row's hash. */
  z.strictObject({
    type: z.literal('todo_action'),
    id: z.string().max(100),
    todoId: z.string().max(20),
    action: TodoAction,
    hash: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  /** W1: a click on a pinned tile; opens its full card in the chat, like the matching command. */
  z.strictObject({ type: z.literal('widget_open'), widget: WidgetKind }),
  /** W1: the user's own click pinning or unpinning a tile. */
  z.strictObject({ type: z.literal('widget_pin'), widget: WidgetKind, pinned: z.boolean() }),
  /** Focus sounds: the user's own click on the Focus tile; a sound (or null to stop) and/or a volume. */
  z.strictObject({ type: z.literal('focus_set'), sound: FocusSound.nullable().optional(), volume: z.int().min(0).max(100).optional() }),
  /** S4: Stop on a running build card. */
  z.strictObject({ type: z.literal('action_stop'), id: z.string().max(100) }),
  /** S4: Open on a finished build; names the Build card, never an app or command. */
  z.strictObject({ type: z.literal('app_open'), actionId: z.string().max(100) }),
  /** U1: Update on an /update card; opens a terminal running astra update, nothing else. */
  z.strictObject({ type: z.literal('update_start'), id: z.string().max(100) }),
  /** The gear in the status strip: opens the setup window on the current settings, nothing else. */
  z.strictObject({ type: z.literal('settings_open') }),
  /** MCP3: Connect on an app_connect card: names only the card; core opens Settings on that card's app. */
  z.strictObject({ type: z.literal('app_connect_open'), id: z.string().max(100) }),
  /** The chat's Clear button: the screen and the model's context start again. Same as typing /clear. */
  z.strictObject({ type: z.literal('chat_clear') }),
  /** Routines: Open in editor on a routines or routine card; names the routine's file by its slug only. */
  z.strictObject({ type: z.literal('routine_open'), slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/) }),
  /** Routines: Save or Discard on a routine change card, Save echoing the card's hash. */
  z.strictObject({ type: z.literal('routine_change_confirm'), id: z.string().max(100), hash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ type: z.literal('routine_change_discard'), id: z.string().max(100) }),
  /** K4: Save to knowledge base on an assistant reply; names the reply, never its text. */
  z.strictObject({ type: z.literal('knowledge_save'), id: z.string().max(100) }),
  z.strictObject({
    type: z.literal('draft_edit'),
    id: z.string().max(100),
    to: z.array(z.email()).min(1).max(20),
    subject: z.string().max(500),
    body: z.string().max(50_000),
    /** M1: positions of the attached files to keep; left out keeps them all. An edit can't add a file. */
    keep: z.array(z.int().min(0).max(19)).max(20).optional(),
  }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

export const ServerEvent = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('hello'), userName: z.string(), items: z.array(ChatItem), status: Status, theme: Theme, widgets: Widgets.optional(), clearedAt: z.number().optional(), signals: z.array(SignalRow).max(200).optional(), wallpaper: Wallpaper.optional(), focus: Focus.optional(), frames: Frames.optional(), nowPlaying: NowPlaying.optional() }),
  z.strictObject({ type: z.literal('item'), item: ChatItem }),
  z.strictObject({ type: z.literal('delta'), id: z.string(), text: z.string() }),
  z.strictObject({ type: z.literal('patch'), id: z.string(), item: ChatItem }),
  z.strictObject({ type: z.literal('status'), status: Status }),
  z.strictObject({ type: z.literal('theme'), theme: Theme }),
  z.strictObject({ type: z.literal('widgets'), widgets: Widgets }),
  z.strictObject({ type: z.literal('wallpaper'), wallpaper: Wallpaper }),
  z.strictObject({ type: z.literal('focus'), focus: Focus }),
  z.strictObject({ type: z.literal('now_playing'), nowPlaying: NowPlaying }),
  /**
   * A passing note written by code (an acknowledgement such as "Settings opened"): shown for a few
   * seconds in one line above the message box, never stored, never a chat item, never model context.
   */
  z.strictObject({ type: z.literal('note'), text: z.string().max(1000) }),
]);
export type ServerEvent = z.infer<typeof ServerEvent>;

// ── Reducer ──────────────────────────────────────────────────────────────────

export interface ChatState {
  userName: string;
  items: ChatItem[];
  status: Status | null;
  theme: Theme;
  /** W1: null until the server says (or when widgets are off). */
  widgets: Widgets | null;
  /** When the chat was last cleared: mail notifications from before it feed the inbox only. */
  clearedAt: number | null;
  /** SG1: the last day's Signal messages kept by core when the screen connected, for the side rail. */
  signals: SignalRow[];
  /** The picture behind the chat, or null. */
  wallpaper: Wallpaper;
  /** Focus sounds: what the page should be playing; null until the server says. */
  focus: Focus | null;
  /** Photo frames beside the chat, or null. */
  frames: Frames;
  /** MU2: the song playing now, or null. */
  nowPlaying: NowPlaying;
  /** The latest passing note; `n` counts notes, so the same words again restart the line's timer. */
  note: { text: string; n: number } | null;
}

export const initialChatState: ChatState = { userName: '', items: [], status: null, theme: {}, widgets: null, clearedAt: null, signals: [], wallpaper: null, focus: null, frames: null, nowPlaying: null, note: null };

export function applyEvent(state: ChatState, ev: ServerEvent): ChatState {
  switch (ev.type) {
    case 'hello':
      return { userName: ev.userName, items: ev.items, status: ev.status, theme: ev.theme, widgets: ev.widgets ?? null, clearedAt: ev.clearedAt ?? null, signals: ev.signals ?? [], wallpaper: ev.wallpaper ?? null, focus: ev.focus ?? null, frames: ev.frames ?? null, nowPlaying: ev.nowPlaying ?? null, note: null };
    case 'item':
      return { ...state, items: [...state.items.filter((i) => i.id !== ev.item.id), ev.item] };
    case 'patch':
      return { ...state, items: state.items.map((i) => (i.id === ev.id ? ev.item : i)) };
    case 'delta':
      return {
        ...state,
        items: state.items.map((i) => (i.id === ev.id && i.kind === 'assistant' ? { ...i, text: i.text + ev.text } : i)),
      };
    case 'status':
      return { ...state, status: ev.status };
    case 'theme':
      return { ...state, theme: ev.theme };
    case 'widgets':
      return { ...state, widgets: ev.widgets };
    case 'wallpaper':
      return { ...state, wallpaper: ev.wallpaper };
    case 'focus':
      return { ...state, focus: ev.focus };
    case 'now_playing':
      return { ...state, nowPlaying: ev.nowPlaying };
    case 'note':
      return { ...state, note: { text: ev.text, n: (state.note?.n ?? 0) + 1 } };
  }
}
