import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { z } from 'zod';
import { WIDGET_KINDS, WidgetKind } from './protocol.js';
import { MONITOR_NAME } from './window.js';
import { appIds } from './brand.js';

/**
 * Reference to a secret held in the system keyring, e.g. `keyring:openrouter`.
 * Config files only ever hold references, never secret values.
 */
export const SecretRef = z
  .string()
  .regex(/^keyring:[a-z0-9][a-z0-9._-]{0,63}$/, 'must look like "keyring:<name>"');
export type SecretRef = z.infer<typeof SecretRef>;

export const ModelRoleConfig = z.strictObject({
  baseUrl: z.url({ protocol: /^https?$/ }),
  // Model names live in config only. Chosen per role after the A1 bake-off.
  model: z.string().min(1),
  apiKeyRef: SecretRef,
  maxTokens: z.int().positive().max(200_000).default(1024),
  // Sent only when set: many reasoning models reject it, and with OpenRouter's
  // require_parameters an unsupported field leaves no provider to route to.
  temperature: z.number().min(0).max(2).optional(),
  timeoutMs: z.int().positive().default(30_000),
  /** 'json_schema' where the provider supports it, else 'json_object' + zod validation. */
  structuredOutput: z.enum(['json_schema', 'json_object']).default('json_schema'),
  /**
   * Provider-specific request fields merged into every request body, e.g. OpenRouter's
   * `provider = { data_collection = "deny", require_parameters = true }`. Core fields
   * (model, messages, tools, stream...) always win over these.
   */
  extraBody: z.record(z.string(), z.unknown()).default({}),
  extraHeaders: z.record(z.string(), z.string()).default({}),
});
export type ModelRoleConfig = z.infer<typeof ModelRoleConfig>;

/** The cloud roles every config has. */
export const MODEL_ROLES = ['chat', 'triage', 'nightly'] as const;
export type CloudModelRole = (typeof MODEL_ROLES)[number];
/** L1: 'local' is the small model on this computer (Ollama), when [models.local] is set. */
export type ModelRole = CloudModelRole | 'local';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/**
 * L1: a small model served on this computer, by default Ollama's OpenAI-compatible API
 * (http://127.0.0.1:11434/v1, checked against docs.ollama.com on 2026-11-01). It sees file
 * names, window titles and system numbers, so it must be on this machine: only loopback
 * addresses are accepted. Ollama needs no key; one can still be given through the keyring.
 */
export const LocalModelConfig = ModelRoleConfig.extend({
  baseUrl: z
    .url({ protocol: /^https?$/ })
    .default('http://127.0.0.1:11434/v1')
    .refine((u) => LOOPBACK_HOSTS.has(new URL(u).hostname), 'the local model must be on this computer (127.0.0.1, localhost or ::1)'),
  apiKeyRef: SecretRef.optional(),
  maxTokens: z.int().positive().max(200_000).default(600),
  // Small models on a laptop CPU can take a while, more so the first call after a model loads.
  timeoutMs: z.int().positive().default(120_000),
  // Ollama documents JSON mode for /v1; json_schema support is not documented, so zod checks the answer.
  structuredOutput: z.enum(['json_schema', 'json_object']).default('json_object'),
  /**
   * A model on the same Ollama that can see pictures (e.g. "qwen3-vl:4b"), used only to describe
   * the pictures in [files] roots for search when [files] pictures = "local".
   */
  visionModel: z.string().min(1).max(200).optional(),
});
export type LocalModelConfig = z.infer<typeof LocalModelConfig>;

/**
 * F3: an embedding model on this computer for finding files by meaning, through Ollama's native
 * `POST /api/embed` (http://127.0.0.1:11434; returns L2-normalised vectors; checked against
 * docs.ollama.com on 2026-11-10). It reads file text, so like [models.local] it must be on this
 * machine: only loopback addresses are accepted. The model name is config, e.g. "embeddinggemma".
 */
export const EmbeddingsConfig = z.strictObject({
  baseUrl: z
    .url({ protocol: /^https?$/ })
    .default('http://127.0.0.1:11434')
    .refine((u) => LOOPBACK_HOSTS.has(new URL(u).hostname), 'the embedding model must be on this computer (127.0.0.1, localhost or ::1)'),
  model: z.string().min(1).max(200),
  timeoutMs: z.int().positive().default(60_000),
  /** Texts per call while indexing. */
  batchSize: z.int().min(1).max(64).default(16),
});
export type EmbeddingsConfig = z.infer<typeof EmbeddingsConfig>;

/**
 * V2: voice to text in the chat, from a whisper.cpp server on this computer (`whisper-server`,
 * `POST /inference` with a multipart `file`, `response_format=json` answers `{"text": ...}`;
 * its own default address is 127.0.0.1:8080; checked against github.com/ggml-org/whisper.cpp
 * examples/server on 2026-11-10). It hears the user's voice, so like [models.local] it must be on
 * this machine: only loopback addresses are accepted. The server loads its model itself (`-m`),
 * so no model name is needed here.
 */
