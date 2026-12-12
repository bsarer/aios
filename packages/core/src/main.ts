/**
 * aios-core daemon. `pnpm start` (systemd --user in A6).
 *   AIOS_UI_DEV_ORIGIN=http://localhost:5173  also accept the Vite dev server
 */
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appIds, configDir, parseConfig } from '@aios/shared';
import { hyprlandIpc } from './apps/hyprland.js';
import { createLauncher } from './apps/launcher.js';
import { scanApps } from './apps/desktop.js';
import { AppBuilder } from './apps/builder.js';
import { BuildLog } from './apps/history.js';
import { AppLink, linkKey, linkToken } from './apps/link.js';
import { appTools, buildAppTool, buildStatusTool, builtAppOpener, offerBuild } from './apps/tools.js';
import { UnseenFlag, unseenPath } from './apps/bar.js';
import { formatChecks, realDoctorProbes, runDoctor } from './doctor.js';
import { openSettingsWindow, settingsArgs } from './settings.js';
import { checkForUpdate, openUpdateTerminal, readBuildInfo, realGit } from './update.js';
import { kioskPaths } from './kiosk-paths.js';
import { ChatWindow } from './apps/window.js';
import { desktopNotify } from './notify.js';
import { ResourceMonitor } from './assistant/monitor.js';
import { procReader } from './assistant/resources.js';
import { MorningReview } from './assistant/review.js';
import { roleFor } from './assistant/tasks.js';
import { trashDir } from './assistant/trash.js';
import { WindowTracker } from './assistant/windows.js';
import { CalendarActions } from './calendar/actions.js';
import { GoogleAuth, GoogleCalendar } from './calendar/google.js';
import { calendarTools } from './calendar/tools.js';
import { GoogleContacts } from './contacts/google.js';
import { contactsTools } from './contacts/tools.js';
import { AuditLog } from './audit.js';
import { DocActions } from './docs/actions.js';
import { editTools } from './docs/edit.js';
import { DocEngine } from './docs/engine.js';
import { FileActions } from './files/actions.js';
import { FileRoots } from './files/roots.js';
import { FileCatalog } from './files/catalog.js';
import { FactReader } from './files/facts.js';
import { FileIndexer } from './files/indexer.js';
import { fileSearchTools } from './files/search-tools.js';
import { RecentFileResults } from './files/recent.js';
import type { Embedder } from './files/meaning.js';
import { resultRowItem } from './files/results.js';
import { fileTools } from './files/tools.js';
import { DocFiles } from './docs/files.js';
import { createDocumentOpener } from './docs/open.js';
import { docTools } from './docs/tools.js';
import { createVideoPlayer } from './video/play.js';
import { pickVideo, videoTools } from './video/tools.js';
import { BROWSER_NAME, createBrowserOpener } from './web/open.js';
import { createPageFetcher } from './web/read.js';
import { webTools } from './web/tools.js';
import { appLoginRef, readLogin, storedLoginProvider, type AppLogin } from './mcp/auth.js';
import { astraVersion, sdkConnector } from './mcp/client.js';
import { appConnectTool } from './mcp/connect-tool.js';
import { createAppFetch } from './mcp/fetch.js';
import { McpApps } from './mcp/service.js';
import { createMusicPlayer, describeNowPlaying } from './music/player.js';
import { musicTools } from './music/tools.js';
import { NowPlayingWatch } from './music/now-playing.js';
import { SignalActions } from './signal/actions.js';
import { SignalInbox } from './signal/inbox.js';
import { SignalService } from './signal/service.js';
import { signalTools } from './signal/tools.js';
import { runCommand } from './system/run.js';
import { DocumentFiles } from './docs/viewer.js';
import { modelGate } from './gate.js';
import { ApprovalBroker } from './mail/approvals.js';
import { AttachmentFiles } from './mail/attachments.js';
import { draftTools } from './mail/draft-tools.js';
import { MailActions } from './mail/actions.js';
import { mailActionTools } from './mail/action-tools.js';
import { createOneClickPoster } from './mail/unsubscribe.js';
import { OutgoingFiles } from './mail/outgoing-files.js';
import { MailClient, type MailConnection } from './mail/imap.js';
import { ImapSmtpOutbox } from './mail/outbox.js';
import { MailPipeline } from './mail/pipeline.js';
import { MailState } from './mail/state.js';
import { attachmentTools, mailTools, recentMailTool } from './mail/tools.js';
import { ImapMailSource, MailWatcher } from './mail/watcher.js';
import { MemoryFiles } from './memory/files.js';
import { Memory } from './memory/memory.js';
import { Nightly, localDate } from './memory/nightly.js';
import { ModelClient, type ModelClientOptions, ModelError } from './model.js';
import { dataDir } from './paths.js';
import { Keyring } from './secrets/keyring.js';
import { createServer } from './server.js';
import { Dictation } from './speech/dictation.js';
import { Personality } from './personality.js';
import { FramePickFile, PhotoFrames } from './frames.js';
import { Wallpaper, wallpaperSamples } from './wallpaper.js';
import { FeedbackLog } from './feedback.js';
import { Shell } from './shell.js';
import { readBattery, readWifi } from './status/system.js';
import { SystemActions } from './system/actions.js';
import { SystemControls } from './system/controls.js';
import { systemTools } from './system/tools.js';
import { omarchyThemePath, readTheme, watchTheme } from './status/theme.js';
import { Store } from './store.js';
import { nowTool } from './tools/now.js';
import { ToolRegistry } from './tools/registry.js';
import { MorningBrief } from './brief/brief.js';
import { TodoList } from './todos/list.js';
import { Todos } from './todos/reminders.js';
import { RoutineFolder, rootsReaching } from './routines/routines.js';
import { RoutineScheduler } from './routines/scheduler.js';
import { RoutineActions } from './routines/actions.js';
import { createRoutineEditor } from './routines/editor.js';
import { routineTools } from './routines/tools.js';
import { playChime } from './todos/chime.js';
import { todoTools } from './todos/tools.js';
import { WidgetBoard } from './widgets/widgets.js';
import { FocusSounds } from './focus.js';
import { KnowledgeCrawler, knowledgeView, progressText } from './knowledge/crawler.js';
import { KnowledgeFile } from './knowledge/file.js';
import { KnowledgePeople } from './knowledge/people.js';
import { KnowledgeProfiles, type ProfileFact } from './knowledge/profile.js';
import { knowledgeReadTool, knowledgeSearchTool } from './knowledge/tool.js';
import { KnowledgeWiki, type WikiPage, wikiLine } from './knowledge/wiki.js';
import { utcToLocal } from './calendar/time.js';

