import { z } from 'zod';
import { MAX_CHANGES, SheetChange, WordChange } from '../docs/changes.js';
import { MUSIC_ACTIONS } from '../music/player.js';
import { SETTINGS_PANEL_NAMES } from '../system/controls.js';

/**
 * Risk tiers are enforced in code (registry and approval brokers), not by prompts.
 * `device` (S1): small, reversible changes to this computer within fixed limits; never
 * offered or run while untrusted content is in context, and rate limited.
 */
export type RiskTier = 'read' | 'draft' | 'device' | 'write';

export interface ToolDefinition<I extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  tier: RiskTier;
  input: I;
}

const def = <I extends z.ZodType>(d: ToolDefinition<I>) => d;

/** Alpha tool set (plan §4). Handlers arrive with their milestones; A1 only needs the shapes. */
export const ALPHA_TOOLS = [
  def({
    name: 'mail_search',
    tier: 'read',
    description: 'Search the mailbox. Returns snippets with stable message ids.',
    input: z.strictObject({
      query: z.string().describe('Free text matched against sender, subject and body'),
      since: z.string().optional().describe('ISO date (YYYY-MM-DD); only messages on or after it'),
      limit: z.int().min(1).max(50).optional(),
    }),
  }),
  def({
    name: 'mail_read',
    tier: 'read',
    description: 'Read one message: headers, plain-text body and a numbered list of its attachments.',
    input: z.strictObject({ id: z.string() }),
  }),
  def({
    name: 'mail_thread',
    tier: 'read',
    description: 'Read the whole thread a message belongs to.',
    input: z.strictObject({ id: z.string() }),
  }),
  def({
    name: 'mail_recent',
    tier: 'read',
    description:
      'The emails from recent new-mail notifications, newest first, with the priority triage gave each (high, normal, low), its category and summary. Use when the user refers to an email from a notification, e.g. "that low-priority email" or "the receipt that just came in".',
    input: z.strictObject({ limit: z.int().min(1).max(30).optional() }),
  }),
  def({
    name: 'mail_attachment_read',
    tier: 'read',
    description: 'Read the text of one attachment of a message (a PDF or text file), numbered as mail_read lists them. Images cannot be read.',
    input: z.strictObject({
      id: z.string().describe('Message id, e.g. INBOX:37'),
      attachment: z.int().min(1).max(50).describe('Attachment number from mail_read, starting at 1'),
    }),
  }),
  def({
    name: 'mail_attachment_show',
    tier: 'read',
    description: 'Show one attachment of a message to the user as a card: PDFs, text files and images get an Open button, and every attachment gets a Save button that saves it into one of their folders. Use when the user wants to open, see, view or save an attachment. You cannot save it yourself; only their click on Save does.',
    input: z.strictObject({
      id: z.string().describe('Message id, e.g. INBOX:37'),
      attachment: z.int().min(1).max(50).describe('Attachment number from mail_read, starting at 1'),
    }),
  }),
  def({
    name: 'mail_create_draft',
    tier: 'draft',
    description:
      "Save a draft to the Drafts folder and show it to the user. Never sends. To send files with it, give their paths in attachments (from files_search or files_list; only files in the user's folders, at most 10 and 18 MB together).",
    input: z.strictObject({
      inReplyTo: z.string().optional().describe('Message id being replied to'),
      to: z.array(z.email()).min(1),
      subject: z.string(),
      body: z.string(),
      attachments: z.array(z.string().min(1).max(1000)).max(10).optional().describe('Paths of files to attach, e.g. "~/Documents/lease.pdf"'),
    }),
  }),
  def({
    name: 'mail_send_draft',
    tier: 'write',
    description: 'Send a saved draft. Blocked until the user clicks Send on the draft card.',
    input: z.strictObject({ draftId: z.string() }),
  }),
  def({
    name: 'mail_trash',
    tier: 'draft',
    description:
      'Ask to move emails to Trash (delete them). Only shows a card listing them; nothing is deleted until the user clicks Move to Trash on it. Give the ids from mail_search, mail_recent or mail_read.',
    input: z.strictObject({ ids: z.array(z.string().regex(/^(INBOX|Sent):\d{1,10}$/)).min(1).max(25).describe('Message ids, e.g. ["INBOX:37"]') }),
  }),
  def({
    name: 'mail_unsubscribe',
    tier: 'draft',
    description:
      "Ask to unsubscribe from the mailing list or newsletter one email came from, using that email's own unsubscribe header. Only shows a card (or an unsubscribe email as a draft); nothing happens until the user clicks it.",
    input: z.strictObject({ id: z.string().regex(/^(INBOX|Sent):\d{1,10}$/).describe('Message id of one email from that list, e.g. "INBOX:37"') }),
  }),
  def({
    name: 'memory_propose',
    tier: 'draft',
    description:
      'Suggest something to remember long term: a fact (default) or a line for the user profile (standing instructions, preferences). The user sees a card and it is saved only if they click Save.',
    input: z.strictObject({
      fact: z.string().min(1).max(300),
      target: z.enum(['facts', 'profile']).optional().describe('"profile" for standing instructions and preferences; default "facts"'),
    }),
  }),
  // ── Knowledge base (K1) ──
  def({
    name: 'knowledge_read',
    tier: 'read',
    description:
      "The knowledge base about the user: notes on people, work, commitments, upcoming events, interests and recent activity, written in the background from their mail, calendar, files and chat. Notes from outside text, not confirmed facts.",
    input: z.strictObject({}),
  }),
  def({
    name: 'knowledge_search',
    tier: 'read',
    description:
      "The knowledge base's wiki pages about the people, projects and organisations in the user's life that best match a name or a few words: each page's summary, dated facts and links. Notes from outside text, not confirmed facts.",
    input: z.strictObject({
      query: z.string().min(1).max(200).describe('A name or a few words, e.g. "Ana Lopez" or "house move"'),
      limit: z.int().min(1).max(8).optional(),
    }),
  }),
  // ── Contacts (C3) ──
  def({
    name: 'contacts_find',
    tier: 'read',
    description:
      "Look people up in the user's Google Contacts by name, address, phone number or company: their email addresses and phone numbers. Use it to find the address for \"email Sam\" or to answer \"what's Sara's number?\". Read only.",
    input: z.strictObject({
      query: z.string().min(1).max(100).describe('A name or the start of one, e.g. "Sam", or an address, number or company'),
      limit: z.int().min(1).max(10).optional(),
    }),
  }),
  // ── Signal (SG1) ──
  def({
    name: 'signal_chats',
    tier: 'read',
    description:
      "The user's recent Signal chats, newest first: each chat's id, name, when the last message came and how many are unread. With query, finds chats and Signal contacts by name or number instead (use it to find who \"message Sam on Signal\" means).",
    input: z.strictObject({
      query: z.string().min(1).max(100).optional().describe('A name or number, e.g. "Sam"'),
      limit: z.int().min(1).max(30).optional(),
    }),
  }),
  def({
    name: 'signal_read',
    tier: 'read',
    description: 'Read the latest messages in one Signal chat, oldest first. Get the chat id from signal_chats.',
    input: z.strictObject({
      chat: z.string().min(1).max(200).describe('Chat id from signal_chats, e.g. "+905551234567" or "g:…"'),
      limit: z.int().min(1).max(50).optional(),
    }),
  }),
  def({
    name: 'signal_draft',
    tier: 'draft',
    description:
      "Write a Signal message and show it to the user on a card with Send and Discard. Never sends: only the user's click on Send does. Give chat (an id from signal_chats) or, for someone not in signal_chats, number (the phone number the user typed, in international form like +905551234567).",
    input: z.strictObject({
      chat: z.string().min(1).max(200).optional(),
      number: z.string().min(8).max(20).optional(),
      text: z.string().min(1).max(2000),
    }),
  }),
  def({
    name: 'signal_send',
    tier: 'write',
    description: 'Send a Signal message card. Blocked until the user clicks Send on the card.',
    input: z.strictObject({ id: z.string() }),
  }),
  // ── Calendar (C1) ──
  def({
    name: 'calendar_list',
    tier: 'read',
    description:
      "Events in the user's calendar from `from` to `to`, in start order, with ids for calendar_update_event and calendar_cancel_event. Dates and times are the user's own local time. A date as `to` includes that whole day. Give a query to find an event by words in its title, place, description or guests.",
    input: z.strictObject({
      from: z.string().describe('Local date "2026-11-02" or time "2026-11-02T09:00"'),
      to: z.string().optional().describe('Local date (inclusive) or time; default: the end of the day `from` is on'),
      query: z.string().max(200).optional(),
      limit: z.int().min(1).max(100).optional(),
    }),
  }),
  def({
    name: 'calendar_find',
    tier: 'read',
    description:
      "Find the id of one of the user's events to change or cancel: events from `from` to `to` (optionally matching a query, e.g. \"lunch\"), as id, time and whether the user organizes it. It gives no titles or other event text; use calendar_list to tell the user what is on.",
    input: z.strictObject({
      from: z.string().describe('Local date "2026-11-02" or time "2026-11-02T09:00"'),
      to: z.string().optional().describe('Local date (inclusive) or time; default: the end of the day `from` is on'),
      query: z.string().max(200).optional().describe('Words from the title, place or guests'),
    }),
  }),
  def({
    name: 'calendar_free',
    tier: 'read',
    description:
      "When the user is free: the gaps between their busy events on each day from `date` to `to` (at most 14 days), within working hours unless other hours are given. Times are the user's local time.",
    input: z.strictObject({
      date: z.string().describe('Local date, e.g. "2026-11-05"'),
      to: z.string().optional().describe('Last local date to look at (inclusive); default: the same day'),
      dayStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().describe('e.g. "08:00"; default: the start of the working day'),
      dayEnd: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/).optional().describe('e.g. "20:00"; default: the end of the working day'),
      minutes: z.int().min(5).max(24 * 60).optional().describe('Only gaps at least this long'),
    }),
  }),
  def({
    name: 'calendar_create_event',
    tier: 'write',
    description:
      'Propose a new event in the user\'s calendar. Shows a card with every detail; nothing is added and no invite is sent until the user clicks Add. Times are the user\'s local time; give dates without times for an all-day event.',
    input: z.strictObject({
      title: z.string().min(1).max(200),
      start: z.string().describe('Local time "2026-11-02T15:00", or a date "2026-11-02" for all day'),
      end: z.string().optional().describe('Local time, or the last date for all-day events; default: the usual meeting length'),
      location: z.string().max(300).optional(),
      description: z.string().max(2000).optional(),
      attendees: z.array(z.email()).max(20).optional().describe('Guests to invite; they get an email once the user clicks'),
    }),
  }),
  def({
    name: 'calendar_update_event',
    tier: 'write',
    description:
      "Propose a change to one of the user's own events, by its id from calendar_find: a new time (moving it keeps its length unless an end is given), title, place or description, or more guests. Shows a card; nothing changes until the user clicks Change.",
    input: z
      .strictObject({
        id: z.string().min(1).max(300),
        title: z.string().min(1).max(200).optional(),
        start: z.string().optional().describe('New local start time, or a date for all day'),
        end: z.string().optional(),
        location: z.string().max(300).optional(),
        description: z.string().max(2000).optional(),
        addAttendees: z.array(z.email()).max(20).optional(),
      })
      .refine((a) => [a.title, a.start, a.end, a.location, a.description, a.addAttendees].some((v) => v !== undefined), 'give at least one thing to change'),
  }),
  def({
    name: 'calendar_cancel_event',
    tier: 'write',
    description: "Propose cancelling one of the user's own events, by its id from calendar_find. Shows a card; nothing is cancelled and no guest is told until the user clicks Cancel event.",
    input: z.strictObject({ id: z.string().min(1).max(300) }),
  }),
  // ── Apps (S3) ──
  def({
    name: 'apps_list',
    tier: 'read',
    description: 'Apps installed on this computer (from their desktop entries), with the id open_app takes. Give a query to narrow it, e.g. "browser" or "music".',
    input: z.strictObject({ query: z.string().max(100).optional().describe('Words matched against name, description, keywords and category') }),
  }),
  def({
    name: 'open_app',
    tier: 'device',
    description:
      "Start an installed app, by its id from apps_list or its exact name, in its own window. The chat keeps its own full screen: apps open on another screen when one is connected, otherwise on the next workspace, and the screen switches there. Give screen only when the user named one. Apps start without files, links or options.",
    input: z.strictObject({
      app: z.string().min(1).max(200).describe('App id from apps_list, e.g. "firefox", or its exact name'),
      screen: z.string().min(1).max(40).optional().describe('Only when the user named a screen: a name from screens_list (e.g. "DP-2"), left, right, above, below or other'),
    }),
  }),
  // ── Screens (S6, S7) ──
  def({
    name: 'screens_list',
    tier: 'read',
    description: "The screens connected to this computer: which one is the chat's own, where the others are (left, right, above, below), their size, and the apps open on each.",
    input: z.strictObject({}),
  }),
  def({
    name: 'move_app',
    tier: 'device',
    description: "Move an app that is already open to another screen. Nothing is closed. The chat's own screen holds only the chat, so nothing can be moved there.",
    input: z.strictObject({
      app: z.string().min(1).max(200).describe("The app's name or id, as apps_list or screens_list shows it"),
      screen: z.string().min(1).max(40).optional().describe('A screen name from screens_list, or left, right, above, below; left out: the other screen'),
    }),
  }),
  def({
    name: 'build_app',
    tier: 'write',
    description:
      'Build a new app, or change one built before, with Claude Code: a small local app (HTML/JS, no internet) that opens in its own window and then appears among the installed apps. Shows a Build card; nothing is built until the user clicks it. Use when the user asks to make, create or build an app, tool, game or widget, or to change one they built.',
    input: z.strictObject({
      name: z.string().min(1).max(40).describe('Short app name for the launcher, e.g. "Pomodoro"; the same name changes an existing app'),
      request: z.string().min(1).max(2000).describe("What to build or change, in the user's own words with any details they gave"),
    }),
  }),
  def({
    name: 'build_status',
    tier: 'read',
    description:
      'How app builds are going: Build cards still waiting for a click, the build running now (how long, what step, its cap), and recent builds that finished, failed or were stopped, with cost. Use when the user asks about a build.',
    input: z.strictObject({}),
  }),
  // ── Word and Excel files (D1) ──
  def({
    name: 'docs_list',
    tier: 'read',
    description: "The user's Word (.docx) and Excel (.xlsx) files in their document folders, newest first, with the path the other document tools take.",
    input: z.strictObject({ query: z.string().max(200).optional().describe('Part of a file or folder name, e.g. "budget"') }),
  }),
  def({
    name: 'doc_read',
    tier: 'read',
    description: 'Read the text of a Word (.docx) file. Long documents come in parts: pass `from` (the character offset the previous part ended at) for the next one.',
    input: z.strictObject({
      path: z.string().min(1).max(1000).describe('From docs_list, e.g. "~/Documents/report.docx", or a name inside the document folders'),
      from: z.int().min(0).optional(),
    }),
  }),
  def({
    name: 'sheet_read',
    tier: 'read',
    description:
      'Read cells of an Excel (.xlsx) file as a table with column letters and row numbers, and list its sheets. Without a range it shows A1:Z75 of the first sheet. At most 2000 cells per call.',
    input: z.strictObject({
      path: z.string().min(1).max(1000).describe('From docs_list, e.g. "~/Documents/sales.xlsx"'),
      sheet: z.string().min(1).max(100).optional().describe('Sheet name; the first sheet when left out'),
      range: z.string().min(2).max(30).optional().describe('A1 notation, e.g. "A1:F40"'),
    }),
  }),
  def({
    name: 'sheet_eval',
    tier: 'read',
    description:
      'Work out a formula over an Excel file without changing it, e.g. "=SUM(D2:D40)" or "=AVERAGEIF(B:B,\"North\",D:D)". Use it for totals, averages, counts and lookups instead of adding up numbers yourself. Only calculation functions are allowed.',
    input: z.strictObject({
      path: z.string().min(1).max(1000),
      formula: z.string().min(2).max(500),
      sheet: z.string().min(1).max(100).optional().describe('The sheet that unqualified references like D2:D40 mean; the first sheet when left out'),
    }),
  }),
  def({
    name: 'doc_show',
    tier: 'read',
    description: 'Show a Word or Excel file to the user: posts a card whose Open button shows the pages or the sheets full screen in the chat. Returns no document text.',
    input: z.strictObject({ path: z.string().min(1).max(1000) }),
  }),
  def({
    name: 'doc_open_app',
    tier: 'device',
    description:
      'Open a Word file in WordCraft or an Excel file in GridCraft, in its own window. It opens away from the chat, like any app.',
    input: z.strictObject({ path: z.string().min(1).max(1000) }),
  }),
  // ── Videos (V1) ──
  def({
    name: 'video_play',
    tier: 'device',
    description:
      'Play one video in mpv, in its own window away from the chat. Give `path` for a video file in the allowed folders (find it with files_list or files_search), or `url` for an https link the user gave (YouTube and most video sites).',
    input: z
      .strictObject({
        path: z.string().min(1).max(1000).optional().describe('e.g. "~/Downloads/holiday.mp4"'),
        url: z.string().min(1).max(2000).optional().describe('e.g. "https://www.youtube.com/watch?v=…"'),
      })
      .refine((a) => (a.path === undefined) !== (a.url === undefined), 'give either path or url, not both'),
  }),
  // ── Links and web searches (T8) ──
  def({
    name: 'web_open',
    tier: 'device',
    description:
      'Open a link or a web search in a new Chromium window, away from the chat; the screen goes to it. Give `url` for a link or a site (the user\'s own, or a site\'s well-known address), or `search` for words to search the web for. Nothing from the page comes back.',
    input: z
      .strictObject({
        url: z.string().min(1).max(2000).optional().describe('e.g. "https://www.bbc.com/news" or "github.com"'),
        search: z.string().min(1).max(300).optional().describe('e.g. "weather in Istanbul tomorrow"'),
      })
      .refine((a) => (a.url === undefined) !== (a.search === undefined), 'give either url or search, not both'),
  }),
  def({
    name: 'web_read',
    tier: 'read',
    description:
      "Read the text of one web page, to summarize it or answer about it. Give the link from the user's own message, or of a page opened with web_open. Pages that need a sign-in or JavaScript can't be read. The text comes back inside <untrusted> tags.",
    input: z.strictObject({ url: z.string().min(1).max(2000).describe('e.g. "https://www.bbc.com/news/articles/…"') }),
  }),
  // ── Online apps (MCP3) ──
  def({
    name: 'apps_connect',
    tier: 'draft',
    description:
      "Show the user a card to connect an online app they use (Notion, Linear, Todoist, Jira and Confluence, Canva, Hugging Face, DeepWiki, or any other by name) when they ask to connect one, or ask about one that isn't connected. The card's button opens Settings, where the user signs in on the app's own page. Never connects anything by itself.",
    input: z.strictObject({ app: z.string().max(60).describe('The app’s name as the user said it, e.g. "Notion"; empty for any app') }),
  }),
  // ── Music (MU1) ──
  def({
    name: 'music_now',
    tier: 'read',
    description: "What music is playing (Spotify, or another player): playing or paused, the song, artist and album, and which app. Use for \"what's playing?\" or \"what song is this?\".",
    input: z.strictObject({}),
  }),
  def({
    name: 'music_control',
    tier: 'device',
    description: 'Play, pause or skip the music in Spotify (or the player that is open). toggle switches between playing and paused; previous goes back one song.',
    input: z.strictObject({ action: z.enum(MUSIC_ACTIONS) }),
  }),
  // ── Files (F1) ──
  def({
    name: 'files_list',
    tier: 'read',
    description:
      "Files and folders in the user's allowed folders (by default ~/Documents, ~/Downloads and ~/Videos): name, type, size and date, folders first, newest first. With `folder`, that folder's contents; with `query`, every file whose path contains it, anywhere below. Gives the paths the other file tools take.",
    input: z.strictObject({
      folder: z.string().min(1).max(1000).optional().describe('e.g. "~/Downloads" or "Documents/Legal"; all allowed folders when left out'),
      query: z.string().min(1).max(200).optional().describe('Part of a name, e.g. "invoice" or ".pdf"'),
    }),
  }),
  def({
    name: 'file_info',
    tier: 'read',
    description: "Facts about one file or folder: type (from its contents), size, created and modified dates, and what the file index knows about it (its description and keywords, the user's tags).",
    input: z.strictObject({ path: z.string().min(1).max(1000) }),
  }),
  def({
    name: 'file_show',
    tier: 'read',
    description: 'Show a file to the user as a card whose Open button views it in the chat: PDFs, pictures, text files, Word and Excel files. Returns no file contents.',
    input: z.strictObject({ path: z.string().min(1).max(1000) }),
  }),
  def({
    name: 'file_read',
    tier: 'read',
    description: 'Read the text of a PDF or text file (for Word use doc_read, for Excel sheet_read). Long files come in parts: pass `from` for the next part.',
    input: z.strictObject({ path: z.string().min(1).max(1000), from: z.int().min(0).optional() }),
  }),
  def({
    name: 'file_rename',
    tier: 'write',
    description: 'Propose renaming a file inside its folder. Shows a card with the old and new name; nothing changes until the user clicks Rename. Never replaces another file. Keep the extension unless the user asks otherwise.',
    input: z.strictObject({ path: z.string().min(1).max(1000), newName: z.string().min(1).max(200).describe('Just the new name, e.g. "2026-10 Hydro invoice.pdf"') }),
  }),
  def({
    name: 'file_copy',
    tier: 'write',
    description: 'Propose copying a file into an allowed folder. Shows a card; the copy is made only when the user clicks Copy, and never over another file.',
    input: z.strictObject({
      path: z.string().min(1).max(1000),
      toFolder: z.string().min(1).max(1000).describe('e.g. "~/Documents/Legal"'),
      newName: z.string().min(1).max(200).optional().describe('A name for the copy; the same name when left out'),
    }),
  }),
  def({
    name: 'folder_create',
    tier: 'write',
    description: 'Propose a new folder inside an allowed folder. Shows a card; it is created only when the user clicks Create.',
    input: z.strictObject({ in: z.string().min(1).max(1000).describe('The folder to create it in, e.g. "~/Documents"'), name: z.string().min(1).max(200) }),
  }),
  def({
    name: 'note_create',
    tier: 'write',
    description: 'Propose a new plain-text (.txt) or Markdown (.md) file with the text you give. Shows a card with the start of the text; it is created only when the user clicks Create, and never over another file.',
    input: z.strictObject({
      folder: z.string().min(1).max(1000).optional().describe('Where it goes; ~/Documents when left out'),
      name: z.string().min(1).max(200).describe('e.g. "Packing list.md"; .txt is added when there is no .txt or .md'),
      text: z.string().max(200_000),
    }),
  }),
  // ── File search (F2) ──
  def({
    name: 'files_search',
    tier: 'read',
    description:
      "Search the index of the user's files by what they are about or what is in them, not just their name: each file has facts (type, size, when it was created and modified, pages, sheets, title, author), a short description and keywords written when it was indexed (pictures too, when the local vision model is on: \"the photo of the receipt\"), its text, and the user's own tags; when the local embedding model is on, files close in meaning match too (\"car insurance\" finds an auto policy). Use it for questions like \"the lease I signed last spring\", \"photos from the beach last July\", \"the contract that mentions a 90-day notice period\", \"invoices from Hetzner\" or \"spreadsheets about the budget\". Put the user's describing words in query. Best first; with no query, the newest files matching the filters. With a query, a card with the best 3 and Open buttons is shown to the user (every file named like the words, up to 5, when there are several); pass card: false when you are looking for a file for your own next step (to attach or play it, say). Then use the paths with file_read, doc_read, file_show and so on.",
    input: z.strictObject({
      query: z.string().min(1).max(300).optional().describe('Words to look for, e.g. "lease apartment 2026"'),
      kinds: z.array(z.enum(['pdf', 'image', 'word', 'sheet', 'text', 'video', 'audio', 'other'])).max(8).optional().describe('image is pictures and photos'),
      folder: z.string().min(1).max(1000).optional().describe('Only files below this folder, e.g. "~/Documents/Taxes"'),
      modifiedAfter: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD, in the user\'s timezone'),
      modifiedBefore: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD, not included'),
      createdAfter: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('YYYY-MM-DD: first made on or after this day (the date the file states, e.g. when a photo was taken, else the earliest date on disk)'),
      createdBefore: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD, not included'),
      limit: z.int().min(1).max(50).optional(),
      card: z.boolean().optional().describe('Show the best 3 on a card with Open buttons (default true when there is a query)'),
    }),
  }),
  def({
    name: 'file_results',
    tier: 'read',
    description:
      "The files an earlier files_search or files_list (with a query) found, again, numbered in the order given then, with which ones were on the results card and which are copies of each other. Use it for follow-ups on files found earlier (\"yes\", \"open it\", \"the second one\", \"show me the other two\") instead of searching again with new words. Pass show with numbers (up to 5) to put those files on a card with Open buttons, for example show: [2, 3] for \"the other two\" after a card that showed only number 1. set: 2 is the results before the latest.",
    input: z.strictObject({
      set: z.int().min(1).max(5).optional().describe('1 (default) for the latest results, 2 for the ones before'),
      show: z.array(z.int().min(1).max(50)).min(1).max(5).optional().describe('Numbers to put on a card with Open buttons'),
    }),
  }),
  def({
    name: 'file_tag',
    tier: 'write',
    description:
      "Propose adding or removing the user's own tags on a file in the index (e.g. \"taxes 2026\", \"warranty\"), so files_search finds it by them. Shows a card with the tags after the change; saved only when the user clicks. Changes nothing in the file itself.",
    input: z.strictObject({
      path: z.string().min(1).max(1000),
      add: z.array(z.string().min(1).max(40)).max(10).optional(),
      remove: z.array(z.string().min(1).max(40)).max(10).optional(),
    }),
  }),
  // ── Editing documents (D2) ──
  def({
    name: 'doc_edit',
    tier: 'write',
    description:
      'Propose changes to a Word (.docx) file: replace or delete text, format or restyle text, add paragraphs at the end. Shows a card listing every change; nothing is saved until the user clicks Save, and then it goes to a NEW file next to the original (report-edited.docx). Read the document with doc_read first and quote `find` text exactly as it appears. Set overwrite only when the user said in their own words to overwrite or replace the original.',
    input: z.strictObject({
      path: z.string().min(1).max(1000),
      changes: z.array(WordChange).min(1).max(MAX_CHANGES).describe('Applied in order'),
      overwrite: z.boolean().optional().describe('Save over the original (a backup is kept). Only when the user asked for it'),
    }),
  }),
  def({
    name: 'sheet_edit',
    tier: 'write',
    description:
      'Propose changes to one sheet of an Excel (.xlsx) file: set values or formulas, format cells, insert or delete rows and columns, sort, add a chart or table, fill a formula down. Shows a card listing every change; nothing is saved until the user clicks Save, and then it goes to a NEW file next to the original (sales-edited.xlsx). Read the cells with sheet_read first. Set overwrite only when the user said in their own words to overwrite or replace the original.',
    input: z.strictObject({
      path: z.string().min(1).max(1000),
      sheet: z.string().min(1).max(100).optional().describe('The sheet to change; the first sheet when left out'),
      changes: z.array(SheetChange).min(1).max(MAX_CHANGES).describe('Applied in order'),
      overwrite: z.boolean().optional().describe('Save over the original (a backup is kept). Only when the user asked for it'),
    }),
  }),
  def({
    name: 'doc_create',
    tier: 'write',
    description:
      'Propose a new Word or Excel file, in `folder` or the first document folder. Word: give `word` changes (usually one append with the paragraphs). Excel: give `sheet` changes (usually set with the rows, then format). Shows a card; the file is created only when the user clicks Save, and never over an existing file.',
    input: z
      .strictObject({
        name: z.string().min(1).max(120).describe('File name without folder, e.g. "Trip budget"'),
        kind: z.enum(['word', 'sheet']),
        folder: z.string().min(1).max(1000).optional().describe('An allowed folder, e.g. "~/Documents/Home"; the first document folder when left out'),
        word: z.array(WordChange).min(1).max(MAX_CHANGES).optional(),
        sheet: z.array(SheetChange).min(1).max(MAX_CHANGES).optional(),
      })
      .refine((a) => (a.kind === 'word' ? !!a.word && !a.sheet : !!a.sheet && !a.word), 'give `word` changes for a Word file or `sheet` changes for an Excel file'),
  }),
  // ── System controls (S1) ──
  def({
    name: 'system_status',
    tier: 'read',
    description:
      'Current state of this computer: Wi-Fi, Bluetooth, volume, audio output, microphone, brightness, night light, do not disturb, power profile, battery, CPU and memory, theme.',
    input: z.strictObject({}),
  }),
  def({
    name: 'wifi_networks',
    tier: 'read',
    description: 'Saved Wi-Fi networks and whether each is in range. New networks are joined in Omarchy\'s Network panel (system_panel_open with network), not here.',
    input: z.strictObject({}),
  }),
  def({
    name: 'bluetooth_devices',
    tier: 'read',
    description: 'Paired Bluetooth devices and which are connected.',
    input: z.strictObject({}),
  }),
  def({
    name: 'audio_outputs',
    tier: 'read',
    description: 'Audio outputs (speakers, headphones, HDMI) and which one is in use.',
    input: z.strictObject({}),
  }),
  def({
    name: 'theme_list',
    tier: 'read',
    description: 'Installed Omarchy themes and the current one.',
    input: z.strictObject({}),
  }),
  def({
    name: 'volume_set',
    tier: 'device',
    description: 'Set the output volume (0-100%) and/or mute or unmute. Setting a level also unmutes.',
    input: z
      .strictObject({ percent: z.int().min(0).max(100).optional(), muted: z.boolean().optional() })
      .refine((a) => a.percent !== undefined || a.muted !== undefined, 'give percent or muted'),
  }),
  def({
    name: 'brightness_set',
    tier: 'device',
    description: 'Set the brightness of the focused display (5-100%).',
    input: z.strictObject({ percent: z.int().min(5).max(100) }),
  }),
  def({
    name: 'wifi_on',
    tier: 'device',
    description: 'Turn Wi-Fi on. (Turning it off is wifi_off, which needs the user to confirm.)',
    input: z.strictObject({}),
  }),
  def({
    name: 'wifi_off',
    tier: 'write',
    description: 'Ask to turn Wi-Fi off. Shows a card; nothing changes until the user clicks Turn off.',
    input: z.strictObject({}),
  }),
  def({
    name: 'wifi_connect',
    tier: 'write',
    description: 'Ask to switch to a saved Wi-Fi network (from wifi_networks). Shows a card; nothing changes until the user clicks Connect.',
    input: z.strictObject({ network: z.string().min(1).max(64) }),
  }),
  def({
    name: 'bluetooth_power',
    tier: 'device',
    description: 'Turn Bluetooth on or off.',
    input: z.strictObject({ on: z.boolean() }),
  }),
  def({
    name: 'bluetooth_connection',
    tier: 'device',
    description: 'Connect or disconnect a paired Bluetooth device, by its name or address from bluetooth_devices.',
    input: z.strictObject({ device: z.string().min(1).max(64), action: z.enum(['connect', 'disconnect']) }),
  }),
  def({
    name: 'bluetooth_scan',
    tier: 'device',
    description:
      'Look for new Bluetooth devices nearby for a few seconds and show each one to the user on a card with a Pair button. You do not see their names; the user picks.',
    input: z.strictObject({}),
  }),
  def({
    name: 'bluetooth_forget',
    tier: 'write',
    description: 'Ask to forget (unpair) a paired Bluetooth device. Shows a card; nothing changes until the user clicks Forget.',
    input: z.strictObject({ device: z.string().min(1).max(64) }),
  }),
  def({
    name: 'night_light',
    tier: 'device',
    description: 'Turn night light (warmer screen colours) on or off.',
    input: z.strictObject({ on: z.boolean() }),
  }),
  def({
    name: 'do_not_disturb',
    tier: 'device',
    description: 'Turn do not disturb (silenced desktop notifications) on or off.',
    input: z.strictObject({ on: z.boolean() }),
  }),
  def({
    name: 'audio_output_set',
    tier: 'device',
    description: 'Switch sound to another output, by its description from audio_outputs.',
    input: z.strictObject({ output: z.string().min(1).max(128) }),
  }),
  def({
    name: 'microphone_mute',
    tier: 'device',
    description: 'Mute or unmute the microphone.',
    input: z.strictObject({ muted: z.boolean() }),
  }),
  def({
    name: 'power_profile_set',
    tier: 'device',
    description: 'Set the power profile.',
    input: z.strictObject({ profile: z.enum(['power-saver', 'balanced', 'performance']) }),
  }),
  def({
    name: 'system_panel_open',
    tier: 'device',
    description:
      "Open one of Omarchy's own settings panels on screen: network (Wi-Fi networks, joining a new one with its password), bluetooth (pairing and devices), audio (outputs, inputs, levels), display or power. Use it when the user asks to open or show Wi-Fi, Bluetooth, sound, display or power settings, or to join a new Wi-Fi network.",
    input: z.strictObject({ panel: z.enum(SETTINGS_PANEL_NAMES) }),
  }),
  def({
    name: 'screen_lock',
    tier: 'device',
    description: 'Lock the screen now.',
    input: z.strictObject({}),
  }),
  def({
    name: 'theme_set',
    tier: 'device',
    description: 'Switch to another installed Omarchy theme, by its name from theme_list.',
    input: z.strictObject({ name: z.string().min(1).max(64) }),
  }),
  // ── To-dos and reminders (T1) ──
  def({
    name: 'todos_list',
    tier: 'read',
    description: "The user's to-do list with each item's id, reminder time and due date (their local time). Open items only unless `done` is true.",
    input: z.strictObject({ done: z.boolean().optional().describe('Also list items already ticked off') }),
  }),
  def({
    name: 'todo_add',
    tier: 'device',
    description:
      'Add items to the user\'s to-do list, each optionally with a reminder time (a notification then) or a due date. Only for what the user asked in their own message. Times are the user\'s local time, worked out from the current time: "remind me at 4" today is "2026-11-07T16:00".',
    input: z.strictObject({
      items: z
        .array(
          z.strictObject({
            text: z.string().min(1).max(200).describe('What to do, in the user\'s words, e.g. "Call Ana" or "Milk"'),
            remindAt: z.string().optional().describe('Local time "2026-11-07T16:00" to remind the user'),
            due: z.string().optional().describe('Local date "2026-11-10" it is due, without a reminder'),
          }),
        )
        .min(1)
        .max(20),
    }),
  }),
  def({
    name: 'todo_update',
    tier: 'device',
    description: 'Change one item on the to-do list: its text, its reminder time (or take the reminder off) or its due date. Get the id from todos_list.',
    input: z.strictObject({
      id: z.string().max(20),
      text: z.string().min(1).max(200).optional(),
      remindAt: z.string().optional().describe('New local time "2026-11-07T17:00"'),
      noReminder: z.boolean().optional().describe('Take the reminder off'),
      due: z.string().optional().describe('New local due date "2026-11-10"'),
    }),
  }),
  def({
    name: 'todo_done',
    tier: 'device',
    description: 'Tick items off the to-do list ("done with the Ana call"). Get the ids from todos_list.',
    input: z.strictObject({ ids: z.array(z.string().max(20)).min(1).max(20) }),
  }),
  def({
    name: 'routine_show',
    tier: 'read',
    description:
      "Show the user's routines (their own saved instructions, one Markdown file each in their routines folder; not in Documents or their other folders). Without a name: the list, with each routine's phrases and schedule. With a name: that routine's whole file, also shown to the user on a card with Open in editor and Run. Use it whenever the user asks to see, view, open or check a routine.",
    input: z.strictObject({ name: z.string().min(1).max(80).optional().describe('The routine\'s name, file name or one of its phrases, e.g. "Focus time"') }),
  }),
  def({
    name: 'routine_change',
    tier: 'write',
    description:
      "Change one of the user's routines, or add a new one, when the user asks in their own message. Give the whole new file: a header between --- lines (name, say: phrases separated by commas, optional schedule like \"fri 16:00\", \"weekdays 08:30\" or \"daily 18:00\"), then the instructions. Call routine_show first when changing one. Only shows the user a card with the changes; nothing is saved until they click Save.",
    input: z.strictObject({
      file: z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/).describe('The file name without .md, letters, digits and dashes, e.g. "focus-time"; a new name adds a routine'),
      text: z.string().min(1).max(16_000).describe('The whole new file'),
    }),
  }),
  def({
    name: 'now',
    tier: 'read',
    description: 'Current date, time and timezone.',
    input: z.strictObject({}),
  }),
] as const;

export type AlphaToolName = (typeof ALPHA_TOOLS)[number]['name'];

export function toolByName(name: string): ToolDefinition | undefined {
  return ALPHA_TOOLS.find((t) => t.name === name);
}

/** Tool definitions in the shape the model adapter sends. */
export function toolSpecs(tools: readonly ToolDefinition[] = ALPHA_TOOLS): { name: string; description: string; parameters: Record<string, unknown> }[] {
  return tools.map((t) => {
    const { $schema: _drop, ...parameters } = z.toJSONSchema(t.input, { target: 'draft-7' }) as Record<string, unknown>;
    return { name: t.name, description: t.description, parameters };
  });
}
