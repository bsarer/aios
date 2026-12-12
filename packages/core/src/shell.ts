/**
 * The core shell: owns the agent, pause state, status and the set of connected UIs.
 * Transport-agnostic; server.ts wires it to WebSockets.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ChatItem, type ClientMessage, type ServerEvent, type SignalRow, type Status, type TodoAction, type Theme, WallpaperDim } from '@aios/shared';
import { Agent } from './agent.js';
import type { AuditLog } from './audit.js';
import { HELP_TEXT, parseCommand } from './commands.js';
import { type FileIndexer, indexStatusText } from './files/indexer.js';
import { cleanFact } from './memory/files.js';
import type { CalendarActions } from './calendar/actions.js';
import type { DocActions } from './docs/actions.js';
import type { FileActions } from './files/actions.js';
import type { AttachmentFiles } from './mail/attachments.js';
import type { DocumentFiles } from './docs/viewer.js';
import type { ApprovalBroker } from './mail/approvals.js';
import type { MailActions } from './mail/actions.js';
import type { Memory } from './memory/memory.js';
import { localDate } from './memory/nightly.js';
import { memoryProposeTool } from './memory/tool.js';
import type { ModelClient } from './model.js';
import { type Store, startOfDay } from './store.js';
import type { Battery, Wifi } from './status/system.js';
import type { SystemActions } from './system/actions.js';
import type { ToolRegistry } from './tools/registry.js';
import { WIDGET_TITLES, type WidgetBoard, widgetByName } from './widgets/widgets.js';
import { type FeedbackLog, feedbackListText } from './feedback.js';
import { isWarm, type Personality, TONE_LINES, TONE_NAMES, toneByName } from './personality.js';
import type { UpdateCheck } from './update.js';
import type { MusicAction } from './music/player.js';
import type { NowPlayingWatch } from './music/now-playing.js';
import type { SignalActions } from './signal/actions.js';
import { pickWeb } from './web/tools.js';
import type { FocusSounds } from './focus.js';
import type { PhotoFrames } from './frames.js';
import type { Wallpaper } from './wallpaper.js';
import { nextSlot, ROUTINE_TURN_PREFIX, type Routine, type RoutineFolder, scheduleText } from './routines/routines.js';
import type { RoutineActions } from './routines/actions.js';
import { namedApp } from './mcp/catalog.js';

/** MU1: /music's words, mapped by code to music_control's actions. */
const MUSIC_WORDS: Record<string, MusicAction> = {
  play: 'play',
  resume: 'play',
  pause: 'pause',
  stop: 'pause',
  toggle: 'toggle',
  next: 'next',
  skip: 'next',
  previous: 'previous',
  prev: 'previous',
  back: 'previous',
};

export interface ShellOptions {
  store: Store;
  model: Pick<ModelClient, 'stream'>;
  tools: ToolRegistry;
  audit: AuditLog;
  userName: string;
  timeZone: string;
  modelName: string;
  costCapUsd: number;
  /** `[ui] fade`: false tells the chat to keep older messages solid. Default: they fade. */
  fade?: boolean;
  readBattery: () => Promise<Battery | null>;
  readWifi: () => Promise<Wifi | null>;
  theme?: Theme;
  /** Called after /resume, so queued work (mail triage) can catch up. */
  onResume?: () => void;
  /** Called when the user clicks Ignore on a mail in a notification. */
  onIgnoreMail?: (mailId: string) => void;
  /** Draft cards and the Send click (A5). Without it, draft messages are ignored. */
  approvals?: ApprovalBroker;
  /** Cards for system changes that need a click (S1). Without it, action messages are ignored. */
  systemActions?: SystemActions;
  /** Calendar change cards and their clicks (C1). Without it, event messages are ignored. */
  calendarActions?: CalendarActions;
  /** Word and Excel change cards and their clicks (D2). Without it, doc_change messages are ignored. */
  docActions?: DocActions;
  /** Trash and Unsubscribe cards and their clicks. Without it, mail_action messages are ignored. */
  mailActions?: Pick<MailActions, 'confirm' | 'discard' | 'proposeTrash' | 'proposeUnsubscribe'>;
  /** File change cards and their clicks (F1). Without it, file_change messages are ignored. */
  fileActions?: FileActions;
  /** The file index (F2). Without it, /reindex says file search is off. */
  fileIndex?: Pick<FileIndexer, 'reindex' | 'status'>;
  /** Save buttons on attachment cards (F1). Without it, attachment_save is ignored. */
  attachments?: Pick<AttachmentFiles, 'save'>;
  /** D3: Edit on a document card. Without it, document_edit is ignored. */
  documents?: Pick<DocumentFiles, 'edit'>;
  /** S7: where apps open now, for the status strip's hint. Without it, the hint is left out. */
  chatWindow?: { readonly appsAt: 'screen' | 'workspace' | null };
  /** V2: the microphone button is on, with this longest recording. Without it, the button stays off. */
  voice?: { maxSeconds: number };
  /** Open on a finished build's message (S4): opens the app that Build card built. */
  openBuiltApp?: (actionId: string) => Promise<void>;
  /** L1: the morning review's buttons and /checkup. Without it, cleanup clicks are ignored and /checkup says the assistant is off. */
  cleanup?: { act: (id: string, list: 'file' | 'app', n: number, action: 'trash' | 'close' | 'keep', hash: string) => Promise<void>; run: () => Promise<'nothing' | 'posted'> };
  /** T1: to-do cards' buttons. Without it, todo_action messages are ignored. */
  todos?: { act: (id: string, todoId: string, action: TodoAction, hash: string) => void; listCard?: () => unknown };
  /** W1: tiles along the bottom of the chat screen. Without it, there are none and /pin says they are off. */
  widgets?: Pick<WidgetBoard, 'current' | 'refresh' | 'setPinned' | 'pinned'>;
  /** T2: the morning brief, checked whenever AI OS is in use, and /brief. Without it, /brief says it is off. */
  brief?: { runIfDue: () => Promise<unknown>; run: () => Promise<unknown> };
  /** V1: /play. Picks the video from the user's words; the play itself goes through the registry's video_play. */
  video?: { pick: (text: string) => Promise<{ args: { path: string } | { url: string } } | { error: string }> };
  /** MU1: /music says what is playing, in a line written by code; its changes go through the registry's music_control. */
  music?: { now: () => Promise<string> };
  /** MU2: the quiet now-playing line above the message box (plain text on the screen only, never a chat item). */
  nowPlaying?: Pick<NowPlayingWatch, 'current' | 'check'>;
  /** SG1: Signal message cards' Send and Discard, and /signal's status line. Without it, signal messages are ignored and /signal says Signal is off. */
  /** MCP1: /apps, written by code. Without it, /apps says no apps are connected. */
  mcpApps?: { text: () => string; connected?: (id: string) => boolean };
  signal?: { actions: Pick<SignalActions, 'send' | 'discard' | 'edit'>; status: () => string; recent?: () => SignalRow[] };
  /** K1: /knowledge shows the knowledge base and /knowledge update updates it. Without it, /knowledge says it is off. */
  knowledge?: {
    view: () => string;
    run: () => Promise<{ by: 'model' | 'code'; error?: string } | null>;
    /** K5: /knowledge why <words>: where the matching lines came from, written by code. */
    why?: (query: string) => string;
    /** K5: /knowledge wrong <number>: the user's own typing takes a line out for good. There is no tool for it. */
    wrong?: (id: number) => string;
    /** K4: /knowledge check, written by code. */
    check?: () => string;
    /** K4: files a reply the user saved (their click) as a wiki page; its id, or null. */
    save?: (text: string) => string | null;
  };
  /** L1: the system numbers, written by code, for /checkup. */
  resources?: () => Promise<string[]>;
  /** P1: the install checks for /doctor, written by code. Without it, /doctor says to run `pnpm doctor`. */
  doctor?: () => Promise<string[]>;
  /** U1: /update and its Update button. Without it, /update says to run `astra update` in a terminal. */
  updates?: {
    check: () => Promise<UpdateCheck>;
    open: () => Promise<string>;
    /** The commit this copy was built from (`BUILD_INFO.json`), or null for a copy run from a checkout. */
    installed?: () => string | null;
  };
  /** Long-term memory (A3). Without it, /memory and friends say memory is off. */
  memory?: Memory;
  /** P1: the assistant's name and tone, and /tone. Without it, the chat is Astra, friendly, and /tone says so. */
  personality?: Pick<Personality, 'voice' | 'tone' | 'setTone'>;
  /** The picture behind the chat and /wallpaper. Without it, /wallpaper says it is off. */
  wallpaper?: Pick<Wallpaper, 'current' | 'setFromPath' | 'setDim' | 'remove' | 'samples' | 'sampleByName' | 'useSample'>;
  /** Focus sounds: /focus and the Focus tile. Without it, /focus says they are off. */
  focus?: Pick<FocusSounds, 'current' | 'set' | 'command'>;
  /** Photo frames beside the chat (Settings only; there is no command or tool for them). */
  frames?: Pick<PhotoFrames, 'current'>;
  /** The home folder /wallpaper's paths start from. Default: the user's. */
  home?: string;
  /** The Settings gear and /settings: opens the setup window. Without it, they say to run `astra settings`. */
  settings?: { open: (o?: { connect?: string | null }) => Promise<void> };
  /** /feedback: the user's improvement ideas. Without it, /feedback says it is off. */
  feedback?: Pick<FeedbackLog, 'add' | 'list' | 'remove' | 'path'>;
  /**
   * Routines: the user's own Markdown files. A message that is exactly one of a routine's phrases,
   * or /run, runs it; /routines lists them. Without it, /routines says they are off.
   */
  routines?: Pick<RoutineFolder, 'load' | 'match' | 'byName' | 'dir' | 'display' | 'read'>;
  /** Routines: Open in editor, and Save or Discard on a routine change card (the user's clicks). */
  routineActions?: Pick<RoutineActions, 'confirm' | 'discard' | 'open'>;
  /** A desktop notification, for a routine that starts on its schedule. */
  notify?: (title: string, body: string) => void;
  /** Where /export writes. Default: the memory folder. */
  exportDir?: string;
  clock?: () => Date;
}

