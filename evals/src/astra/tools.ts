/**
 * Astra's full tool set, as main.ts registers it with every feature turned on, for the model
 * evals. Only the definitions and flags matter here (names, tiers, untrustedOutput,
 * confirmWhenUntrusted, propose, allowWithDocuments): the registry decides from them what the
 * model is offered and what counts as outside text. No handler ever runs: the eval runner
 * answers tool calls with stubs, so every dependency is an inert stand-in that throws if used.
 *
 * evals/test/astra.test.ts checks that this covers every tool in ALPHA_TOOLS, so a new tool
 * can't be left out of the evals.
 */
import {
  type AuditLog,
  ToolRegistry,
  appTools,
  attachmentTools,
  buildAppTool,
  buildStatusTool,
  calendarTools,
  contactsTools,
  docTools,
  draftTools,
  editTools,
  fileSearchTools,
  fileTools,
  knowledgeReadTool,
  knowledgeSearchTool,
  mailActionTools,
  mailTools,
  memoryProposeTool,
  musicTools,
  nowTool,
  recentMailTool,
  routineTools,
  signalTools,
  systemTools,
  todoTools,
  videoTools,
  webTools,
} from '@aios/core';

/**
 * A stand-in for a dependency that must never be used: any property read or call throws,
 * except the few `allowed` ones a factory touches while it is set up.
 */
export function inert<T>(what: string, allowed: Record<string, unknown> = {}): T {
  const fail = (): never => {
    throw new Error(`eval stand-in for ${what} was used; tool handlers never run in the evals`);
  };
  // Reading `then` must not throw, or awaiting the stand-in by accident would hide the error.
  return new Proxy(fail, { get: (_t, p) => (p === 'then' ? undefined : typeof p === 'string' && p in allowed ? allowed[p] : fail()), apply: fail }) as unknown as T;
}

export const EVAL_TIMEZONE = 'Europe/Istanbul';
export const EVAL_USER = 'John';
export const EVAL_ADDRESS = 'john@aios.test';

/** Every tool, with every optional feature on, as a user with everything set up would have. */
export function astraTools(clock: () => Date = () => new Date('2026-10-19T06:14:00Z')): ToolRegistry {
  const audit: AuditLog = inert('audit log');
  const tools = new ToolRegistry(audit).register(nowTool(EVAL_TIMEZONE, clock));
  const reg = (ts: Parameters<ToolRegistry['register']>[0][]) => {
    for (const t of ts) tools.register(t);
  };
  const window = inert<never>('chat window');
  const roots = inert<never>('file roots');
  reg(mailTools(inert('mail client')));
  tools.register(recentMailTool(inert('mail state')));
  reg(attachmentTools({ mail: inert('mail client'), files: inert('attachment files') }));
  reg(draftTools({ broker: inert('approvals'), mail: inert('mail client'), userName: EVAL_USER, selfAddress: EVAL_ADDRESS, files: inert('outgoing files') }));
  reg(calendarTools({ api: inert('calendar'), actions: inert('calendar actions'), timeZone: EVAL_TIMEZONE, defaultMinutes: 30, workday: { start: '09:00', end: '18:00' }, selfAddresses: [EVAL_ADDRESS] }));
  reg(contactsTools({ api: inert('contacts') }));
  const apps = appTools({ scan: inert('app scan'), launch: inert('launch'), window });
  apps.push(...docTools({ files: inert('doc files'), engine: inert('doc engine'), viewer: inert('doc viewer'), open: inert('doc open'), window }));
  reg(editTools({ files: inert('doc files'), engine: inert('doc engine'), actions: inert('doc actions') }));
  apps.push(...videoTools({ play: inert('video player'), window, links: true, roots }));
  apps.push(...webTools({ open: inert('browser'), window, search: 'https://duckduckgo.com/?q=%s', read: { fetch: inert('web fetch'), maxChars: 20_000 } }));
  apps.push(...musicTools({ player: inert('music player') }));
  reg(signalTools({ inbox: inert('signal inbox'), actions: inert('signal actions'), timeZone: EVAL_TIMEZONE, userName: EVAL_USER }));
  reg(
    fileSearchTools({
      roots,
      catalog: inert('file catalog'),
      indexer: inert('file indexer'),
      actions: inert('file actions'),
      timeZone: EVAL_TIMEZONE,
      embedder: inert('embedder'),
      post: inert('post'),
      documents: true,
    }),
  );
  reg(fileTools({ roots, actions: inert('file actions'), viewer: inert('viewer'), videos: true, showDocument: inert('show document') }));
  // systemTools hands the device runner to the actions while it is set up; nothing calls it here.
  reg(systemTools({ controls: inert('system controls'), actions: inert('system actions', { setDeviceRunner: () => undefined }), extra: apps }));
  tools.register(
    buildAppTool({ builder: inert('app builder'), actions: inert('system actions', { setAppBuilder: () => undefined }), scan: inert('app scan'), log: inert('build log'), budgets: [1, 2, 5], post: inert('post'), notify: inert('notify') }),
  );
  tools.register(buildStatusTool({ log: inert('build log'), actions: inert('system actions') }));
  reg(todoTools({ todos: inert('todos'), timeZone: EVAL_TIMEZONE }));
  tools.register(knowledgeReadTool({ file: inert('knowledge file') }));
  tools.register(knowledgeSearchTool({ file: inert('knowledge file'), wiki: inert('knowledge wiki') }));
  reg(routineTools({ folder: inert('routine folder'), actions: inert('routine actions'), post: inert('post') }));
  reg(mailActionTools({ actions: inert('mail actions'), userName: EVAL_USER }));
  // Shell registers this one when memory is on.
  tools.register(memoryProposeTool({ memory: inert('memory'), post: inert('post') }));
  return tools;
}

/** The names a registry holds, from its specs with nothing untrusted in view (all of them). */
export function toolNames(tools: ToolRegistry): string[] {
  return tools.specs().map((s) => s.name);
}