const here = dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
  const config = parseConfig(await readFile(join(configDir(), 'config.toml'), 'utf8'));
  const keyring = new Keyring();

  const store = new Store(join(dataDir(), 'aios.db'));
  const audit = new AuditLog(join(dataDir(), 'audit.jsonl'));
  // A tool step or reply cut off by the last stop would otherwise show as running forever.
  const unfinished = store.recoverItems();
  if (unfinished) audit.append({ kind: 'system', event: 'chat_recovered', items: unfinished });
  // P1: the assistant's name and tone; /tone changes the tone from the chat.
  const personality = new Personality({ defaults: config.personality, store, audit });
  const tone = () => personality.tone();
  let shell: Shell | undefined;
  const modelOptions: ModelClientOptions = {
    models: config.models,
    // Resolved per call, so a keyring that unlocks after login starts working without a restart.
    resolveKey: (ref) => keyring.require(ref),
    // Enforced here, for chat, triage and nightly alike, not left to each caller.
    gate: modelGate({ store, timeZone: config.user.timezone, dailyCapUsd: config.cost.dailyCapUsd }),
    onCall: (r) => {
      store.recordUsage({
        at: Date.now(),
        role: r.role,
        model: r.result?.model ?? r.model,
        ok: r.ok,
        errorKind: r.errorKind,
        promptTokens: r.result?.usage?.promptTokens,
        completionTokens: r.result?.usage?.completionTokens,
        costUsd: r.result?.usage?.costUsd,
        latencyMs: r.result?.latencyMs,
      });
      // Content never goes in the audit log, only who handled the call and what it cost.
      audit.append({ kind: 'model', role: r.role, baseUrl: r.baseUrl, model: r.model, ok: r.ok, errorKind: r.errorKind, errorStatus: r.errorStatus, errorDetail: r.errorDetail, provider: r.result?.provider, usage: r.result?.usage });
      shell?.pushStatus();
    },
  };
  const model = new ModelClient(modelOptions);

  const isPaused = () => store.getSetting('paused') === '1';
  const tools = new ToolRegistry(audit, { isPaused }).register(nowTool(config.user.timezone));
  const mailConnection: MailConnection = {
    host: config.mail.imap.host,
    port: config.mail.imap.port,
    tls: config.mail.imap.tls,
    user: config.mail.username,
    password: async () => (await keyring.require(config.mail.passwordRef)).reveal(),
  };
  const mailClient = new MailClient(mailConnection);
  for (const t of mailTools(mailClient)) tools.register(t);
  const mailState = new MailState(store);
  tools.register(recentMailTool(mailState));
  // The shell is created below; cards only appear once it exists.
  // F1: the folders files may be managed in. Word and Excel tools see them too.
  const fileRoots = config.files.enabled ? new FileRoots({ roots: config.files.roots }) : undefined;
  let fileIndexer: FileIndexer | undefined;
  const attachmentFiles = new AttachmentFiles({
    store,
    mail: mailClient,
    audit,
    post: (item) => shell?.agent.post(item),
    patch: (item) => shell?.patchItem(item),
    ...(fileRoots ? { roots: fileRoots, saveTo: config.files.saveTo } : {}),
    onSaved: () => fileIndexer?.soon(),
    innerItem: (id) => resultRowItem(store, id),
  });
  for (const t of attachmentTools({ mail: mailClient, files: attachmentFiles })) tools.register(t);
  const outbox = new ImapSmtpOutbox(mailClient, {
    host: config.mail.smtp.host,
    port: config.mail.smtp.port,
    tls: config.mail.smtp.tls,
    user: config.mail.username,
    password: mailConnection.password,
  });
  // M1: files from the allowed folders can go out on a draft, read again on the Send click.
  const outgoingFiles = fileRoots ? new OutgoingFiles({ roots: fileRoots }) : undefined;
  const approvals = new ApprovalBroker({
    store,
    ...(outgoingFiles ? { files: outgoingFiles } : {}),
    outbox,
    audit,
    from: { name: config.user.name, address: config.mail.address },
    saveSentCopy: config.mail.saveSentCopy,
    // The shell is created next; drafts only appear once it exists.
    show: (item, isNew) => (isNew ? shell?.agent.post(item) : shell?.patchItem(item)),
    notice: (level, text) => shell?.agent.notice(level, text),
  });
  for (const t of draftTools({ broker: approvals, mail: mailClient, userName: config.user.name, selfAddress: config.mail.address, ...(outgoingFiles ? { files: outgoingFiles } : {}) })) tools.register(t);
  // C1: the calendar, when configured. Sign-in comes from `pnpm calendar:login`; until then
  // the tools answer that it isn't signed in.
  let calendarActions: CalendarActions | undefined;
  let calendarApi: GoogleCalendar | undefined;
  let contactsApi: GoogleContacts | undefined;
  const cal = config.calendar;
  if (cal) {
    const clientSecretRef = cal.clientSecretRef;
    const auth = new GoogleAuth({
      tokenUrl: cal.tokenUrl,
      clientId: cal.clientId,
      clientSecret: async () => (clientSecretRef ? ((await keyring.get(clientSecretRef))?.reveal() ?? null) : null),
      refreshToken: async () => (await keyring.get(cal.tokenRef))?.reveal() ?? null,
    });
    const api = new GoogleCalendar({ apiBaseUrl: cal.apiBaseUrl, calendarId: cal.calendarId, auth });
    calendarApi = api;
    calendarActions = new CalendarActions({
      store,
      api,
      audit,
      timeZone: config.user.timezone,
      show: (item, isNew) => (isNew ? shell?.agent.post(item) : shell?.patchItem(item)),
    });
    const calendar = calendarTools({ api, actions: calendarActions, timeZone: config.user.timezone, defaultMinutes: cal.defaultMinutes, workday: cal.workday, selfAddresses: [config.mail.address] });
    for (const t of calendar) tools.register(t);
    // C3: Google Contacts, read only, on the same sign-in.
    if (cal.contacts) {
      contactsApi = new GoogleContacts({ apiBaseUrl: cal.peopleApiBaseUrl, auth });
      for (const t of contactsTools({ api: contactsApi })) tools.register(t);
    }
  }
  const controls = new SystemControls();
  const systemActions = new SystemActions({
    store,
    controls,
    audit,
    show: (item, isNew) => (isNew ? shell?.agent.post(item) : shell?.patchItem(item)),
    notice: (level, text) => shell?.agent.notice(level, text),
    isPaused,
  });
  const hypr = hyprlandIpc();
  // S7: the chat keeps its own full screen; apps open elsewhere. The top bar's AI button shows a dot
  // while something new is waiting and the chat doesn't have focus.
  const unseen = new UnseenFlag(unseenPath());
  unseen.set(false);
  const chatWindow = new ChatWindow({
    hypr,
    home: config.screen.monitor,
    audit,
    notice: (level, text) => shell?.agent.notice(level, text),
    onFocus: (focused) => {
      if (!focused) return;
      unseen.set(false);
      // T2: coming back to the chat counts as AI OS being in use.
      shell?.briefIfDue();
    },
    onAppsAt: () => shell?.pushStatus(),
  });
  const launch = createLauncher();
  const apps = appTools({ scan: () => scanApps(), launch, window: chatWindow });
  // D1: Word and Excel files, read through WordCraft's and GridCraft's command-line tools.
  let documentFiles: DocumentFiles | undefined;
  let docEngine: DocEngine | undefined;
  let docFilesForShow: DocFiles | undefined;
  let docActions: DocActions | undefined;
  if (config.docs.enabled) {
    const d = config.docs;
    const docFiles = new DocFiles({ roots: [...new Set([...d.roots, ...(config.files.enabled ? config.files.roots : [])])] });
    docFilesForShow = docFiles;
    const engine = new DocEngine({ wordCli: d.wordCli, sheetCli: d.sheetCli, timeoutMs: d.timeoutSeconds * 1000 });
    docEngine = engine;
    const open = createDocumentOpener({ word: d.wordApp, sheet: d.sheetApp });
    // D3: the Edit button on a document card opens it in its app, from the click alone.
    documentFiles = new DocumentFiles({
      store,
      files: docFiles,
      engine,
      audit,
      post: (item) => shell?.agent.post(item),
      innerItem: (id) => resultRowItem(store, id),
      edit: { open, window: chatWindow, notice: (level, text) => shell?.agent.notice(level, text) },
    });
    // doc_open_app is device tier like open_app, so it shares open_app's confirm card.
    apps.push(...docTools({ files: docFiles, engine, viewer: documentFiles, open, window: chatWindow }));
    // D2: changes go on a card; the Save click writes a new file (or, when asked, over the original after a backup).
    docActions = new DocActions({
      store,
      files: docFiles,
      engine,
      viewer: documentFiles,
      audit,
      backupDir: join(dataDir(), 'doc-backups'),
      show: (item, isNew) => (isNew ? shell?.agent.post(item) : shell?.patchItem(item)),
    });
    for (const t of editTools({ files: docFiles, engine, actions: docActions })) tools.register(t);
  }
  // V1: videos in mpv. Device tier like open_app, so it shares open_app's confirm card.
  if (config.video.enabled) {
    apps.push(...videoTools({ play: createVideoPlayer(config.video.player), window: chatWindow, links: config.video.links, ...(fileRoots ? { roots: fileRoots } : {}) }));
  }
  // T8: links and web searches in Chromium. Device tier like open_app, so it shares open_app's confirm card.
  if (config.web.enabled) {
    const read = config.web.read ? { fetch: createPageFetcher({ maxBytes: config.web.maxBytes }), maxChars: config.web.maxChars } : undefined;
    apps.push(...webTools({ open: createBrowserOpener(config.web.browser), window: chatWindow, search: config.web.search, ...(read ? { read } : {}) }));
  }
  // MCP1: online apps through MCP, by web address only; only the tools listed under each app's
  // `read` are offered, as read tier, and what they return counts like email. Started in the
  // background so a slow app never holds up the start.
  // MCP3: an app that signs in uses the login Settings kept in the keyring; a refreshed one is
  // written back there. aios-core never opens a sign-in page itself.
  const appLogins = new Map<string, AppLogin>();
  if (config.mcp.enabled) {
    for (const a of config.mcp.apps.filter((x) => x.signIn)) {
      const l = readLogin((await keyring.get(appLoginRef(a.id)).catch(() => null))?.reveal());
      if (l) appLogins.set(a.id, l);
    }
  }
  const mcpApps =
    config.mcp.enabled && config.mcp.apps.length
      ? new McpApps({
          apps: config.mcp.apps,
          connect: sdkConnector({ fetch: createAppFetch({ maxBytes: config.mcp.maxBytes }), version: astraVersion(join(here, '..', '..', '..')), timeoutMs: config.mcp.timeoutSeconds * 1000,
            login: (app) => {
              const l = appLogins.get(app.id);
              return l ? storedLoginProvider(l, (next) => keyring.set(appLoginRef(app.id), JSON.stringify(next))) : undefined;
            },
          }),
          registry: tools,
          audit,
          maxChars: config.mcp.maxChars,
          timeoutMs: config.mcp.timeoutSeconds * 1000,
        })
      : undefined;
  // Each app's failure is kept in its status (/apps); start never rejects.
  void mcpApps?.start();
  // MCP3: the chat can offer a card that opens Settings on Connections; it never connects by itself.
  if (config.mcp.enabled) tools.register(appConnectTool({ offer: (t, u) => shell?.offerAppConnect(t, u) ?? null, userName: config.user.name }));
  // MU1: Spotify (or any MPRIS player) through playerctl. music_control is device tier, so it shares open_app's confirm card.
  const musicPlayer = config.music.enabled ? createMusicPlayer(runCommand, config.music.players) : undefined;
  if (musicPlayer) apps.push(...musicTools({ player: musicPlayer }));
  // MU2: the quiet now-playing line on the chat screen; asked only while a chat screen is open.
  const nowPlaying =
    musicPlayer && config.music.nowPlaying
      ? new NowPlayingWatch({ player: musicPlayer, broadcast: (line) => shell?.broadcast({ type: 'now_playing', nowPlaying: line }), watched: () => shell?.watched ?? false })
      : undefined;
  // SG1: Signal through signal-cli, once setup has linked the phone. Sending is a card and a Send click.
  let signal: { service: SignalService; actions: SignalActions } | undefined;
  let signalInbox: SignalInbox | undefined;
  const sg = config.signal;
  if (sg.enabled && sg.account) {
    const inbox = new SignalInbox(store);
    signalInbox = inbox;
    const service = new SignalService({
      command: sg.command,
      account: sg.account,
      inbox,
      audit,
      keepDays: sg.keepDays,
      notify: sg.notify,
      timeZone: config.user.timezone,
      quietHours: config.notifications.quietHours,
      isPaused,
      post: (item) => shell?.agent.post(item),
      desktop: (title, body) => desktopNotify(title, body),
    });
    const actions = new SignalActions({ store, rpc: service.rpc, inbox, audit, show: (item, isNew) => (isNew ? shell?.agent.post(item) : shell?.patchItem(item)) });
    for (const t of signalTools({ inbox, actions, timeZone: config.user.timezone, userName: config.user.name })) tools.register(t);
    signal = { service, actions };
  }
  // F1: managing files. Changes go on a card; the click renames, copies or creates, never replacing anything.
  let fileActions: FileActions | undefined;
  let fileCatalog: FileCatalog | undefined;
  if (fileRoots) {
    // F2: the file index for files_search, kept current by the indexer.
    const catalog = config.files.index ? new FileCatalog(store) : undefined;
    fileCatalog = catalog;
    // F3: files by meaning, from the local embedding model when [models.embeddings] is set.
    const emb = config.models.embeddings;
    const embedder: Embedder | undefined =
      emb && config.files.meaning ? { model: emb.model, batchSize: emb.batchSize, embed: (texts, signal) => model.embed(texts, signal) } : undefined;
    // Photos ([files] pictures): "cloud" sends them to pictureModel on the triage role's connection
    // and key (only the model swapped, through a client that alone may send pictures to a cloud
    // role); "local" keeps them on this computer with [models.local] visionModel; "off" or a
    // missing model describes none.
    const pictureDescriber = () => {
      const f = config.files;
      if (f.pictures === 'cloud' && f.pictureModel) {
        const describer = new ModelClient({ ...modelOptions, pictures: 'cloud', models: { ...config.models, triage: { ...config.models.triage, model: f.pictureModel } } });
        return { describer, model: f.pictureModel, role: 'triage' as const, perDay: f.picturesPerDay };
      }
      const vision = config.models.local?.visionModel;
      if (f.pictures === 'local' && vision) return { describer: model, model: vision, role: 'local' as const, perDay: f.picturesPerDay };
      return undefined;
    };
    if (catalog) {
      fileIndexer = new FileIndexer({
        roots: fileRoots,
        catalog,
        facts: new FactReader({ engine: docEngine, fullTextChars: config.files.fullTextChars }),
        embedder,
        model: config.files.summaries ? model : undefined,
        summaryRole: roleFor(config, 'fileSummaries', 'triage'),
        pictures: pictureDescriber(),
        store,
        audit,
        timeZone: config.user.timezone,
        summariesPerDay: config.files.summariesPerDay,
        maxFiles: config.files.maxIndexedFiles,
      });
    }
    const indexer = fileIndexer;
    fileActions = new FileActions({
      store,
      roots: fileRoots,
      audit,
      show: (item, isNew) => (isNew ? shell?.agent.post(item) : shell?.patchItem(item)),
      onChanged: (c) => (c.op === 'renamed' ? void indexer?.renamed(c.from, c.to) : indexer?.soon()),
      ...(catalog ? { setTags: (path: string, tags: string[]) => catalog.setTags(path, tags) } : {}),
    });
    // The files found lately, so "the other two" means the same files (file_results).
    const recentFiles = catalog && indexer ? new RecentFileResults() : undefined;
    if (catalog && indexer) {
      const search = fileSearchTools({
        recent: recentFiles,
        roots: fileRoots,
        catalog,
        indexer,
        actions: fileActions,
        timeZone: config.user.timezone,
        embedder,
        meaningMinScore: config.files.meaningMinScore,
        post: (item) => shell?.agent.post(item),
        documents: !!documentFiles,
      });
      for (const t of search) tools.register(t);
    }
    const showDocument = documentFiles && docFilesForShow
      ? async (path: string) => {
          const card = documentFiles!.show(await docFilesForShow!.resolve(path));
          return `A card for the ${card.fileKind === 'word' ? 'Word' : 'Excel'} file is in the chat; the user opens it with its Open button. Say so in one line.`;
        }
      : undefined;
    for (const t of fileTools({ roots: fileRoots, actions: fileActions, viewer: attachmentFiles, videos: config.video.enabled, index: catalog, recent: recentFiles, ...(showDocument ? { showDocument } : {}) })) tools.register(t);
  }
  for (const t of systemTools({ controls, actions: systemActions, extra: apps })) tools.register(t);
  const buildLog = new BuildLog(store);
  buildLog.recover(Date.now());
  let appLink: AppLink | undefined;
  let builder: AppBuilder | undefined;
  if (config.builder.enabled) {
    const { maxBudgetUsd, budgetChoicesUsd } = config.builder;
    const offered = budgetChoicesUsd.filter((b) => b <= maxBudgetUsd);
    const budgets = offered.length ? offered : [maxBudgetUsd];
    // S5: the key behind each built app's Change button token (apps/link.ts).
    const key = config.builder.changeButton ? linkKey(join(dataDir(), 'app-link.key')) : null;
    const b = new AppBuilder({ config: config.builder, ...(key ? { link: { port: config.ui.port, token: (slug: string) => linkToken(key, slug) } } : {}) });
    builder = b;
    tools.register(
      buildAppTool({
        builder: b,
        actions: systemActions,
        scan: () => scanApps(),
        log: buildLog,
        budgets,
        post: (item) => shell?.agent.post(item),
        notify: (title, body) => desktopNotify(title, body),
      }),
    );
    tools.register(buildStatusTool({ log: buildLog, actions: systemActions }));
    if (key) {
      appLink = new AppLink({
        key,
        appName: (slug) => b.builtName(slug),
        waiting: (slug) => systemActions.pendingBuilds().some((p) => p.slug === slug),
        offer: async ({ name, slug, request }) => {
          const r = await offerBuild({ builder: b, actions: systemActions, log: buildLog, budgets }, { name, slug, request, fromApp: true });
          if (r.problem === 'unavailable') return { error: r.why };
          if (r.problem === 'signed_out') return { error: 'Claude Code is installed but not signed in. Open a terminal, run `claude` once and sign in, then try again.' };
          return { card: r.card };
        },
        card: (id) => systemActions.buildCard(id),
        showCard: (name) => {
          void chatWindow.bringForward(name);
          desktopNotify(`Change ${name}?`, 'Click Change on the card in the Astra chat to start.');
        },
        audit,
      });
    }
  }
  const memory = new Memory(new MemoryFiles(join(configDir(), 'memory'), config.user.name), store, config.memory.contextTokens);
  let nightlyNoticeFor = '';
  const nightly = new Nightly({
    memory,
    store,
    model,
    userName: config.user.name,
    timeZone: config.user.timezone,
    runAfter: config.memory.nightlyAt,
    role: roleFor(config, 'nightlySummary', 'nightly'),
    onError: (err) => {
      audit.append({ kind: 'memory', decision: 'nightly_failed', error: (err as Error).message });
      // One notice per day; it retries hourly without repeating itself.
      const today = localDate(Date.now(), config.user.timezone);
      if (nightlyNoticeFor === today) return;
      nightlyNoticeFor = today;
      const why = err instanceof ModelError ? err.userMessage : 'Something went wrong.';
      shell?.agent.notice('warning', `I couldn't write yesterday's chat summary for memory. ${why} I'll try again later.`);
    },
  });
  // L1: the background system assistant. Code watches and picks candidates; the local model, when set, words the advice.
  const procs = procReader();
  const localModel = config.models.local ? model : null;
  let monitor: ResourceMonitor | undefined;
  let review: MorningReview | undefined;
  let windowTracker: WindowTracker | undefined;
  if (config.assistant.enabled) {
    windowTracker = hypr ? new WindowTracker(hypr) : undefined;
    const catalog = fileCatalog;
    const roots = fileRoots;
    monitor = new ResourceMonitor({
      tone,
      reader: procs,
      config: config.assistant.monitor,
      timeZone: config.user.timezone,
      model: localModel,
      post: (item) => shell?.agent.post(item),
      patch: (item) => shell?.patchItem(item),
      notify: (title, body) => desktopNotify(title, body),
      quietHours: config.notifications.quietHours,
      audit,
      ...(catalog && roots
        ? {
            bigFiles: async (drive: string, limit: number) => {
              const dev = (await stat(drive)).dev;
              const out: { display: string; bytes: number }[] = [];
              for (const f of catalog.largest(50 * 1024 * 1024, 50)) {
                if (out.length >= limit) break;
                if ((await stat(f.path).catch(() => null))?.dev === dev) out.push({ display: roots.display(f.path), bytes: f.bytes });
              }
              return out;
            },
          }
        : {}),
    });
    review = new MorningReview({
      tone,
      config: config.assistant.review,
      timeZone: config.user.timezone,
      store,
      audit,
      model: localModel,
      isPaused,
      roots: catalog ? roots : undefined,
      catalog,
      windows: windowTracker,
      processes: () => procs.processes(),
      trashDir: trashDir(),
      post: (item) => shell?.agent.post(item),
      patch: (item) => shell?.patchItem(item),
      onTrashed: () => fileIndexer?.soon(),
    });
  }
  // W1: tiles along the bottom of the chat screen; made below, once the features they show exist.
  let widgets: WidgetBoard | undefined;
  // T1: the to-do list and its reminders. Adding, changing and ticking off come only from the user's own words.
  const todos = config.todos.enabled
    ? new Todos({
        list: new TodoList(join(configDir(), 'todos.md')),
        store,
        audit,
        timeZone: config.user.timezone,
        snoozeMinutes: config.todos.snoozeMinutes,
        quietHours: config.notifications.quietHours,
        isPaused,
        post: (item) => {
          shell?.agent.post(item);
          widgets?.soon();
        },
        patch: (item) => {
          shell?.patchItem(item);
          widgets?.soon();
        },
        notify: (title, body) => desktopNotify(title, body),
        ...(config.todos.sound ? { sound: () => playChime(join(dataDir(), 'sounds', 'reminder-1.wav')) } : {}),
      })
    : undefined;
  if (todos) for (const t of todoTools({ todos, timeZone: config.user.timezone })) tools.register(t);
  // T2: the morning brief. Code gathers it; the local model, when set, writes two lines on top.
  const brief = config.brief.enabled
    ? new MorningBrief({
        tone,
        config: config.brief,
        userName: config.user.name,
        timeZone: config.user.timezone,
        store,
        audit,
        mail: mailState,
        calendar: calendarApi && cal ? { api: calendarApi, workday: cal.workday } : undefined,
        todos: todos?.list,
        model: localModel,
        isPaused,
        quietHours: config.notifications.quietHours,
        post: (item) => shell?.agent.post(item),
      })
    : undefined;
  // Focus sounds: the chat page makes them; core keeps which one and how loud. Only /focus and the tile change it.
  const focus = new FocusSounds({ store, audit, broadcast: (f) => shell?.broadcast({ type: 'focus', focus: f }), onChange: () => widgets?.soon() });
  if (config.widgets.enabled) {
    widgets = new WidgetBoard({
      defaults: config.widgets.pinned,
      store,
      audit,
      sources: {
        ...(monitor ? { checkup: () => monitor.glance() } : {}),
        ...(brief ? { brief: () => brief.glance() } : {}),
        ...(todos ? { todos: () => todos.glance() } : {}),
        focus: () => focus.glance(),
      },
      broadcast: (w) => shell?.broadcast({ type: 'widgets', widgets: w }),
    });
  }
  // K1: the knowledge base, updated hourly in the background. Notes only: never memory, never a tool call.
  const kc = config.knowledge;
  const knowledgeFile = kc.enabled ? new KnowledgeFile(join(configDir(), 'knowledge'), config.user.name) : undefined;
  // K4: the wiki pages beside it.
  // Profiles: person pages are written with their profile sections (late bound: the profiles need the wiki).
  let renderPerson: ((p: WikiPage) => string | null) | undefined;
  const knowledgeWiki = knowledgeFile && kc.wiki ? new KnowledgeWiki(knowledgeFile.dir, { renderPerson: (p) => renderPerson?.(p) ?? null }) : undefined;
  // Profiles: a page per person you write to, from mail headers, Google Contacts and Signal. Code only.
  const knowledgeProfiles =
    knowledgeWiki && kc.profiles
      ? new KnowledgeProfiles({
          people: new KnowledgePeople(store, { addresses: [config.mail.address], numbers: config.signal.account ? [config.signal.account] : [] }, config.user.timezone),
          wiki: knowledgeWiki,
          contacts: kc.contactsPerRun > 0 ? contactsApi : undefined,
          contactsPerRun: kc.contactsPerRun,
          signal: signalInbox,
          timeZone: config.user.timezone,
          // Only facts from the facts records (quotes and sources); "how you know them" shows only known ones that name a relationship.
          factsFor: (id: string): ProfileFact[] => knowledge?.facts.forSubject(id) ?? [],
        })
      : undefined;
  if (knowledgeProfiles) renderPerson = (p) => knowledgeProfiles.renderFor(p);
  // K2: the first pass on backfillModel (cloud by default), hourly updates on model (local by default).
  // [knowledge] cloudModel: the same connection, key, gate and usage records as the nightly role, only the model swapped.
  const knowledgeCloud = kc.cloudModel ? new ModelClient({ ...modelOptions, models: { ...config.models, nightly: { ...config.models.nightly, model: kc.cloudModel } } }) : model;
  // K6: all reading on the cloud model, with the local model only as the fallback; or local only, by choice.
  const knowledgeLocal = localModel ? { model: localModel, role: 'local' as const } : null;
  const knowledgeMain = kc.localOnly ? knowledgeLocal : { model: knowledgeCloud, role: 'nightly' as const };
  const knowledge = knowledgeFile
    ? new KnowledgeCrawler({
        config: kc,
        userName: config.user.name,
        userAddresses: [config.mail.address],
        account: config.mail.address,
        timeZone: config.user.timezone,
        file: knowledgeFile,
        store,
        audit,
        mail: mailClient,
        calendar: calendarApi,
        files: fileCatalog,
        displayPath: fileRoots ? (p: string) => fileRoots.display(p) : undefined,
        // K3: older mail on the local model overnight by default, or the cloud under the knowledge budget.
        models: { backfill: knowledgeMain, hourly: knowledgeMain, older: kc.olderMail === 'off' ? null : knowledgeMain, fallback: kc.localOnly ? null : knowledgeLocal },
        isPaused,
        quietHours: config.notifications.quietHours,
        wiki: knowledgeWiki,
        profiles: knowledgeProfiles,
        // Counts only, written by code.
        onCheck: (line) => shell?.agent.notice('info', `Weekly knowledge check. ${line} Type /knowledge check to see them.`),
      })
    : undefined;
  if (knowledgeFile) tools.register(knowledgeReadTool({ file: knowledgeFile }));
  if (knowledgeFile && knowledgeWiki) tools.register(knowledgeSearchTool({ file: knowledgeFile, wiki: knowledgeWiki, profile: knowledgeProfiles ? (id) => knowledgeProfiles.text(id) : undefined }));
  // V2: the chat's microphone button, when [models.speech] is set.
  const dictation = config.models.speech ? new Dictation({ model, audit, maxSeconds: config.models.speech.maxSeconds }) : undefined;
  const themePath = omarchyThemePath();
  const wallpaper = new Wallpaper(configDir(), () => wallpaperSamples());
  // Routines: the user's own files; the starters are copied in once, the first time.
  // They stay off if a file tool could reach their folder (a [files] or [docs] folder above it), so only the user writes them.
  const routinesDir = join(configDir(), 'routines');
  const expandHome = (p: string) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
  const routinesExposed = rootsReaching(routinesDir, [...(config.files.enabled ? config.files.roots : []), ...(config.docs.enabled ? config.docs.roots : [])].map(expandHome));
  if (config.routines.enabled && routinesExposed.length) audit.append({ kind: 'routine', event: 'off', reason: 'folder inside a files folder' });
  const routineFolder = config.routines.enabled && !routinesExposed.length ? new RoutineFolder(routinesDir, homedir()) : undefined;
  if (routineFolder?.installStarters()) audit.append({ kind: 'routine', event: 'starters' });
  // Showing them, and changing them only from a Save click on a card that shows the change.
  const routineActions = routineFolder
    ? new RoutineActions({
        folder: routineFolder,
        store,
        audit,
        show: (item, isNew) => (isNew ? shell?.agent.post(item) : shell?.patchItem(item)),
        notice: (level, text) => shell?.agent.notice(level, text),
        openEditor: createRoutineEditor({ ...(config.routines.editor ? { editor: config.routines.editor } : {}) }),
      })
    : undefined;
  if (routineFolder && routineActions) for (const t of routineTools({ folder: routineFolder, actions: routineActions, post: (item) => shell?.agent.post(item) })) tools.register(t);
  const frames = config.frames.enabled ? new PhotoFrames({ config: config.frames, picks: new FramePickFile(join(configDir(), 'frames.json')) }) : undefined;
  // Moving mail to Trash and unsubscribing: a card, then the user's click (mail/actions.ts).
  const browser = createBrowserOpener(config.web.browser);
  const mailActions = new MailActions({
    store,
    mail: mailClient,
    audit,
    drafts: approvals,
    postOneClick: createOneClickPoster(),
    openLink: async (url) => {
      await chatWindow.appStarting(BROWSER_NAME);
      try {
        await browser(url);
      } catch (err) {
        await chatWindow.appFailed(BROWSER_NAME);
        throw new Error(`Chromium didn't open: ${(err as Error).message}`, { cause: err });
      }
    },
    onTrashed: (ids) => shell?.markTrashed(ids),
    show: (item, isNew) => (isNew ? shell?.agent.post(item) : shell?.patchItem(item)),
  });
  for (const t of mailActionTools({ actions: mailActions, userName: config.user.name })) tools.register(t);
  const feedback = new FeedbackLog(join(configDir(), 'feedback.jsonl'));
  shell = new Shell({
    store,
    personality,
    feedback,
    ...(routineFolder ? { routines: routineFolder } : {}),
    ...(routineActions ? { routineActions } : {}),
    notify: desktopNotify,
    wallpaper,
    focus,
    ...(frames ? { frames } : {}),
    model,
    tools,
    audit,
    userName: config.user.name,
    timeZone: config.user.timezone,
    modelName: config.models.chat.model,
    costCapUsd: config.cost.dailyCapUsd,
    fade: config.ui.fade,
    readBattery,
    readWifi,
    theme: await readTheme(themePath),
    memory,
    approvals,
    mailActions,
    systemActions,
    ...(calendarActions ? { calendarActions } : {}),
    ...(docActions ? { docActions } : {}),
    ...(fileActions ? { fileActions } : {}),
    ...(fileIndexer ? { fileIndex: fileIndexer } : {}),
    attachments: attachmentFiles,
    ...(documentFiles ? { documents: documentFiles } : {}),
    chatWindow,
    ...(dictation ? { voice: { maxSeconds: dictation.maxSeconds } } : {}),
    ...(review ? { cleanup: review } : {}),
    ...(todos ? { todos } : {}),
    ...(brief ? { brief } : {}),
    ...(widgets ? { widgets } : {}),
    ...(knowledge && knowledgeFile
      ? {
          knowledge: {
            view: () => knowledgeView(knowledgeFile, [progressText(knowledge.progress(), !kc.localOnly), ...(knowledgeWiki ? [wikiLine(knowledgeWiki)] : [])].join('\n')),
            run: () => knowledge.run(),
            why: (q: string) => knowledge.why(q),
            wrong: (id: number) => knowledge.wrong(id),
            ...(knowledgeWiki
              ? {
                  check: () => knowledge.check(),
                  save: (text: string) => {
                    const stamp = utcToLocal(Date.now(), config.user.timezone).replace('T', ' ').slice(0, 16);
                    const id = knowledgeWiki.saveAnswer(text, stamp);
                    if (id) {
                      knowledgeWiki.writeIndex(stamp);
                      knowledgeWiki.log(stamp, `Saved an answer from the chat: ${id}`);
                    }
                    return id;
                  },
                }
              : {}),
          },
        }
      : {}),
    ...(config.video.enabled ? { video: { pick: (text: string) => pickVideo(fileRoots, text) } } : {}),
    ...(signal ? { signal: { actions: signal.actions, status: () => signal.service.status(), recent: () => signal.service.recent() } } : {}),
    ...(nowPlaying ? { nowPlaying } : {}),
    ...(mcpApps ? { mcpApps } : {}),
    ...(musicPlayer ? { music: { now: async () => describeNowPlaying(await musicPlayer.nowPlaying().catch(() => null)) } } : {}),
    ...(monitor ? { resources: () => monitor.snapshot() } : {}),
    doctor: async () => formatChecks(await runDoctor(realDoctorProbes(kioskPaths()))),
    // U1: the package's root is three folders up from packages/core/src.
    updates: {
      check: () => {
        const info = readBuildInfo(join(here, '..', '..', '..'));
        return checkForUpdate(info, realGit(info?.source ?? '/nonexistent'));
      },
      open: () => openUpdateTerminal(),
      installed: () => readBuildInfo(join(here, '..', '..', '..'))?.commit ?? null,
    },
    settings: { open: (o) => openSettingsWindow(process.env, undefined, undefined, undefined, settingsArgs(o)) },
    openBuiltApp: builtAppOpener({ actions: systemActions, launch, window: chatWindow, audit, notice: (text) => shell?.agent.notice('warning', text) }),
    onResume: () => void pipeline.run(),
    onIgnoreMail: (id) => mailState.markIgnored(id),
  });
  const pipeline = new MailPipeline({
    state: mailState,
    model,
    post: (item) => shell.agent.post(item),
    notice: (level, text) => shell.agent.notice(level, text),
    isPaused: () => shell.paused,
    timeZone: config.user.timezone,
    batchWindowMs: config.mail.batchWindowSeconds * 1000,
    maxPerHour: config.notifications.maxPerHour,
    quietHours: config.notifications.quietHours,
    role: roleFor(config, 'mailTriage', 'triage'),
    log: (entry) => audit.append({ kind: 'mail', ...entry }),
  });
  let mailProblem = '';
  const watcher = new MailWatcher({
    source: () => new ImapMailSource(mailConnection),
    state: mailState,
    pollMs: config.mail.pollIntervalSeconds * 1000,
    onNew: (count) => {
      audit.append({ kind: 'mail', event: 'new', count });
      pipeline.onNew();
    },
    onStatus: (status, detail) => {
      shell.setMailStatus(status);
      // A dropped or stuck connection: logged so slow mail can be traced to it.
      if (status === 'connecting' && detail) audit.append({ kind: 'mail', event: 'reconnect', detail });
      if (status === 'error' && detail && detail !== mailProblem) {
        audit.append({ kind: 'mail', event: 'error', detail });
        shell.agent.notice('warning', `I can't reach your mailbox: ${detail}. I'll keep retrying.`);
      }
      if (status === 'connected' && mailProblem) shell.agent.notice('note', 'Connected to your mailbox again.');
      mailProblem = status === 'error' ? (detail ?? 'error') : status === 'connected' ? '' : mailProblem;
    },
  });
  watchTheme(themePath, (t) => shell.setTheme(t));

  const app = await createServer(shell, {
    port: config.ui.port,
    uiDir: join(here, '..', '..', 'ui', 'dist'),
    devOrigins: process.env.AIOS_UI_DEV_ORIGIN ? [process.env.AIOS_UI_DEV_ORIGIN] : [],
    attachments: attachmentFiles,
    ...(documentFiles ? { documents: documentFiles } : {}),
    ...(appLink ? { appLink } : {}),
    ...(dictation ? { speech: dictation } : {}),
    wallpaper,
    ...(frames ? { frames } : {}),
    feedback,
  });
  await app.listen({ host: '127.0.0.1', port: config.ui.port });
  approvals.recover();
  mailActions.recover();
  systemActions.recover();
  // S5: apps built before the Change button get it now (or lose it when it's turned off).
  void builder
    ?.sealAll()
    .then((slugs) => slugs.length && audit.append({ kind: 'system', event: 'apps_sealed', apps: slugs, changeButton: config.builder.changeButton }))
    .catch((err: unknown) => audit.append({ kind: 'system', event: 'apps_seal_error', error: (err as Error).message }));
  calendarActions?.recover();
  docActions?.recover();
  fileActions?.recover();
  signal?.actions.recover();
  signal?.service.start();
  // F2: the first scan runs in the background; search works on what it has found so far.
  void fileIndexer?.start().catch((err: unknown) => audit.append({ kind: 'files', event: 'index_error', error: (err as Error).message }));
  shell.greet();
  if (config.routines.enabled && routinesExposed.length) {
    shell.agent.notice('warning', `Routines are off: ${routinesExposed.join(', ')} is one of your files folders and holds the routines folder, so a file tool could change a routine. Pick a folder further in for [files] roots (or [docs] roots) in Settings to turn them back on.`);
  }
  // U1: after `astra update` restarts the service, say which version is running now.
  void shell.noteInstalledVersion().catch((err: unknown) => audit.append({ kind: 'update', event: 'installed_error', error: (err as Error).message }));
  // The chat still opens without a key, and says what is wrong, instead of the service crash-looping.
  await keyring.require(config.models.chat.apiKeyRef).catch((err: unknown) => {
    audit.append({ kind: 'model', event: 'key_missing', error: (err as Error).message });
    shell.agent.notice('error', new ModelError('key_missing', '').userMessage);
  });
  await shell.refreshSystemStatus();
  setInterval(() => void shell.refreshSystemStatus(), 15_000).unref();
  watcher.start();
  chatWindow.start();
  shell.subscribe((ev) => {
    if (ev.type === 'item' && !chatWindow.focused) unseen.set(true);
  });
  // Catch-up after pause, quiet hours, rate limits and failed triage; a no-op when nothing is queued.
  setInterval(() => void pipeline.run(), 30_000).unref();
  // Paused means no model calls, so the nightly summary waits too.
  const nightlyTick = () => void (shell.paused ? undefined : nightly.runIfDue(Date.now()));
  nightlyTick();
  setInterval(nightlyTick, 10 * 60_000).unref();
  // L1: the monitor samples every half minute; the review checks every few minutes whether today's is due.
  monitor?.start();
  todos?.start();
  const routineScheduler = routineFolder
    ? new RoutineScheduler({
        folder: routineFolder,
        store,
        audit,
        timeZone: config.user.timezone,
        quietHours: config.notifications.quietHours,
        isPaused: () => shell.paused,
        isBusy: () => shell.busy,
        run: (r) => shell.runRoutine(r, 'schedule'),
      })
    : undefined;
  routineScheduler?.start();
  widgets?.start();
  nowPlaying?.start();
  windowTracker?.start();
  const reviewTick = () => void review?.runIfDue().catch((err: unknown) => audit.append({ kind: 'assistant', event: 'review_error', error: (err as Error).message }));
  setTimeout(reviewTick, 2 * 60_000).unref();
  setInterval(reviewTick, 5 * 60_000).unref();
  // K1: checks every five minutes whether the hourly update is due; the first one a few minutes after start.
  const knowledgeTick = () => void knowledge?.runIfDue().catch((err: unknown) => audit.append({ kind: 'knowledge', event: 'error', error: (err as Error).message.slice(0, 200) }));
  setTimeout(knowledgeTick, 3 * 60_000).unref();
  setInterval(knowledgeTick, 5 * 60_000).unref();
  console.log(`${appIds().legacy ? 'aios-core' : 'astra'} listening on http://127.0.0.1:${config.ui.port}`);

  const shutdown = async () => {
    pipeline.stop();
    monitor?.stop();
    todos?.stop();
    routineScheduler?.stop();
    widgets?.stop();
    nowPlaying?.stop();
    windowTracker?.stop();
    signal?.service.stop();
    await mcpApps?.stop();
    chatWindow.stop();
    await watcher.stop();
    await mailClient.close();
    await app.close();
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  console.error(`${appIds().legacy ? 'aios-core' : 'astra'} failed to start: ${(err as Error).message}`);
  process.exit(1);
});