type Listener = (ev: ServerEvent) => void;

const normalizeSpaces = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, 200);

export class Shell {
  readonly agent: Agent;
  private readonly listeners = new Set<Listener>();
  private running: AbortController | null = null;
  private battery: Battery | null = null;
  private wifi: Wifi | null = null;
  private theme: Theme;
  private mail: Status['mail'] = 'not_configured';
  private readonly clock: () => Date;

  constructor(private readonly o: ShellOptions) {
    this.clock = o.clock ?? (() => new Date());
    this.theme = o.theme ?? {};
    const personality = o.personality;
    this.agent = new Agent({
      model: o.model,
      tools: o.tools,
      store: o.store,
      userName: o.userName,
      timeZone: o.timeZone,
      emit: (ev) => this.broadcast(ev),
      clock: this.clock,
      ...(o.memory ? { memory: o.memory } : {}),
      ...(personality ? { voice: () => personality.voice() } : {}),
    });
    if (o.memory) o.tools.register(memoryProposeTool({ memory: o.memory, post: (item) => this.agent.post(item), clock: this.clock }));
  }

  get paused(): boolean {
    return this.o.store.getSetting('paused') === '1';
  }

  get busy(): boolean {
    return this.running !== null;
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    l(this.hello());
    void this.o.widgets?.refresh();
    void this.o.nowPlaying?.check();
    // T2: a chat window opening counts as AI OS being in use.
    this.briefIfDue();
    return () => this.listeners.delete(l);
  }

  private hello(): ServerEvent {
    const clearedAt = this.o.store.clearedAt;
    return {
      type: 'hello',
      userName: this.o.userName,
      items: this.o.store.recentItems(),
      status: this.status(),
      theme: this.theme,
      ...(this.o.widgets ? { widgets: this.o.widgets.current() } : {}),
      ...(clearedAt === null ? {} : { clearedAt }),
      ...(this.o.signal?.recent ? { signals: this.o.signal.recent() } : {}),
      ...(this.o.wallpaper ? { wallpaper: this.o.wallpaper.current() } : {}),
      ...(this.o.focus ? { focus: this.o.focus.current() } : {}),
      ...(this.o.frames ? { frames: this.o.frames.current() } : {}),
      ...(this.o.nowPlaying ? { nowPlaying: this.o.nowPlaying.current() } : {}),
    };
  }

  /** Whether a chat screen is open. */
  get watched(): boolean {
    return this.listeners.size > 0;
  }

  /**
   * Clear: the user's own click or /clear. Every open chat starts again with the greeting, and the
   * model's context starts after it. Nothing is deleted. Works while paused; not mid-reply.
   */
  private clearChat(via: 'click' | 'command'): void {
    if (this.running) {
      this.agent.notice('note', 'Still working on the last request. Press Esc to stop it, then Clear.');
      return;
    }
    this.o.store.clearChat(this.clock().getTime());
    this.o.audit.append({ kind: 'chat', event: 'clear', via });
    const hello = this.hello();
    this.broadcast(hello);
    this.greet();
  }

  /** T2: posts today's brief if it is due; never in the way of anything else. */
  briefIfDue(): void {
    void this.o.brief?.runIfDue().catch((err: unknown) => this.o.audit.append({ kind: 'brief', event: 'error', error: (err as Error).message.slice(0, 200) }));
  }

  broadcast(ev: ServerEvent): void {
    for (const l of this.listeners) l(ev);
  }

  status(): Status {
    const since = startOfDay(this.clock().getTime(), this.o.timeZone);
    return {
      battery: this.battery,
      wifi: this.wifi,
      mail: this.mail,
      agent: this.paused ? 'paused' : this.busy ? 'working' : 'idle',
      costTodayUsd: this.o.store.usageSince(since).costUsd,
      costCapUsd: this.o.costCapUsd,
      model: this.o.modelName,
      ...(this.o.chatWindow?.appsAt ? { appsAt: this.o.chatWindow.appsAt } : {}),
      ...(this.o.voice ? { voice: { maxSeconds: this.o.voice.maxSeconds } } : {}),
      ...(this.o.knowledge?.save ? { knowledge: true as const } : {}),
      ...(this.o.signal ? { signal: true as const } : {}),
      ...(this.o.fade === false ? { fade: false as const } : {}),
    };
  }