export const SpeechConfig = z.strictObject({
  baseUrl: z
    .url({ protocol: /^https?$/ })
    // Not whisper-server's own 8080, which other programs often hold (it did on the real machine).
    .default('http://127.0.0.1:8178')
    .refine((u) => LOOPBACK_HOSTS.has(new URL(u).hostname), 'the speech model must be on this computer (127.0.0.1, localhost or ::1)'),
  /** Whisper's language code, e.g. "en" or "tr", or "auto" to detect it each time. */
  language: z.string().regex(/^(auto|[a-z]{2,3})$/, 'must be a language code such as "en", or "auto"').default('en'),
  /** The longest recording, in seconds; the chat stops listening at this point. */
  maxSeconds: z.int().min(5).max(120).default(60),
  timeoutMs: z.int().positive().default(60_000),
});
export type SpeechConfig = z.infer<typeof SpeechConfig>;

/** L1: jobs that can move from a cloud role to the local model, by listing them in assistant.localTasks. */
export const LOCAL_TASKS = ['mailTriage', 'fileSummaries', 'nightlySummary'] as const;
export type LocalTask = (typeof LOCAL_TASKS)[number];

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM');

/**
 * L1: the background system assistant. Code watches disk, memory and CPU and finds big unused
 * files and idle windows; the local model only words the advice and picks what to suggest.
 */
export const AssistantConfig = z.strictObject({
  enabled: z.boolean().default(true),
  monitor: z
    .strictObject({
      enabled: z.boolean().default(true),
      intervalSeconds: z.int().min(5).max(600).default(30),
      /** Folders whose drives are watched; one alert per drive. */
      disks: z.array(z.string().min(1).max(500)).min(1).max(8).default(['/', '~']),
      /** A drive is low below this share free, or below diskFreeGb, whichever comes first. */
      diskFreePercent: z.number().min(1).max(50).default(10),
      diskFreeGb: z.number().min(0.5).max(1000).default(10),
      /** Memory is low when less than this share is available, two samples in a row. */
      memoryFreePercent: z.number().min(1).max(50).default(10),
      /** The CPU is busy at this average over cpuMinutes. */
      cpuPercent: z.number().min(50).max(100).default(90),
      cpuMinutes: z.int().min(1).max(60).default(5),
      /** The same alert again at most this often, even if it recovers and drops again. */
      cooldownHours: z.number().min(0.25).max(72).default(6),
    })
    .prefault({}),
  review: z
    .strictObject({
      enabled: z.boolean().default(true),
      /** Local time after which the day's review is posted, once a day. */
      at: HHMM.default('09:00'),
      /** Files at least this big, in the [files] folders, not opened or changed for unusedDays. */
      minFileMb: z.number().min(1).max(100_000).default(100),
      unusedDays: z.int().min(1).max(3650).default(60),
      /** Windows not focused for this long count as idle. */
      idleAppHours: z.number().min(0.5).max(168).default(4),
      maxFiles: z.int().min(0).max(20).default(5),
      maxApps: z.int().min(0).max(20).default(5),
      /** A Move to Trash button on each suggested file; it runs only on the click and can be restored from the Trash. */
      trashButton: z.boolean().default(true),
    })
    .prefault({}),
  /** Jobs to run on the local model instead of their cloud role. Needs [models.local]. */
  localTasks: z.array(z.enum(LOCAL_TASKS)).max(LOCAL_TASKS.length).default([]),
});
export type AssistantConfig = z.infer<typeof AssistantConfig>;

const Endpoint = z.strictObject({
  host: z.string().min(1),
  port: z.int().min(1).max(65_535),
  // false only for the local GreenMail stack.
  tls: z.boolean().default(true),
});

export const MailConfig = z.strictObject({
  address: z.email(),
  username: z.string().min(1),
  passwordRef: SecretRef,
  imap: Endpoint,
  smtp: Endpoint,
  pollIntervalSeconds: z.int().min(10).default(30),
  batchWindowSeconds: z.int().min(0).default(20),
  /** Append a copy of sent mail to Sent. Turn off for servers that do it themselves (Gmail). */
  saveSentCopy: z.boolean().default(true),
});
export type MailConfig = z.infer<typeof MailConfig>;

/**
 * C1: Google Calendar through its REST API (v3), signed in once with OAuth for a desktop
 * app (`pnpm calendar:login`). Endpoints are config so tests can point them at a fake server.
 * Checked 2026-10-31 against Google's discovery document and OpenID configuration.
 */
export const CalendarConfig = z.strictObject({
  provider: z.literal('google').default('google'),
  /** The OAuth client of type "Desktop app" from the user's own Google Cloud project. Not a secret. */
  clientId: z.string().min(1),
  /** Desktop clients are public, but the secret still lives in the keyring like any other. */
  clientSecretRef: SecretRef.optional(),
  /** The refresh token from `pnpm calendar:login`. */
  tokenRef: SecretRef.default('keyring:calendar-google'),
  /** "primary" is the signed-in user's own calendar. */
  calendarId: z.string().min(1).max(200).default('primary'),
  /** Length of a new event when the user gives no end time. */
  defaultMinutes: z.int().min(5).max(24 * 60).default(30),
  /** The hours calendar_free looks in when the user names a day but no hours. */
  workday: z
    .strictObject({ start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) })
    .default({ start: '09:00', end: '18:00' }),
  apiBaseUrl: z.url({ protocol: /^https?$/ }).default('https://www.googleapis.com/calendar/v3'),
  /**
   * C3: the same Google sign-in also asks to read Google Contacts (contacts.readonly and
   * contacts.other.readonly), so "email Sam" finds Sam's address. Read only. The consent page
   * lets the user untick it; the calendar keeps working either way.
   */
  contacts: z.boolean().default(true),
  /** People API v1. Checked 2026-11-15 against https://people.googleapis.com/$discovery/rest?version=v1 (revision 20261111). */
  peopleApiBaseUrl: z.url({ protocol: /^https?$/ }).default('https://people.googleapis.com/v1'),
  authUrl: z.url({ protocol: /^https?$/ }).default('https://accounts.google.com/o/oauth2/v2/auth'),
  tokenUrl: z.url({ protocol: /^https?$/ }).default('https://oauth2.googleapis.com/token'),
});
export type CalendarConfig = z.infer<typeof CalendarConfig>;

/**
 * D1: Word (.docx) and Excel (.xlsx) files, read through WordCraft's and GridCraft's own
 * command-line tools (storytold/wordcraft, storytold/gridcraft; MIT OR Apache-2.0). They are
 * separate programs, not npm packages. Only files under `roots` are ever opened.
 */
export const DocsConfig = z.strictObject({
  enabled: z.boolean().default(true),
  /** Folders the chat may read documents from. `~` is the home folder. */
  roots: z.array(z.string().min(1).max(500)).min(1).max(8).default(['~/Documents']),
  /** The command-line tools. Absolute paths when the service doesn't see them on PATH. */
  wordCli: z.string().min(1).default('wordcraft-cli'),
  sheetCli: z.string().min(1).default('gridcraft-cli'),
  /** The desktop apps, started with the file as their one argument (doc_open_app). */
  wordApp: z.string().min(1).default('wordcraft'),
  sheetApp: z.string().min(1).default('gridcraft'),
  /**
   * How long one command may take. A chat tool also stops at the registry's 15 s limit;
   * showing a Word file (a PDF conversion, from the card's Open) gets three times this.
   */
  timeoutSeconds: z.int().min(2).max(60).default(12),
});
export type DocsConfig = z.infer<typeof DocsConfig>;

/**
 * F1: files in these folders can be listed, shown, read, renamed and copied from the chat,
 * and attachments saved into them. Word and Excel tools use these folders too.
 */
export const FilesConfig = z.strictObject({
  enabled: z.boolean().default(true),
  roots: z.array(z.string().min(1).max(500)).min(1).max(8).default(['~/Documents', '~/Downloads', '~/Videos']),
  /** Where an attachment's Save button saves unless another folder is picked on the card. */
  saveTo: z.string().min(1).max(500).default('~/Downloads'),
  /** F2: keep an index of the files (facts, summaries, tags) for files_search. */
  index: z.boolean().default(true),
  /** F2: describe each file with the triage model (about $0.001 a file). Off: facts and tags only. */
  summaries: z.boolean().default(true),
  /** F2: at most this many new summaries a day; the rest wait for the next day. */
  summariesPerDay: z.int().min(0).max(10_000).default(200),
  /** F2: index at most this many files. */
  maxIndexedFiles: z.int().min(100).max(200_000).default(20_000),
  /** F3: characters of each file's text kept for whole-text search; 0 turns it off. */
  fullTextChars: z.int().min(0).max(1_000_000).default(100_000),
  /** F3: search by meaning too, when [models.embeddings] is set. */
  meaning: z.boolean().default(true),
  /** F3: the least cosine similarity for a match by meaning (0 to 1; it depends on the embedding model). */
  meaningMinScore: z.number().min(0).max(1).default(0.3),
  /**
   * Photo descriptions for search (PNG and JPEG):
   * - "cloud" (the default): `pictureModel` on the triage role's connection and key, so photos are
   *   sent to that provider to be described; it counts against the daily cost cap.
   * - "local": [models.local] visionModel on this computer; photos never leave it.
   * - "off": pictures keep their facts and dates only.
   * true and false from before are "cloud" and "off".
   */
  pictures: z.preprocess((v) => (v === true ? 'cloud' : v === false ? 'off' : v), z.enum(['cloud', 'local', 'off'])).default('cloud'),
  /** The cloud model that describes photos (e.g. "meta/muse-ember" on OpenRouter); filled by setup from the provider preset. */
  pictureModel: z.string().trim().min(1).max(200).optional(),
  /** At most this many photo descriptions a day (apart from summariesPerDay); the rest wait for the next day. */
  picturesPerDay: z.int().min(0).max(10_000).default(200),
});
export type FilesConfig = z.infer<typeof FilesConfig>;