  pushStatus(): void {
    this.broadcast({ type: 'status', status: this.status() });
  }

  /** Save and re-render an existing chat item. */
  patchItem(item: ChatItem): void {
    this.o.store.saveItem(item);
    this.broadcast({ type: 'patch', id: item.id, item });
  }

  setMailStatus(mail: Status['mail']): void {
    if (mail === this.mail) return;
    this.mail = mail;
    this.pushStatus();
  }

  setTheme(theme: Theme): void {
    this.theme = theme;
    this.broadcast({ type: 'theme', theme });
  }

  async refreshSystemStatus(): Promise<void> {
    [this.battery, this.wifi] = await Promise.all([this.o.readBattery(), this.o.readWifi()]);
    this.pushStatus();
  }

  /** Time-aware greeting shown when the daemon starts. The mail catch-up joins it in A4. */
  greet(): void {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: this.o.timeZone, hour: '2-digit', hourCycle: 'h23' }).format(this.clock()));
    const part = hour < 5 ? 'Hello' : hour < 12 ? 'Morning' : hour < 18 ? 'Afternoon' : 'Evening';
    this.agent.post({
      kind: 'assistant',
      id: randomUUID(),
      text: `${part}, ${this.o.userName}. What can I do for you?`,
      at: this.clock().getTime(),
      streaming: false,
    });
  }

  /** Handle a validated client message. Returns when any resulting work is finished. */
  async handle(msg: ClientMessage): Promise<void> {
    if (msg.type === 'stop') {
      this.running?.abort();
      return;
    }
    if (msg.type === 'memory') return this.decideMemory(msg.id, msg.decision);
    if (msg.type === 'mail_ignore') return this.ignoreMail(msg.itemId, msg.mailId);
    if (msg.type === 'draft_send' || msg.type === 'draft_edit' || msg.type === 'draft_discard') return this.draftAction(msg);
    if (msg.type === 'event_confirm' || msg.type === 'event_discard') return this.calendarAction(msg);
    if (msg.type === 'doc_change_confirm' || msg.type === 'doc_change_discard') return this.docChangeAction(msg);
    // SG1: the user's own click on a Signal card; the broker checks its hash and state before anything is sent. Works while paused, like Send on a draft.
    if (msg.type === 'signal_send' || msg.type === 'signal_discard' || msg.type === 'signal_edit') return this.signalAction(msg);
    if (msg.type === 'file_change_confirm' || msg.type === 'file_change_discard') return this.fileChangeAction(msg);
    // The user's own clicks: Delete or Unsubscribe in the inbox (a card, no model), and the card's own buttons. Work while paused, like Send.
    if (msg.type === 'mail_action_propose' || msg.type === 'mail_action_confirm' || msg.type === 'mail_action_discard') return this.mailAction(msg);
    // The user's own click on Save, so like Send on a draft it works while paused.
    if (msg.type === 'attachment_save') return void (await this.o.attachments?.save(msg.id, msg.folder));
    // D3: the user's own click on Edit; the card's file is checked again before its app opens. Works while paused.
    if (msg.type === 'document_edit') return this.o.documents?.edit(msg.id);
    // L1: the user's own click on a morning review row; the review checks its hash and the file or window first.
    if (msg.type === 'cleanup_action') return this.o.cleanup?.act(msg.id, msg.list, msg.n, msg.action, msg.hash);
    // T1: the user's own click on a to-do row; checked against its hash and the list first. Works while paused.
    if (msg.type === 'todo_action') return this.o.todos?.act(msg.id, msg.todoId, msg.action, msg.hash);
    if (msg.type === 'action_confirm' || msg.type === 'action_cancel' || msg.type === 'action_stop') return this.systemAction(msg);
    // W1: the user's own click on a tile, or on its pin buttons. Nothing else reaches setPinned.
    if (msg.type === 'widget_pin') {
      if (!this.o.widgets) return;
      this.o.widgets.setPinned(msg.widget, msg.pinned, 'click');
      return;
    }
    if (msg.type === 'widget_open') {
      this.o.audit.append({ kind: 'widgets', event: 'open', widget: msg.widget });
      return this.command(msg.widget === 'focus' ? { name: 'focus', text: '' } : { name: msg.widget });
    }
    // Focus sounds: the user's own click on the Focus tile. No model; works while paused, like /focus. There is no tool for it.
    if (msg.type === 'focus_set') {
      if (!this.o.focus) return;
      this.o.focus.set({ ...(msg.sound === undefined ? {} : { sound: msg.sound }), ...(msg.volume === undefined ? {} : { volume: msg.volume }) }, 'click');
      return;
    }
    // The user's own click on a build they started, so it works while paused.
    if (msg.type === 'app_open') return this.o.openBuiltApp?.(msg.actionId);
    // U1: the user's own click on Update; only the newest card that offered one opens the terminal. Works while paused.
    if (msg.type === 'update_start') return this.startUpdate(msg.id);
    // The user's own click on the gear; it runs only the fixed `astra settings`. Works while paused.
    if (msg.type === 'settings_open') return this.openSettings('click');
    // MCP3: the user's own click on Connect; the card names its app, read back from the store. Works while paused.
    if (msg.type === 'app_connect_open') return this.openAppConnect(msg.id);
    // The user's own click on Clear. Works while paused; there is no tool for it.
    if (msg.type === 'chat_clear') return this.clearChat('click');
    // Routines: the user's own clicks. Open names a routine by its slug, checked again; Save checks the card's hash and the file. Work while paused.
    if (msg.type === 'routine_open') return this.o.routineActions?.open(msg.slug);
    if (msg.type === 'routine_change_confirm') return void this.o.routineActions?.confirm(msg.id, msg.hash);
    if (msg.type === 'routine_change_discard') return this.o.routineActions?.discard(msg.id);
    // K4: the user's own click on Save to knowledge base. Works while paused; there is no tool for it.
    if (msg.type === 'knowledge_save') return this.saveToKnowledge(msg.id);
    const cmd = parseCommand(msg.text);
    if (cmd) return this.command(cmd);
    if (this.paused) {
      this.agent.notice('note', 'I am paused. Type /resume to continue.');
      return;
    }
    if (this.running) {
      this.agent.notice('note', 'Still working on the last request. Press Esc to stop it.');
      return;
    }
    this.briefIfDue();
    // Routines: the user's whole message is one of a routine's phrases. Matched by code, never the model.
    const routine = this.o.routines?.match(msg.text);
    if (routine) return this.runRoutine(routine, 'phrase', msg.text);
    const ac = new AbortController();
    this.running = ac;
    this.pushStatus();
    try {
      await this.agent.run(msg.text, ac.signal);
    } finally {
      this.running = null;
      this.pushStatus();
    }
  }

  /**
   * Runs one of the user's routines: its instructions go to the agent as the user's own turn, so
   * every gate applies as if they had typed them. Reached only from the user's phrase or /run
   * (Shell.handle) and the schedule (routines/scheduler.ts); there is no tool for it. A scheduled
   * run is unattended: nothing changes this computer without a click (ToolRegistry.execute).
   */
  async runRoutine(routine: Routine, trigger: 'phrase' | 'run' | 'schedule', typed?: string): Promise<void> {
    if (this.paused) return void this.agent.notice('note', 'I am paused. Type /resume to continue.');
    if (this.running) return void this.agent.notice('note', 'Still working on the last request. Press Esc to stop it.');
    const unattended = trigger === 'schedule';
    const when = routine.schedule ? scheduleText(routine.schedule) : '';
    this.o.audit.append({ kind: 'routine', event: 'run', routine: routine.slug, trigger, chars: routine.body.length });
    if (unattended) {
      this.agent.notice('info', `Your routine “${routine.name}” is running, as scheduled (${when}). Anything it wants to change waits for your click.`);
      this.o.notify?.('Astra', `Your routine “${routine.name}” is running.`);
    }
    const started = trigger === 'schedule' ? `its schedule (${when})` : trigger === 'run' ? 'the user typing /run' : `the user saying “${normalizeSpaces(typed ?? '')}”`;
    const text = `${ROUTINE_TURN_PREFIX}“${routine.name}”, the user's own routine from their routines folder, started by ${started}. Do what it says:\n\n${routine.body}`;
    const ac = new AbortController();
    this.running = ac;
    this.pushStatus();
    try {
      await this.agent.run(text, ac.signal, { shown: unattended ? null : (typed ?? `/run ${routine.name}`), unattended });
    } finally {
      this.running = null;
      this.pushStatus();
    }
  }

  private static readonly ROUTINES_OFF = 'Routines are off. Turn them on with enabled = true under [routines] in your config.';

  /** /routines: a card written by code from the files; names and phrases are the user's own, shown as plain text. */
  private routinesCard(): void {
    const f = this.o.routines;
    if (!f) return void this.agent.notice('info', Shell.ROUTINES_OFF);
    const { routines, problems } = f.load();
    const now = this.clock().getTime();
    const day = new Intl.DateTimeFormat('en-GB', { timeZone: this.o.timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    this.agent.post({
      kind: 'routines',
      id: randomUUID(),
      folder: f.display,
      rows: routines.map((r) => {
        const next = r.schedule ? nextSlot(r.schedule, now, this.o.timeZone) : null;
        return { slug: r.slug, name: r.name, say: r.say, ...(r.schedule ? { schedule: scheduleText(r.schedule) } : {}), ...(next === null ? {} : { next: day.format(next).replace(',', '') }) };
      }),
      problems,
      at: now,
    });
  }

  /** /routines <name>: one routine's file on a card. */
  private routineCard(name: string): void {
    const f = this.o.routines;
    if (!f) return void this.agent.notice('info', Shell.ROUTINES_OFF);
    const r = f.byName(name);
    if (!r) return void this.agent.notice('info', `I have no routine called “${normalizeSpaces(name).slice(0, 60)}”. /routines lists them.`);
    this.agent.post({ kind: 'routine', id: randomUUID(), slug: r.slug, name: r.name, file: `${f.display}/${r.slug}.md`, text: f.read(r.slug) ?? '', at: this.clock().getTime() });
  }

  /**
   * The only code path that writes long-term memory. Reached solely by a Save click on a
   * pending memory card (a UI message); nothing the model or a tool returns can call it.
   */
  private decideMemory(id: string, decision: 'save' | 'skip'): void {
    const memory = this.o.memory;
    const item = this.o.store.getItem(id);
    if (!memory || item?.kind !== 'memory' || item.state !== 'pending') return;
    let text = item.text;
    if (decision === 'save') {
      text =
        item.target === 'profile'
          ? memory.files.addToProfile(item.text)
          : memory.files.addFact(item.text, localDate(this.clock().getTime(), this.o.timeZone), item.source);
      memory.reindex();
    }
    this.o.audit.append({ kind: 'memory', decision, target: item.target, source: item.source, itemId: id });
    const updated = { ...item, text, state: decision === 'save' ? 'saved' : 'skipped' } as const;
    this.o.store.saveItem(updated);
    this.broadcast({ type: 'patch', id, item: updated });
  }

  /**
   * Clicks on a draft card. These are the user's own actions, so they work while paused;
   * the broker checks the card's hash and the draft's state before anything is sent.
   */
  private async draftAction(msg: Extract<ClientMessage, { type: 'draft_send' | 'draft_edit' | 'draft_discard' }>): Promise<void> {
    const broker = this.o.approvals;
    if (!broker) return;
    try {
      if (msg.type === 'draft_send') await broker.approveSend(msg.id, msg.hash);
      else if (msg.type === 'draft_discard') await broker.discard(msg.id);
      else await broker.edit(msg.id, { to: msg.to, subject: msg.subject, body: msg.body, keep: msg.keep });
    } catch (err) {
      this.agent.notice('error', `I couldn't update the draft: ${(err as Error).message}`);
    }
  }

  /**
   * Clicks on a calendar card (C1). The user's own action, so like Send on a draft it works
   * while paused; the broker checks the card's hash and state before anything changes.
   */
  private async calendarAction(msg: Extract<ClientMessage, { type: 'event_confirm' | 'event_discard' }>): Promise<void> {
    const actions = this.o.calendarActions;
    if (!actions) return;
    if (msg.type === 'event_discard') {
      actions.discard(msg.id);
      return;
    }
    await actions.confirm(msg.id, msg.hash);
  }

  /**
   * Clicks on a document change card (D2). The user's own action, so it works while paused;
   * the broker checks the card's hash and state, and that the file is unchanged, first.
   */
  private async docChangeAction(msg: Extract<ClientMessage, { type: 'doc_change_confirm' | 'doc_change_discard' }>): Promise<void> {
    const actions = this.o.docActions;
    if (!actions) return;
    if (msg.type === 'doc_change_discard') {
      actions.discard(msg.id);
      return;
    }
    await actions.confirm(msg.id, msg.hash);
  }

  /** Clicks on a Signal message card (SG1): the user's own action; the broker checks the hash and state. */
  private async signalAction(msg: Extract<ClientMessage, { type: 'signal_send' | 'signal_discard' | 'signal_edit' }>): Promise<void> {
    const actions = this.o.signal?.actions;
    if (!actions) return;
    if (msg.type === 'signal_discard') {
      actions.discard(msg.id);
      return;
    }
    if (msg.type === 'signal_edit') {
      actions.edit(msg.id, msg.text);
      return;
    }
    await actions.send(msg.id, msg.hash);
  }

  /**
   * Mail actions. Delete or Unsubscribe on an inbox row only asks for a card, from code with no
   * model; the card's own click (hash-checked by the broker) moves mail or unsubscribes.
   */
  private async mailAction(msg: Extract<ClientMessage, { type: 'mail_action_propose' | 'mail_action_confirm' | 'mail_action_discard' }>): Promise<void> {
    const actions = this.o.mailActions;
    if (!actions) return;
    if (msg.type === 'mail_action_discard') return void actions.discard(msg.id);
    if (msg.type === 'mail_action_confirm') return void (await actions.confirm(msg.id, msg.hash));
    try {
      if (msg.action === 'trash') {
        const { item } = await actions.proposeTrash([msg.mailId], []);
        if (!item) this.agent.notice('note', 'That email is no longer in your mailbox.');
        return;
      }
      const r = await actions.proposeUnsubscribe(msg.mailId, []);
      if (r.kind === 'missing') this.agent.notice('note', 'That email is no longer in your mailbox.');
      if (r.kind === 'none') this.agent.notice('info', `The email from ${r.from} has no unsubscribe link, so I can't unsubscribe from it. You can move it to Trash instead.`);
    } catch (err) {
      this.agent.notice('warning', `I couldn't check that email: ${(err as Error).message}.`);
    }
  }

  /** Grey out emails moved to Trash in the inbox's notification rows. */
  markTrashed(mailIds: readonly string[]): void {
    const ids = new Set(mailIds);
    for (const item of this.o.store.recentItems(500)) {
      if (item.kind !== 'notification' || !item.mails?.some((m) => ids.has(m.id))) continue;
      const updated: ChatItem = { ...item, mails: item.mails.map((m) => (ids.has(m.id) ? { ...m, ignored: true, trashed: true } : m)) };
      this.o.store.saveItem(updated);
      this.broadcast({ type: 'patch', id: item.id, item: updated });
    }
  }

  /** Clicks on a file change card (F1): the user's own action; the broker checks hash, state and the file. */
  private async fileChangeAction(msg: Extract<ClientMessage, { type: 'file_change_confirm' | 'file_change_discard' }>): Promise<void> {
    const actions = this.o.fileActions;
    if (!actions) return;
    if (msg.type === 'file_change_discard') {
      actions.discard(msg.id);
      return;
    }
    await actions.confirm(msg.id, msg.hash);
  }

  /**
   * Clicks on a system action card. The broker checks the hash and the state, and refuses
   * while paused, before anything changes.
   */
  private async systemAction(msg: Extract<ClientMessage, { type: 'action_confirm' | 'action_cancel' | 'action_stop' }>): Promise<void> {
    const actions = this.o.systemActions;
    if (!actions) return;
    if (msg.type === 'action_cancel') {
      actions.cancel(msg.id);
      return;
    }
    if (msg.type === 'action_stop') {
      actions.stop(msg.id);
      return;
    }
    await actions.confirm(msg.id, msg.hash, msg.choice);
    // Wi-Fi changes show in the status strip straight away rather than at the next refresh.
    await this.refreshSystemStatus();
  }

  private ignoreMail(itemId: string, mailId: string): void {
    const item = this.o.store.getItem(itemId);
    if (item?.kind !== 'notification' || !item.mails?.some((m) => m.id === mailId)) return;
    const updated: ChatItem = { ...item, mails: item.mails.map((m) => (m.id === mailId ? { ...m, ignored: true } : m)) };
    this.o.store.saveItem(updated);
    this.broadcast({ type: 'patch', id: itemId, item: updated });
    this.o.onIgnoreMail?.(mailId);
  }

  private memoryCommand(
    cmd: { name: 'memory' } | { name: 'forget'; text: string } | { name: 'export' } | { name: 'remember'; text: string },
    say: (t: string) => void,
  ): void {
    const memory = this.o.memory;
    if (!memory) return say('Memory is turned off.');
    const f = memory.files;
    if (cmd.name === 'remember') {
      const text = cleanFact(cmd.text);
      if (!text) return say('Tell me what to remember, for example: /remember Sara prefers short emails');
      // Typed by the user, so it is chat-sourced; it still needs the Save click like any other card.
      this.agent.post({ kind: 'memory', id: randomUUID(), text, target: 'facts', source: 'chat', state: 'pending', at: this.clock().getTime() });
      return;
    }
    if (cmd.name === 'forget') {
      if (!cmd.text.trim()) return say('Tell me what to forget, for example: /forget Sara prefers short emails');
      const r = f.forget(cmd.text);
      if (r.removed) {
        memory.reindex();
        this.o.audit.append({ kind: 'memory', decision: 'forget' });
        return this.agent.notice('note', `Forgotten: ${r.removed}`);
      }
      if (r.candidates.length) return say(`Several facts match. Type more of the one you mean:\n${r.candidates.map((c) => `- ${c}`).join('\n')}`);
      return say(`I have no fact matching "${cmd.text.trim()}". Your profile is edited by hand: ${f.profilePath}`);
    }
    const facts = f.facts();
    const dates = f.summaryDates();
    const all = [
      `Profile (${f.profilePath}):`,
      f.profile().trim(),
      '',
      `Facts (${f.factsPath}):`,
      facts.length ? facts.map((x) => `- ${x.text}${x.source === 'email' ? ' (suggested while reading an email)' : ''}`).join('\n') : 'None yet.',
      '',
      `Daily summaries (${f.summariesDir}): ${dates.length ? `${dates.length}, latest ${dates.at(-1)}` : 'none yet'}`,
    ].join('\n');
    if (cmd.name === 'memory') return say(all);
    const dir = this.o.exportDir ?? f.dir;
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `memory-export-${localDate(this.clock().getTime(), this.o.timeZone)}.md`);
    const summaries = dates.map((d) => f.summary(d) ?? '').join('\n');
    writeFileSync(path, `# Astra memory export\n\n${all}\n\n${summaries}`, { mode: 0o600 });
    this.o.audit.append({ kind: 'memory', decision: 'export' });
    return say(`Exported to ${path}`);
  }

  /**
   * K4: Save to knowledge base on a reply. The click names the reply; its text is read from the
   * store, so nothing else can be saved this way, and each reply is saved once.
   */
  private saveToKnowledge(id: string): void {
    const save = this.o.knowledge?.save;
    const item = this.o.store.getItem(id);
    if (!save || item?.kind !== 'assistant' || item.streaming || item.savedToKnowledge || !item.text.trim()) return;
    const page = save(item.text);
    this.o.audit.append({ kind: 'knowledge', event: 'save', saved: !!page, chars: item.text.length });
    if (!page) return void this.agent.notice('warning', 'There was nothing in that reply to save.');
    this.patchItem({ ...item, savedToKnowledge: true });
  }

  /** U1: the newest /update card that offered Update, so an old card's button can't start one. */
  private updateCard: Extract<ChatItem, { kind: 'update' }> | null = null;

  private async offerUpdate(): Promise<void> {
    const up = this.o.updates;
    if (!up) return void this.agent.notice('info', 'Run `astra update` in a terminal to update Astra.');
    const r = await up.check();
    this.o.audit.append({ kind: 'update', event: 'check', state: r.state });
    // Nothing to do: one quiet line rather than a card.
    if (r.state === 'current') {
      this.updateCard = null;
      return this.agent.notice('info', `Astra is up to date (${r.commit.slice(0, 7)} on ${r.branch}).`);
    }
    const base = { kind: 'update' as const, id: `update-${randomUUID()}`, changes: [] as string[], more: 0, at: this.clock().getTime() };
    const card: Extract<ChatItem, { kind: 'update' }> =
      r.state === 'available'
        ? { ...base, state: 'available', headline: `A new version of Astra is ready: ${r.behind === 1 ? '1 change' : `${r.behind || 'new'} changes`} on ${r.branch}.`, changes: r.changes, more: Math.max(0, r.behind - r.changes.length), detail: 'Update opens a terminal that downloads, builds and installs it. It asks for your password to install, then restarts Astra. Your settings stay.' }
        : { ...base, state: 'unavailable', headline: 'Astra can’t update itself from here.', detail: r.reason };
    this.updateCard = card.state === 'available' ? card : null;
    this.agent.post(card);
  }

  private async openSettings(via: 'click' | 'command'): Promise<void> {
    const say = (level: 'note' | 'info' | 'warning', text: string) => this.agent.notice(level, text);
    if (!this.o.settings) return say('info', 'Run `astra settings` in a terminal to change your settings.');
    try {
      await this.o.settings.open();
      this.o.audit.append({ kind: 'settings', event: 'open', via });
      say('note', 'Settings opened in their own window. Press Finish there and this chat reconnects by itself.');
    } catch (err) {
      this.o.audit.append({ kind: 'settings', event: 'failed', via });
      say('warning', `Couldn’t open settings: ${(err as Error).message}`);
    }
  }

  /**
   * MCP3: a card offering to connect an app, for /apps connect and the apps_connect tool. Written
   * by code: the app is matched to the catalog by name, so nothing the model or an email says
   * picks an address. The card's only button opens Settings on Connections.
   */
  offerAppConnect(text: string, untrustedInView: boolean): { name: string; known: boolean } {
    const app = text.trim() ? namedApp(text) : undefined;
    const connected = !!app && this.o.mcpApps?.connected?.(app.id);
    const card: Extract<ChatItem, { kind: 'app_connect' }> = {
      kind: 'app_connect',
      id: `app-connect-${randomUUID()}`,
      app: app?.id ?? null,
      name: app?.name ?? 'an online app',
      blurb: app
        ? `${connected ? `${app.name} is already connected. Settings shows what Astra may read there.` : app.blurb} You sign in on ${app.name}’s own page; Astra only reads, and never sees your password.`
        : text.trim()
          ? 'Astra doesn’t know that app by name. Settings lists the apps it can connect to, and takes any app by its web address.'
          : 'Settings lists the apps Astra can connect to, and takes any app by its web address.',
      state: 'offer',
      ...(untrustedInView ? { warning: 'This was suggested while an email or other outside text was in view. Connect only an app you use.' } : {}),
      at: this.clock().getTime(),
    };
    this.o.audit.append({ kind: 'mcp', event: 'connect_offer', app: card.app, untrustedInView });
    this.agent.post(card);
    return { name: app?.name ?? 'an app', known: !!app };
  }

  private async openAppConnect(id: string): Promise<void> {
    const item = this.o.store.getItem(id);
    if (item?.kind !== 'app_connect' || item.state === 'opened') return;
    let next: Extract<ChatItem, { kind: 'app_connect' }>;
    if (!this.o.settings) next = { ...item, state: 'failed', detail: 'Run `astra settings --connections` in a terminal to connect apps.' };
    else {
      try {
        await this.o.settings.open({ connect: item.app });
        this.o.audit.append({ kind: 'settings', event: 'open', via: 'click', connect: item.app });
        next = { ...item, state: 'opened', detail: 'Settings opened on Connections. Press Connect there and sign in; when you save, Astra restarts and the app is ready.' };
      } catch (err) {
        this.o.audit.append({ kind: 'settings', event: 'failed', via: 'click' });
        next = { ...item, state: 'failed', detail: `Couldn’t open settings: ${(err as Error).message}` };
      }
    }
    this.o.store.saveItem(next);
    this.broadcast({ type: 'patch', id: next.id, item: next });
  }

  /**
   * U1: called once at start. When the installed commit differs from the one the last start saw,
   * an update has just finished: the earlier Update cards are closed (their buttons can't work
   * after a restart anyway) and one line written by code says which version is running now.
   */
  async noteInstalledVersion(): Promise<void> {
    const up = this.o.updates;
    const commit = up?.installed?.() ?? null;
    if (!up || !commit || !/^[0-9a-f]{40}$/.test(commit)) return;
    const before = this.o.store.getSetting('installed_commit');
    if (before === commit) return;
    this.o.store.setSetting('installed_commit', commit);
    // The first start with this record (a new install, or the update that added it) has nothing to compare.
    if (!before) return;
    const short = commit.slice(0, 7);
    const r = await up.check().catch((): UpdateCheck => ({ state: 'unavailable', reason: '' }));
    this.o.audit.append({ kind: 'update', event: 'installed', state: r.state });
    const newer = r.state === 'available' ? ` ${r.behind === 1 ? 'One newer change has' : `${r.behind || 'Newer'} changes have`} landed since; /update shows ${r.behind === 1 ? 'it' : 'them'}.` : '';
    // The Update card that started it becomes the one line that says so; no second message.
    let closed = 0;
    for (const item of this.o.store.recentItems()) {
      if (item.kind !== 'update' || (item.state !== 'available' && item.state !== 'started')) continue;
      const done: Extract<ChatItem, { kind: 'update' }> = {
        ...item,
        state: 'current',
        headline: r.state === 'current' ? `Updated: Astra is now running ${short}, the latest version.` : `Updated: Astra is now running ${short}.${newer}`,
        detail: undefined,
      };
      this.o.store.saveItem(done);
      this.broadcast({ type: 'patch', id: done.id, item: done });
      closed++;
    }
    if (closed) return;
    // Updated from a terminal, with no card: one quiet line.
    this.agent.notice(
      'info',
      r.state === 'current'
        ? `Astra is updated and running the latest version (${short} on ${r.branch}). Your settings, keys and data are unchanged.`
        : r.state === 'available'
          ? `Astra is updated and running ${short}.${newer}`
          : `Astra is updated and running ${short}. Your settings, keys and data are unchanged.`,
    );
  }

  private async startUpdate(id: string): Promise<void> {
    const card = this.updateCard;
    if (!card || card.id !== id || !this.o.updates) return;
    this.updateCard = null;
    let next: Extract<ChatItem, { kind: 'update' }>;
    try {
      const term = await this.o.updates.open();
      this.o.audit.append({ kind: 'update', event: 'start', terminal: term });
      next = { ...card, state: 'started', detail: 'A terminal opened. Type your password there when it asks. Astra restarts when the update is done, and this window reconnects by itself.' };
    } catch (err) {
      this.o.audit.append({ kind: 'update', event: 'failed' });
      next = { ...card, state: 'failed', detail: `Couldn’t open a terminal: ${(err as Error).message}` };
    }
    this.o.store.saveItem(next);
    this.broadcast({ type: 'patch', id: next.id, item: next });
  }

  /**
   * /wallpaper: the user's own typing, the only way the chat changes the wallpaper (Settings is
   * the other). There is no tool for it. The audit log keeps what changed, never the path.
   */
  private wallpaperCommand(text: string, say: (t: string) => void, pass: (t: string) => void): void {
    const w = this.o.wallpaper;
    if (!w) return say('The wallpaper is off here.');
    const word = text.toLowerCase();
    const names = w.samples().map((x) => x.id);
    const usage = `${names.length ? `Pick a sample (${names.join(', ')}), for example /wallpaper ${names[0]}, or your own picture: /wallpaper ~/Pictures/beach.jpg.` : 'For example /wallpaper ~/Pictures/beach.jpg.'} /wallpaper light, medium or strong changes how much it is dimmed, and /wallpaper off takes it away. Settings has it too.`;
    if (!word) {
      const now = w.current();
      return say(now ? `The chat has a wallpaper, dimmed ${now.dim === 'light' ? 'lightly' : now.dim === 'strong' ? 'strongly' : 'a medium amount'}. ${usage}` : `The chat has no wallpaper. ${usage}`);
    }
    const changed = (event: string, line: string, next = w.current()) => {
      this.o.audit.append({ kind: 'wallpaper', event, via: 'command' });
      this.broadcast({ type: 'wallpaper', wallpaper: next });
      pass(line);
    };
    if (/^(off|none|remove|clear|reset)$/.test(word)) {
      if (!w.remove()) return say('There is no wallpaper to take away.');
      return changed('remove', 'Wallpaper removed.', null);
    }
    const dim = WallpaperDim.safeParse(word.replace(/^dim\s+/, ''));
    if (dim.success) {
      const r = w.setDim(dim.data);
      if (!r.ok) return say(r.error);
      return changed('dim', `Wallpaper dimmed ${dim.data === 'light' ? 'lightly' : dim.data === 'strong' ? 'strongly' : 'a medium amount'}.`, r.state);
    }
    if (/^(samples|list)$/.test(word)) {
      const all = w.samples();
      if (!all.length) return say(`There are no sample wallpapers here. ${usage}`);
      return say(`Sample wallpapers:\n${all.map((x) => `- ${x.id}: ${x.label}`).join('\n')}\nFor example /wallpaper ${all[0]!.id}.`);
    }
    // A sample's name, unless it reads as a path.
    const sample = /^[~/.]|\//.test(text) ? null : w.sampleByName(text);
    const r = sample ? w.useSample(sample.id) : w.setFromPath(text, this.o.home);
    if (!r.ok) return say(r.error);
    return changed('set', this.warm('Done! Your wallpaper is behind the chat now. /wallpaper strong dims it more if the text is hard to read.', 'Wallpaper set. /wallpaper strong dims it more if the text is hard to read.'), r.state);
  }

  /** P1: the warmer wording for code-written lines under the friendly and playful tones. */
  private warm(friendly: string, plain: string): string {
    return isWarm(this.o.personality?.tone() ?? 'friendly') ? friendly : plain;
  }

  private async command(cmd: NonNullable<ReturnType<typeof parseCommand>>): Promise<void> {
    this.o.audit.append({ kind: 'command', command: cmd.name });
    // `say` answers what the user asked to read and stays in the chat; `pass` only confirms that
    // something happened and shows for a few seconds above the message box (Agent.notice 'note').
    const say = (text: string) => this.agent.notice('info', text);
    const pass = (text: string) => this.agent.notice('note', text);
    switch (cmd.name) {
      case 'help':
        return say(HELP_TEXT);
      case 'pause':
        this.o.store.setSetting('paused', '1');
        this.running?.abort();
        pass(this.warm("Taking a breather. I won't call the model or any tools until you type /resume.", 'Paused. I will not call the model or any tools until you type /resume.'));
        return this.pushStatus();
      case 'resume':
        this.o.store.setSetting('paused', '0');
        pass(this.warm("I'm back.", 'Resumed.'));
        this.o.onResume?.();
        return this.pushStatus();
      case 'cost': {
        const u = this.o.store.usageSince(startOfDay(this.clock().getTime(), this.o.timeZone));
        const capped = u.costUsd >= this.o.costCapUsd ? " The cap is reached, so I won't call the model again until tomorrow. Raise cost.dailyCapUsd in your config to change it." : '';
        return say(`Today: $${u.costUsd.toFixed(4)} across ${u.calls} model calls (${u.tokens} tokens). Daily cap: $${this.o.costCapUsd.toFixed(2)}.${capped}`);
      }
      case 'memory':
      case 'forget':
      case 'export':
      case 'remember':
        return this.memoryCommand(cmd, say);
      case 'reindex': {
        const idx = this.o.fileIndex;
        if (!idx) return say('File search is off. Turn it on with index = true under [files] in your config.');
        void idx.reindex();
        return pass(`Reading your files again in the background. ${indexStatusText(idx.status())}`);
      }
      case 'checkup': {
        if (!this.o.resources && !this.o.cleanup) return say('The system assistant is off. Turn it on with enabled = true under [assistant] in your config.');
        const lines = (await this.o.resources?.()) ?? [];
        if (lines.length) say(lines.join('\n'));
        if (!this.o.cleanup) return;
        if (this.paused) return say('I am paused, so the tidy-up suggestions wait. Type /resume to continue.');
        const r = await this.o.cleanup.run();
        if (r === 'nothing') say(this.warm('All tidy! No big unused files in your folders and no idle windows right now.', 'Nothing to tidy up right now: no big unused files in your folders and no idle windows.'));
        return;
      }
      case 'doctor': {
        // Code checks only: no model call, so it works while paused too.
        if (!this.o.doctor) return say('Run `astra doctor` in a terminal to check the install.');
        return say((await this.o.doctor()).join('\n'));
      }
      case 'update':
        // Code only, like /doctor: no model call, so it works while paused too.
        return this.offerUpdate();
      case 'brief': {
        if (!this.o.brief) return say('The morning brief is off. Turn it on with enabled = true under [brief] in your config.');
        if (this.paused) return say('I am paused, so the brief waits. Type /resume to continue.');
        await this.o.brief.run();
        return;
      }
      case 'play': {
        if (!this.o.video || !this.o.tools.has('video_play')) return say('Videos are off. Turn them on with enabled = true under [video] in your config.');
        const picked = await this.o.video.pick(cmd.text);
        if ('error' in picked) return say(picked.error);
        // The user's own typed command, so nothing untrusted is in view: audited and rate limited like any device change.
        const r = await this.o.tools.execute(
          { id: `play-${Date.now()}`, name: 'video_play', arguments: JSON.stringify(picked.args) },
          { signal: AbortSignal.timeout(30_000), untrustedInContext: false, userText: `/play ${cmd.text}` },
        );
        // Refusals (not a video, a bad link) come back as text starting with "Error:".
        if (!r.ok || r.content.startsWith('Error:')) return say(r.content.replace(/^Error: /, ''));
        return pass('path' in picked.args ? `Playing ${picked.args.path.split('/').pop()} in mpv.` : 'Playing the link in mpv. It can take a few seconds to load.');
      }
      case 'music': {
        if (!this.o.music || !this.o.tools.has('music_control')) return say('Music is off. Turn it on with enabled = true under [music] in your config.');
        const word = cmd.text.trim().toLowerCase();
        // Shown to the user as a notice only; song names never reach the model this way.
        if (!word) return say(await this.o.music.now());
        const action = Object.hasOwn(MUSIC_WORDS, word) ? MUSIC_WORDS[word] : undefined;
        if (!action) return say('Try /music, /music pause, /music play, /music next or /music previous.');
        // The user's own typed command: audited and rate limited like any device change.
        const r = await this.o.tools.execute(
          { id: `music-${Date.now()}`, name: 'music_control', arguments: JSON.stringify({ action }) },
          { signal: AbortSignal.timeout(10_000), untrustedInContext: false, userText: `/music ${cmd.text}` },
        );
        if (!r.ok || r.content.startsWith('Error:')) return say(r.content.replace(/^Error: /, ''));
        return pass(r.content.replace(/ Say it in one short line\.$/, ''));
      }
      case 'apps': {
        // MCP3: /apps connect <name> offers a card that opens Settings; the name is matched to the catalog by code.
        const connect = /^connect\b\s*(.*)$/i.exec(cmd.text.trim());
        if (connect) return void this.offerAppConnect(connect[1] ?? '', false);
        // Written by code from config and connection state; no app text.
        return say(this.o.mcpApps?.text() ?? 'No online apps are connected. Connect one in Settings (the gear, then Connections), or type /apps connect notion.');
      }
      case 'signal': {
        if (!this.o.signal) return say('Signal is off. Link your phone in the Signal step of astra settings.');
        // Written by code; no message text or names.
        return say(this.o.signal.status());
      }
      case 'web': {
        if (!this.o.tools.has('web_open')) return say('Opening links is off. Turn it on with enabled = true under [web] in your config.');
        const picked = pickWeb(cmd.text);
        if ('error' in picked) return say(picked.error);
        // The user's own typed command, so nothing untrusted is in view: audited and rate limited like any device change.
        const r = await this.o.tools.execute(
          { id: `web-${Date.now()}`, name: 'web_open', arguments: JSON.stringify(picked.args) },
          { signal: AbortSignal.timeout(30_000), untrustedInContext: false, userText: `/web ${cmd.text}` },
        );
        if (!r.ok || r.content.startsWith('Error:')) return say(r.content.replace(/^Error: /, ''));
        return pass(r.content.replace(/ You can't see the page\. Say it in one short line\.$/, '.').replace(/\.\.$/, '.'));
      }
      case 'todos': {
        if (!this.o.todos?.listCard) return say('To-dos are off. Turn them on with enabled = true under [todos] in your config.');
        this.o.todos.listCard();
        return;
      }
      case 'routines':
        return cmd.text ? this.routineCard(cmd.text) : this.routinesCard();
      case 'run': {
        const f = this.o.routines;
        if (!f) return say(Shell.ROUTINES_OFF);
        if (!cmd.text.trim()) {
          say('Type /run and a routine’s name, for example /run weekly review.');
          return this.routinesCard();
        }
        const r = f.byName(cmd.text);
        if (!r) return say(`I have no routine called “${normalizeSpaces(cmd.text).slice(0, 60)}”. /routines lists them.`);
        return this.runRoutine(r, 'run', `/run ${normalizeSpaces(cmd.text)}`);
      }
      case 'pin':
      case 'unpin': {
        const w = this.o.widgets;
        if (!w) return say('Widgets are off. Turn them on with enabled = true under [widgets] in your config.');
        const pinned = w.pinned();
        const all = Object.keys(WIDGET_TITLES) as (keyof typeof WIDGET_TITLES)[];
        if (!cmd.text.trim()) {
          const free = all.filter((k) => !pinned.includes(k));
          const now = pinned.length ? `Pinned now: ${pinned.join(', ')}.` : 'Nothing is pinned.';
          return say(cmd.name === 'pin' ? `${now} ${free.length ? `You can pin: ${free.join(', ')}. For example /pin ${free[0]}.` : 'Everything is pinned.'}` : `${now} For example /unpin ${pinned[0] ?? 'todos'}.`);
        }
        const widget = widgetByName(cmd.text);
        if (!widget) return say(`I can pin ${all.join(', ')}. For example /${cmd.name} todos.`);
        return pass(w.setPinned(widget, cmd.name === 'pin', 'command'));
      }
      case 'knowledge': {
        const k = this.o.knowledge;
        if (!k) return say('The knowledge base is off. Turn it on with enabled = true under [knowledge] in your config.');
        if (cmd.check) return say(k.check ? k.check() : 'The knowledge wiki is off (wiki = false under [knowledge]).');
        if (cmd.why !== undefined) return say(k.why ? k.why(cmd.why) : 'Sources are not kept here.');
        if (cmd.wrong !== undefined) {
          if (!k.wrong) return say('Lines can only be taken out by editing the file here.');
          if (cmd.wrong === null) return say('Type /knowledge wrong and the line\'s number. /knowledge why and a few of its words shows the numbers.');
          return say(k.wrong(cmd.wrong));
        }
        if (!cmd.update) return say(k.view());
        if (this.paused) return say('I am paused, so the knowledge base waits. Type /resume to continue.');
        pass('Updating your knowledge base. This can take a few minutes.');
        const r = await k.run();
        if (!r) return say('An update is already running; type /knowledge in a minute to see it.');
        if (r.error) say(`I couldn't reach the model this time (${r.error}), so I'll carry on at the next update. What was read so far is in the file.`);
        return say(k.view());
      }
      case 'tone': {
        const p = this.o.personality;
        const list = TONE_NAMES.map((t) => `- ${t}: ${TONE_LINES[t]}`).join('\n');
        if (!p) return say(`I'm friendly, and the tone can't be changed here.`);
        if (!cmd.text.trim()) return say(`My tone is ${p.tone()}. You can pick:\n${list}\nFor example /tone playful.`);
        const tone = toneByName(cmd.text);
        if (!tone) return say(`I know these tones:\n${list}\nFor example /tone playful.`);
        return pass(p.setTone(tone));
      }
      case 'wallpaper':
        return this.wallpaperCommand(cmd.text, say, pass);
      case 'focus':
        return say(this.o.focus ? this.o.focus.command(cmd.text) : 'Focus sounds are off here.');
      case 'settings':
        return this.openSettings('command');
      case 'clear':
        return this.clearChat('command');
      case 'feedback': {
        const f = this.o.feedback;
        if (!f) return say('Feedback is off here.');
        if (cmd.list) return say(feedbackListText(f.list(), f.path));
        if (!cmd.text) {
          const n = f.list().length;
          return say(`Type /feedback followed by your idea, for example /feedback show the weather on the brief. ${n ? `${n} saved so far; /feedback list shows them.` : 'Nothing saved yet.'}`);
        }
        const r = f.add(cmd.text, this.clock());
        if ('error' in r) return say(r.error);
        const pics = r.images?.length ?? 0;
        this.o.audit.append({ kind: 'feedback', event: 'add', chars: r.text.length, ...(pics ? { pictures: pics } : {}) });
        const withPics = pics ? ` with ${pics === 1 ? 'its picture' : `its ${pics} pictures`}` : '';
        return pass(this.warm(`Thanks, saved idea #${f.list().length}${withPics}. /feedback list shows them all.`, `Saved as idea #${f.list().length}${withPics}. /feedback list shows them all.`));
      }
      case 'feedback_remove': {
        const f = this.o.feedback;
        if (!f) return say('Feedback is off here.');
        const r = f.remove(cmd.n);
        if ('error' in r) return say(r.error);
        this.o.audit.append({ kind: 'feedback', event: 'remove', chars: r.text.length });
        // The idea is the user's own words, shown back as plain text.
        const short = r.text.length > 80 ? `${r.text.slice(0, 80)}…` : r.text;
        return pass(`Removed idea #${cmd.n}: ${short.replace(/\s+/g, ' ')}. The ones after it moved up by one.`);
      }
      case 'unknown':
        return say(`I don't know ${cmd.raw.split(/\s/)[0]}. Type /help for the list.`);
    }
  }
}