/** T1: the to-do list (`todos.md` in the config folder) and its reminders. */
export const TodosConfig = z.strictObject({
  enabled: z.boolean().default(true),
  /** How much later a reminder's Snooze button reminds again. */
  snoozeMinutes: z.int().min(5).max(24 * 60).default(60),
  /** A short chime when a reminder fires (never in quiet hours or while paused). */
  sound: z.boolean().default(true),
});
export type TodosConfig = z.infer<typeof TodosConfig>;

/** Routines: the user's own Markdown files in the config folder's `routines/`, run by a phrase, /run or a schedule. */
export const RoutinesConfig = z.strictObject({
  enabled: z.boolean().default(true),
  /** Open in editor: a program that opens a window, given the file (e.g. "gnome-text-editor"). Empty: a terminal running $EDITOR, else nvim. */
  editor: z.union([z.literal(''), z.string().regex(/^[A-Za-z0-9/_.+-]{1,200}$/, 'must be one program name, like gnome-text-editor')]).default(''),
});
export type RoutinesConfig = z.infer<typeof RoutinesConfig>;

/** T2: one card each morning with urgent mail, today's events and what is due. */
export const BriefConfig = z.strictObject({
  enabled: z.boolean().default(true),
  /** The brief comes the first time AI OS is in use after this local time each day (or with /brief). */
  after: HHMM.default('06:00'),
  /** At most this many urgent emails and events on the card. */
  maxMails: z.int().min(0).max(20).default(5),
  maxEvents: z.int().min(0).max(30).default(10),
});
export type BriefConfig = z.infer<typeof BriefConfig>;

/**
 * V1: watching videos in mpv from the chat. `player` is started with options aios-core
 * chooses, then `--`, then one absolute file path or one https link.
 */
export const VideoConfig = z.strictObject({
  enabled: z.boolean().default(true),
  /** mpv's command. An absolute path when the service doesn't see it on PATH. */
  player: z.string().min(1).max(500).default('mpv'),
  /** Play https links (YouTube and other sites mpv opens through yt-dlp). Off: only video files in `[files] roots`. */
  links: z.boolean().default(true),
});
export type VideoConfig = z.infer<typeof VideoConfig>;

/**
 * T8: opening links and web searches in Chromium from the chat. `browser` is started with
 * options aios-core chooses, then `--`, then one checked http(s) address.
 */
export const WebConfig = z.strictObject({
  enabled: z.boolean().default(true),
  /** The browser's command (Chromium, which the Astra package installs). An absolute path when the service doesn't see it on PATH. */
  browser: z.string().min(1).max(500).default('chromium'),
  /** Where web searches go: an https address with %s where the words go. */
  search: z
    .string()
    .min(1)
    .max(500)
    .regex(/^https:\/\/[^\s]+$/, 'must be an https:// address')
    .refine((s) => s.split('%s').length === 2, 'must contain %s once, where the search words go')
    .default('https://www.google.com/search?q=%s'),
  /** Let the chat read a page's text (web_read) when the user gives its link, to summarize it. */
  read: z.boolean().default(true),
  /** The most of a page that is read, in bytes, and the most of its text the model gets. */
  maxBytes: z.int().min(10_000).max(10_000_000).default(2_000_000),
  maxChars: z.int().min(1000).max(60_000).default(16_000),
});
export type WebConfig = z.infer<typeof WebConfig>;

/**
 * MU1: the music that is playing (Spotify, or any MPRIS player) through playerctl. `players`
 * is playerctl's --player list, tried in order; `%any` means any other player.
 */
export const MusicConfig = z.strictObject({
  enabled: z.boolean().default(true),
  players: z
    .array(z.string().regex(/^(%any|[A-Za-z0-9][A-Za-z0-9._-]{0,63})$/, 'a player name such as spotify, or %any'))
    .min(1)
    .max(8)
    .refine((a) => a.filter((p) => p === '%any').length <= 1, '%any at most once')
    .default(['spotify', '%any']),
  /** MU2: a quiet line above the message box naming the song that is playing. */
  nowPlaying: z.boolean().default(true),
});
export type MusicConfig = z.infer<typeof MusicConfig>;

/** MCP1: an app's id in config: a short lowercase word, the prefix of its tools' names (mcp_<id>_…). */
export const MCP_APP_ID = /^[a-z][a-z0-9]{0,15}$/;
/** MCP1: the name of a tool as the app calls it, as listed under `read`. */
export const MCP_TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/**
 * MCP1: one online app Astra connects to through MCP, by its web address only (Streamable HTTP
 * over https; nothing is run on this computer). Only the tools named in `read` are offered to
 * the chat, as read tier, and everything they return counts like email.
 */
export const McpAppConfig = z.strictObject({
  id: z.string().regex(MCP_APP_ID, 'a short lowercase word such as notion'),
  /** Shown to the user and to the model, e.g. "Notion". */
  name: z.string().min(1).max(40).regex(/^[\p{L}\p{N}][\p{L}\p{N} .&'+-]*$/u, 'letters, digits, spaces and . & \' + -'),
  url: z.url({ protocol: /^https$/ }).max(500),
  /** The app's tools that only read, by the app's own names. Nothing else is offered. */
  read: z.array(z.string().regex(MCP_TOOL_NAME, 'a tool name such as search')).max(40).default([]),
  /**
   * MCP3: the app asked for a sign-in, done in Settings (OAuth with PKCE); the login is in the
   * keyring as `keyring:mcp-<id>`, never in this file.
   */
  signIn: z.boolean().default(false),
});
export type McpAppConfig = z.infer<typeof McpAppConfig>;

export const McpConfig = z.strictObject({
  enabled: z.boolean().default(true),
  apps: z
    .array(McpAppConfig)
    .max(20)
    .refine((a) => new Set(a.map((x) => x.id)).size === a.length, 'each app needs its own id')
    .default([]),
  /** How long one call to an app may take. */
  timeoutSeconds: z.int().min(2).max(60).default(20),
  /** The most of one answer that is read, in bytes, and the most of its text the model gets. */
  maxBytes: z.int().min(10_000).max(10_000_000).default(2_000_000),
  maxChars: z.int().min(1000).max(60_000).default(12_000),
});
export type McpConfig = z.infer<typeof McpConfig>;

/** A phone number in international form, as Signal names an account: + and 7 to 15 digits. */
export const SIGNAL_NUMBER = /^\+[1-9]\d{6,14}$/;

/**
 * SG1: Signal messages through signal-cli, linked to the user's phone as a secondary device
 * (setup's Signal step shows the QR code). `account` is the phone number setup links; until
 * then Signal stays off. Messages are kept on this computer for `keepDays`.
 */
export const SignalConfig = z.strictObject({
  enabled: z.boolean().default(false),
  account: z.string().regex(SIGNAL_NUMBER, 'a phone number such as +905551234567').optional(),
  /** signal-cli's command. An absolute path when the service doesn't see it on PATH. */
  command: z.string().min(1).max(500).default('signal-cli'),
  /** A line in the chat (and a desktop notification) when a message arrives. */
  notify: z.boolean().default(true),
  keepDays: z.int().min(1).max(365).default(30),
});
export type SignalConfig = z.infer<typeof SignalConfig>;

/**
 * W1: tiles along the bottom of the chat screen. `pinned` is where a fresh install starts;
 * after the user pins or unpins one (/pin, /unpin or a click), their choice is kept instead.
 */
export const WidgetsConfig = z.strictObject({
  enabled: z.boolean().default(true),
  pinned: z
    .array(WidgetKind)
    .max(WIDGET_KINDS.length)
    .refine((a) => new Set(a).size === a.length, 'each widget at most once')
    .default(['checkup', 'brief', 'todos', 'focus']),
});
export type WidgetsConfig = z.infer<typeof WidgetsConfig>;

/**
 * Photo frames: a few small photos from one folder the user picked (Settings), standing beside
 * the chat like frames on a desk, each changing to another photo every `minutes`. Off unless
 * turned on. Only pictures by their bytes, never hidden files or links (core/src/frames.ts).
 * The user can pick which photos show, in Settings only.
 */
export const FramesConfig = z.strictObject({
  enabled: z.boolean().default(false),
  /** `~/…` or an absolute path; its photos and those one folder down are shown. */
  folder: z.string().min(1).max(500).default('~/Pictures'),
  /** How many frames stand beside the chat. */
  count: z.int().min(1).max(3).default(2),
  /** How long each photo stays before the frame shows another. */
  minutes: z.int().min(1).max(24 * 60).default(15),
  /**
   * `all`: every photo in the folder. `chosen`: only the ones ticked in Settings, kept in the
   * config folder's `frames.json` (core/src/frames.ts `FramePickFile`), never in this file.
   */
  pick: z.enum(['all', 'chosen']).default('all'),
  /** Files named like screenshots (`Screenshot…`, `screenshot-…`) are left out. */
  skipScreenshots: z.boolean().default(true),
});
export type FramesConfig = z.infer<typeof FramesConfig>;

/**
 * K1: the knowledge base about the user, `~/.config/aios/knowledge/about-me.md`, updated in the
 * background from new mail (triage results), calendar events, file descriptions and chat. It is
 * notes from outside text, never memory: the chat reads it only through knowledge_read, inside
 * <untrusted> tags, and nothing in it can call a tool, write memory or change config.
 */
/** K3: Gmail's inbox tabs, as its search names them (category:promotions). */
export const GMAIL_CATEGORIES = ['promotions', 'social', 'updates', 'forums'] as const;
export type GmailCategory = (typeof GMAIL_CATEGORIES)[number];
const SenderPattern = z
  .string()
  .max(320)
  .regex(/^([^\s@<>"]+@)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i, 'must be an address such as ana@home.example or a domain such as shop.example')
  .transform((s) => s.toLowerCase());

export const KNOWLEDGE_SOURCES = ['mail', 'calendar', 'files', 'chat'] as const;
export type KnowledgeSource = (typeof KNOWLEDGE_SOURCES)[number];

export const KnowledgeConfig = z.strictObject({
  enabled: z.boolean().default(true),
  /** How often it looks for what is new. */
  everyMinutes: z.int().min(15).max(24 * 60).default(60),
  /**
   * K6: false (the default): everything is read on the cloud model (`cloudModel`, else the nightly
   * model), and the local model ([models.local]) reads only when the cloud can't (no key, no
   * credit, the daily cap or `dailyBudgetUsd` spent). true: nothing goes to the cloud; mail, files
   * and chat are read on the local model only (more private, much less accurate). `model`,
   * `backfillModel` and `olderMail`'s "local"/"cloud" choice are kept only so older config files load.
   */
  localOnly: z.boolean().default(false),
  /** Before K6: the hourly updates' model. Ignored now (see localOnly). */
  model: z.enum(['local', 'cloud']).default('local'),
  sources: z.array(z.enum(KNOWLEDGE_SOURCES)).max(KNOWLEDGE_SOURCES.length).default([...KNOWLEDGE_SOURCES]),
  /** K2/K3: the first pass reads mail (INBOX and Sent) from this many days back (about 6 months), and every indexed file. 0: no first pass. */
  backfillDays: z.int().min(0).max(730).default(183),
  /** Before K6: the first pass's model. Ignored now (see localOnly). */
  backfillModel: z.enum(['local', 'cloud']).default('cloud'),
  /**
   * The model id for the knowledge base's cloud reading, on the nightly role's connection and key
   * (only the model swapped). Leave out to use the nightly model. Setup fills it from the provider
   * preset's `knowledgeModel` (providers.json) when it is not set.
   */
  cloudModel: z.string().trim().min(1).max(200).optional(),
  /** K2/K3: at most this many emails (after the filters below) and files in the first pass, newest first. */
  backfillMaxMails: z.int().min(0).max(50_000).default(5000),
  backfillMaxFiles: z.int().min(0).max(5000).default(300),
  /** K2: emails and files read per run (the first pass runs every five minutes until it is done). */
  perRun: z.int().min(1).max(500).default(40),
  /** Calendar events this many days back and ahead. */
  calendarDays: z.int().min(0).max(30).default(7),
  /** One copy of the file a day is kept in knowledge/history for this many days. */
  keepDays: z.int().min(1).max(90).default(14),
  /**
   * K3: mail older than the first pass. "local-overnight" (the default): read only in the
   * `overnight` hours, newest first. "cloud": at any hour. "off": never. K6: on the cloud model
   * under `dailyBudgetUsd` either way, or the local model with localOnly.
   */
  olderMail: z.enum(['off', 'local-overnight', 'cloud']).default('local-overnight'),
  /** K3: how far back older mail goes, in months before the first pass's window. */
  olderMailMonths: z.int().min(0).max(240).default(60),
  /**
   * No mail older than this many years is listed or read, by the first pass, older mail or the
   * profiles' look at headers (about 2 years by default). It moves forward with time: mail that
   * falls out of it and is still waiting is dropped, and what was already read stays. 0: no limit.
   */
  mailYears: z.int().min(0).max(20).default(2),
  /** K3: the hours older mail is read in when olderMail is "local-overnight". */
  overnight: z.strictObject({ start: HHMM, end: HHMM }).default({ start: '01:00', end: '07:00' }),
  /** K3: Gmail tabs never read (Gmail only; other servers have no tabs). */
  skipCategories: z.array(z.enum(GMAIL_CATEGORIES)).max(GMAIL_CATEGORIES.length).default([...GMAIL_CATEGORIES]),
  /** K3: skip bulk and automated mail by its headers (List-Unsubscribe, Precedence: bulk, Auto-Submitted, noreply@ senders). */
  skipAutomated: z.boolean().default(true),
  /** K3: addresses (ana@home.example) or domains (shop.example) never read. Your own sent mail is always read. */
  skipSenders: z.array(SenderPattern).max(500).default([]),
  /** K3: addresses or domains always read, even when a filter above would skip them. */
  alwaysSenders: z.array(SenderPattern).max(500).default([]),
  /**
   * K3: the most the knowledge base spends on the cloud model in a day (as the provider reports
   * it), inside cost.dailyCapUsd, so reading old mail never uses up the chat's budget. 0: no cloud reading.
   */
  dailyBudgetUsd: z.number().min(0).max(50).default(0.5),
  /** K4: a wiki page per person, project and organisation in knowledge/people, projects and orgs, with index.md and log.md. */
  wiki: z.boolean().default(true),
  /** K4: pages whose summary is rewritten per run when they get new facts (one small call each, no tools). 0: summaries are never written. */
  pageSummariesPerRun: z.int().min(0).max(100).default(10),
  /** K4: the check for old commitments, duplicates and pages with no links, every this many days. 0: only /knowledge check. */
  checkEveryDays: z.int().min(0).max(90).default(7),
  /**
   * Profiles: each person's wiki page also says who they are (Google Contacts, saved contacts
   * only), how you know them (only when something states it) and your recent conversations
   * (mail headers and Signal counts). A person is someone you wrote to, by email or on Signal.
   */
  profiles: z.boolean().default(true),
  /** Profiles: people looked up in Google Contacts per run, by address or number ([calendar] contacts must be on). 0: never. */
  contactsPerRun: z.int().min(0).max(200).default(20),
});
export type KnowledgeConfig = z.infer<typeof KnowledgeConfig>;

/**
 * P1: how the assistant talks. `name` is what it calls itself in chat; `tone` is where a fresh
 * install starts, and /tone changes it from the chat after that (the user's own typing only:
 * no tool can, and nothing in an email or document can). The name goes into the system prompt,
 * so it is kept to a short run of letters, spaces, apostrophes and hyphens.
 */
export const PERSONALITY_TONES = ['friendly', 'playful', 'neutral', 'concise'] as const;
export const Tone = z.enum(PERSONALITY_TONES);
export type Tone = z.infer<typeof Tone>;

export const PersonalityConfig = z.strictObject({
  name: z
    .string()
    .regex(/^[\p{L}][\p{L} '-]{0,29}$/u, 'must be a short name made of letters, spaces, apostrophes or hyphens')
    .default('Astra'),
  tone: Tone.default('friendly'),
});
export type PersonalityConfig = z.infer<typeof PersonalityConfig>;

const HourMinute = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM');

export const AiosConfig = z.strictObject({
  user: z.strictObject({
    name: z.string().min(1),
    timezone: z.string().min(1),
  }),
  models: z.strictObject({
    chat: ModelRoleConfig,
    triage: ModelRoleConfig,
    nightly: ModelRoleConfig,
    /** L1: leave out to run without a local model; the system assistant then writes its own plain text. */
    local: LocalModelConfig.optional(),
    /** F3: leave out to search files by words only. */
    embeddings: EmbeddingsConfig.optional(),
    /** V2: leave out to keep the chat's microphone button off. */
    speech: SpeechConfig.optional(),
  }),
  mail: MailConfig,
  /** C1: leave out to run without a calendar. */
  calendar: CalendarConfig.optional(),
  notifications: z
    .strictObject({
      /** Off unless set: at most this many urgent-mail peeks an hour. Mail itself is never held back. */
      maxPerHour: z.int().min(1).optional(),
      quietHours: z
        .strictObject({ start: HourMinute, end: HourMinute })
        .optional(),
    })
    .default({}),
  memory: z
    .strictObject({
      /** Token budget for one chat request: system prompt, profile, recalled notes and recent turns. */
      contextTokens: z.int().min(2000).max(200_000).default(32_000),
      /** Local time after which yesterday's chat is summarised (plan §6). */
      nightlyAt: HourMinute.default('03:00'),
    })
    .default({ contextTokens: 32_000, nightlyAt: '03:00' }),
  cost: z.strictObject({ dailyCapUsd: z.number().positive().default(2) }).default({ dailyCapUsd: 2 }),
  ui: z
    .strictObject({
      port: z.int().min(1024).max(65_535).default(7777),
      kiosk: z.boolean().default(true),
      /** Older chat messages fade while the user is away from the chat; false keeps them solid. */
      fade: z.boolean().default(true),
    })
    .default({ port: 7777, kiosk: true, fade: true }),
  /** S6/S7: the screen AI OS takes over. The chat is always full screen there and apps open elsewhere. */
  screen: z
    .strictObject({
      /** Hyprland output name, e.g. "eDP-1". Empty: the screen the chat window is on. */
      monitor: z.union([z.literal(''), z.string().regex(MONITOR_NAME, 'must be a Hyprland monitor name such as eDP-1')]).default(''),
      /** S6 settings, no longer used since S7; still accepted so an older config.toml loads. */
      defaultPlace: z.enum(['auto', 'over', 'beside', 'screen']).optional(),
      keep: z.boolean().optional(),
    })
    .default({ monitor: '' }),
  /** D1: reading Word and Excel files. */
  docs: DocsConfig.default({
    enabled: true,
    roots: ['~/Documents'],
    wordCli: 'wordcraft-cli',
    sheetCli: 'gridcraft-cli',
    wordApp: 'wordcraft',
    sheetApp: 'gridcraft',
    timeoutSeconds: 12,
  }),
  /** F1: managing files in a few folders. */
  files: FilesConfig.default({
    enabled: true,
    roots: ['~/Documents', '~/Downloads', '~/Videos'],
    saveTo: '~/Downloads',
    index: true,
    summaries: true,
    summariesPerDay: 200,
    maxIndexedFiles: 20_000,
    fullTextChars: 100_000,
    meaning: true,
    meaningMinScore: 0.3,
    pictures: 'cloud',
    picturesPerDay: 200,
  }),
  /** L1: the background system assistant on the local model. */
  assistant: AssistantConfig.prefault({}),
  /** T1: to-dos and reminders. */
  todos: TodosConfig.prefault({}),
  /** T2: the morning brief. */
  brief: BriefConfig.prefault({}),
  /** Routines run by a phrase, /run or a schedule. */
  routines: RoutinesConfig.prefault({}),
  /** V1: watching videos in mpv. */
  video: VideoConfig.prefault({}),
  /** T8: links and web searches in Chromium. */
  web: WebConfig.prefault({}),
  /** MU1: pausing, skipping and naming the music that is playing. */
  music: MusicConfig.prefault({}),
  /** SG1: Signal messages through signal-cli. */
  signal: SignalConfig.prefault({}),
  /** W1: tiles along the bottom of the chat screen. */
  widgets: WidgetsConfig.prefault({}),
  /** Photo frames beside the chat. */
  frames: FramesConfig.prefault({}),
  /** K1: the hourly knowledge base about the user. */
  knowledge: KnowledgeConfig.prefault({}),
  /** P1: the assistant's name and tone. */
  personality: PersonalityConfig.prefault({}),
  /** MCP1: online apps connected through MCP, reading only. */
  mcp: McpConfig.prefault({}),
  /** S4: building apps with Claude Code. */
  builder: z
    .strictObject({
      enabled: z.boolean().default(true),
      /** Claude Code's command. An absolute path when the service doesn't see it on PATH. */
      command: z.string().min(1).default('claude'),
      /** Passed to Claude Code as --model when set; otherwise it uses its own default. */
      model: z.string().min(1).optional(),
      /** The highest spending cap a Build card offers. */
      maxBudgetUsd: z.number().positive().max(50).default(5),
      /** The caps a Build card offers to pick from; any above maxBudgetUsd are left out. */
      budgetChoicesUsd: z.array(z.number().positive().max(50)).min(1).max(4).default([1, 2, 5]),
      timeoutMinutes: z.int().min(1).max(60).default(15),
      /**
       * S5: every built app gets a "Change this app" button that sends a change request to the
       * chat as a Change card. Off takes the button out of all built apps at the next start.
       */
      changeButton: z.boolean().default(true),
    })
    .default({ enabled: true, command: 'claude', maxBudgetUsd: 5, budgetChoicesUsd: [1, 2, 5], timeoutMinutes: 15, changeButton: true }),
});
export type AiosConfig = z.infer<typeof AiosConfig>;

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

/** Parse and validate config TOML. Throws ConfigError with readable issues. */
export function parseConfig(toml: string): AiosConfig {
  let raw: unknown;
  try {
    raw = parseToml(toml);
  } catch (err) {
    throw new ConfigError(`config is not valid TOML: ${(err as Error).message}`);
  }
  const result = AiosConfig.safeParse(raw);
  if (!result.success) {
    throw new ConfigError(`config is invalid:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export function serializeConfig(config: AiosConfig): string {
  return stringifyToml(AiosConfig.parse(config));
}

/** ~/.config/astra (respects XDG_CONFIG_HOME); ~/.config/aios for an install made before R1 (brand.ts). */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME || `${env.HOME ?? ''}/.config`;
  return `${base}/${appIds(env).dir}`;
}
