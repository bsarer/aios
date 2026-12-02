import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { ChatItem } from '@aios/shared';
import Database from 'better-sqlite3';
import type { ChatMessage, ToolCall } from './model.js';

const MIGRATIONS = [
  `CREATE TABLE items (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, json TEXT NOT NULL, at INTEGER NOT NULL);
   CREATE TABLE turns (seq INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, content TEXT, tool_calls TEXT, tool_call_id TEXT, name TEXT, at INTEGER NOT NULL);
   CREATE TABLE usage (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, role TEXT NOT NULL, model TEXT NOT NULL, ok INTEGER NOT NULL,
                       error_kind TEXT, prompt_tokens INTEGER, completion_tokens INTEGER, cost_usd REAL, latency_ms REAL);
   CREATE INDEX usage_at ON usage(at);
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  // A3: full-text index over long-term memory files (rebuilt from the files, never the source of truth).
  `CREATE VIRTUAL TABLE memory_fts USING fts5(kind UNINDEXED, ref UNINDEXED, body, tokenize = 'unicode61 remove_diacritics 2');
   CREATE INDEX turns_at ON turns(at);`,
  // A4: mail watcher state and the triage queue (plan §5).
  `CREATE TABLE mail_state (folder TEXT PRIMARY KEY, uidvalidity TEXT NOT NULL, last_uid INTEGER NOT NULL, checked_at INTEGER NOT NULL);
   CREATE TABLE mail_events (message_id TEXT PRIMARY KEY, mail_id TEXT NOT NULL, from_text TEXT NOT NULL, subject TEXT NOT NULL,
                             date INTEGER, received_at INTEGER NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, triage TEXT, attempts INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX mail_events_status ON mail_events(status, received_at);
   CREATE TABLE notification_log (at INTEGER NOT NULL);`,
  // A5: drafts and their approval state. The hash is what a Send click must match.
  `CREATE TABLE drafts (id TEXT PRIMARY KEY, to_json TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, in_reply_to TEXT, reply_headers TEXT,
                       hash TEXT NOT NULL, state TEXT NOT NULL, warnings TEXT NOT NULL, error TEXT, message_id TEXT NOT NULL, draft_uid INTEGER,
                       created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, sent_at INTEGER);
   CREATE INDEX drafts_state ON drafts(state);`,
  // S1: system changes waiting for a click (Wi-Fi off, switching networks, pairing, forgetting).
  `CREATE TABLE system_actions (id TEXT PRIMARY KEY, spec TEXT NOT NULL, title TEXT NOT NULL, confirm TEXT NOT NULL, hash TEXT NOT NULL,
                               state TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX system_actions_state ON system_actions(state);`,
  // S4: each app build, for its progress, build_status and cost estimates. Never the request's words.
  `CREATE TABLE app_builds (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, created INTEGER NOT NULL, state TEXT NOT NULL,
                           step TEXT, error TEXT, cost_usd REAL, budget_usd REAL NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER);
   CREATE INDEX app_builds_started ON app_builds(started_at);`,
  // C1: calendar changes waiting for a click. The hash is what the click must match.
  `CREATE TABLE calendar_actions (id TEXT PRIMARY KEY, spec TEXT NOT NULL, card TEXT NOT NULL, hash TEXT NOT NULL, state TEXT NOT NULL,
                                 result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX calendar_actions_state ON calendar_actions(state);`,
  // D2: document changes waiting for a click. The hash is what the click must match.
  `CREATE TABLE doc_actions (id TEXT PRIMARY KEY, spec TEXT NOT NULL, card TEXT NOT NULL, hash TEXT NOT NULL, state TEXT NOT NULL,
                            result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX doc_actions_state ON doc_actions(state);`,
  // F1: file changes (rename, copy, new folder, new note) waiting for a click.
  `CREATE TABLE file_actions (id TEXT PRIMARY KEY, spec TEXT NOT NULL, card TEXT NOT NULL, hash TEXT NOT NULL, state TEXT NOT NULL,
                             result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX file_actions_state ON file_actions(state);`,
  // F2: what is known about each file in the allowed folders, and a full-text index over it.
  // Rebuilt from the disk at any time (/reindex); only tags are the user's own words.
  `CREATE TABLE file_index (path TEXT PRIMARY KEY, name TEXT NOT NULL, folder TEXT NOT NULL, kind TEXT NOT NULL, bytes INTEGER NOT NULL,
                           mtime_ms REAL NOT NULL, birthtime_ms REAL NOT NULL, facts TEXT, facts_state TEXT NOT NULL, summary TEXT, keywords TEXT,
                           summary_state TEXT NOT NULL, summary_attempts INTEGER NOT NULL DEFAULT 0, tags TEXT NOT NULL DEFAULT '', seen_at INTEGER NOT NULL);
   CREATE INDEX file_index_facts ON file_index(facts_state, mtime_ms);
   CREATE INDEX file_index_summary ON file_index(summary_state, mtime_ms);
   CREATE VIRTUAL TABLE file_fts USING fts5(path UNINDEXED, name, folder, title, keywords, tags, summary, details, tokenize = 'unicode61 remove_diacritics 2');`,
  // L1: when each file was last used (opened or changed) apart from the indexer's own reads, and
  // what each morning review card's rows point at (paths, window addresses), never shown to a model,
  // and what the user chose to keep so it isn't suggested again.
  `CREATE TABLE cleanup_cards (id TEXT PRIMARY KEY, spec TEXT NOT NULL, created_at INTEGER NOT NULL);
   CREATE TABLE cleanup_keep (key TEXT PRIMARY KEY, at INTEGER NOT NULL);
   ALTER TABLE file_index ADD COLUMN used_ms REAL;
   ALTER TABLE file_index ADD COLUMN read_at REAL;`,
  // M1: files attached to a draft (path, name, size and sha256 of the bytes a Send must find again).
  `ALTER TABLE drafts ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';`,
  // T1: which reminders have been posted (item id and its time), so each fires once for its time.
  `CREATE TABLE reminders_fired (key TEXT PRIMARY KEY, at INTEGER NOT NULL);`,
  // F3: each file's text in the full-text index (a new body column, so file_fts is rebuilt from
  // file_index and every file's facts are read again to fill it), and one meaning vector per file
  // from the local embedding model, with the model's name.
  `DROP TABLE file_fts;
   CREATE VIRTUAL TABLE file_fts USING fts5(path UNINDEXED, name, folder, title, keywords, tags, summary, details, body, tokenize = 'unicode61 remove_diacritics 2');
   INSERT INTO file_fts (path, name, folder, title, keywords, tags, summary, details, body)
     SELECT path, name, folder, COALESCE(json_extract(facts, '$.title'), ''), REPLACE(COALESCE(keywords, ''), char(10), ' '), REPLACE(tags, char(10), ' '), COALESCE(summary, ''), kind, ''
     FROM file_index;
   UPDATE file_index SET facts_state = 'pending';
   ALTER TABLE file_index ADD COLUMN vector_state TEXT NOT NULL DEFAULT 'pending';
   CREATE INDEX file_index_vector ON file_index(vector_state, mtime_ms);
   CREATE TABLE file_vectors (path TEXT PRIMARY KEY, model TEXT NOT NULL, vec BLOB NOT NULL);`,
  // K2: each email, file, chat stretch and calendar day the knowledge base has read, so each is
  // read once. Notes wait here (as cleaned plain text) between being read and being merged.
  `CREATE TABLE IF NOT EXISTS knowledge_items (key TEXT PRIMARY KEY, kind TEXT NOT NULL, ref TEXT NOT NULL, at INTEGER NOT NULL, phase TEXT NOT NULL,
                                state TEXT NOT NULL, notes TEXT, attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS knowledge_items_state ON knowledge_items(state, kind, at);`,
  // K3: the order items are read in (0 first), and the hashed signals behind it: who the user
  // writes to, and which emails and threads they replied to. No addresses or ids in the clear.
  `ALTER TABLE knowledge_items ADD COLUMN priority INTEGER NOT NULL DEFAULT 3;
   UPDATE knowledge_items SET priority = CASE kind WHEN 'sent' THEN 0 WHEN 'mail' THEN 3 WHEN 'file' THEN 4 WHEN 'chat' THEN 5 ELSE 6 END;
   CREATE INDEX IF NOT EXISTS knowledge_items_pending ON knowledge_items(state, phase, priority, at);
   CREATE TABLE IF NOT EXISTS knowledge_signals (kind TEXT NOT NULL, value TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (kind, value));`,
  // SG1: Signal chats and messages kept on this computer (pruned after [signal] keepDays), and
  // messages waiting for a Send click. The hash is what the click must match.
  `CREATE TABLE IF NOT EXISTS signal_chats (chat TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, last_at INTEGER NOT NULL, unread INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE IF NOT EXISTS signal_messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, chat TEXT NOT NULL, sender TEXT NOT NULL, sender_name TEXT NOT NULL, body TEXT NOT NULL,
                                 ts INTEGER NOT NULL, attachments INTEGER NOT NULL, mine INTEGER NOT NULL, UNIQUE (chat, sender, ts));
   CREATE INDEX IF NOT EXISTS signal_messages_chat ON signal_messages(chat, ts);
   CREATE TABLE IF NOT EXISTS signal_actions (id TEXT PRIMARY KEY, spec TEXT NOT NULL, card TEXT NOT NULL, hash TEXT NOT NULL, state TEXT NOT NULL,
                               result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS signal_actions_state ON signal_actions(state);`,
  // K5: the knowledge base's facts, each with the items and exact quotes behind it (`knowledge/facts.ts`).
  // A fact the user marked wrong stays, so the same fact is never learned again.
  `CREATE TABLE IF NOT EXISTS knowledge_facts (id INTEGER PRIMARY KEY AUTOINCREMENT, subject TEXT NOT NULL, section TEXT NOT NULL DEFAULT '', about TEXT,
                                text TEXT NOT NULL, norm TEXT NOT NULL, basis TEXT NOT NULL, state TEXT NOT NULL, relation TEXT, source TEXT NOT NULL DEFAULT 'chat', mine INTEGER NOT NULL DEFAULT 0,
                                shown INTEGER NOT NULL DEFAULT 0, first_on TEXT, last_on TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
                                UNIQUE (subject, section, norm));
   CREATE INDEX IF NOT EXISTS knowledge_facts_subject ON knowledge_facts(subject, state);
   CREATE INDEX IF NOT EXISTS knowledge_facts_about ON knowledge_facts(about);
   CREATE TABLE IF NOT EXISTS knowledge_evidence (fact_id INTEGER NOT NULL REFERENCES knowledge_facts(id), item_key TEXT NOT NULL, kind TEXT NOT NULL,
                                   quote TEXT NOT NULL, by_user INTEGER NOT NULL, origin TEXT NOT NULL, label TEXT NOT NULL, on_day TEXT, at INTEGER NOT NULL,
                                   PRIMARY KEY (fact_id, item_key));`,
  // Profiles: the people the user deals with, the addresses and numbers that name each one
  // (plain, checked: an address or digits), and when they wrote to each other (headers only,
  // never mail or message text). Facts about them live in the facts records, not here.
  `CREATE TABLE IF NOT EXISTS knowledge_people (id TEXT PRIMARY KEY, name TEXT NOT NULL, why TEXT NOT NULL, contact TEXT, contact_name TEXT, organization TEXT,
                                 contact_checked INTEGER, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, changed INTEGER NOT NULL DEFAULT 1);
   CREATE TABLE IF NOT EXISTS knowledge_person_keys (kind TEXT NOT NULL, value TEXT NOT NULL, person TEXT NOT NULL, PRIMARY KEY (kind, value));
   CREATE INDEX IF NOT EXISTS knowledge_person_keys_person ON knowledge_person_keys(person);
   CREATE TABLE IF NOT EXISTS knowledge_person_events (person TEXT NOT NULL, source TEXT NOT NULL, ref TEXT NOT NULL, at INTEGER NOT NULL, dir TEXT NOT NULL,
                                        subject TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 1, mine INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (person, source, ref));
   CREATE INDEX IF NOT EXISTS knowledge_person_events_at ON knowledge_person_events(person, at);`,
  // Mail actions: moving emails to Trash or unsubscribing, waiting for a click. The hash is what the click must match.
  `CREATE TABLE IF NOT EXISTS mail_actions (id TEXT PRIMARY KEY, spec TEXT NOT NULL, card TEXT NOT NULL, hash TEXT NOT NULL, state TEXT NOT NULL,
                                           result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS mail_actions_state ON mail_actions(state);`,
  // File dates and kinds: PDFs, Office files and pictures are read again for the date they state
  // (creation date, EXIF), and files of no known kind to find videos and audio. Descriptions stay.
  `UPDATE file_index SET facts_state = 'pending' WHERE kind IN ('pdf', 'word', 'sheet', 'image', 'other');`,
];

export interface UsageRow {
  at: number;
  role: string;
  model: string;
  ok: boolean;
  errorKind?: string | undefined;
  promptTokens?: number | undefined;
  completionTokens?: number | undefined;
  costUsd?: number | null | undefined;
  latencyMs?: number | undefined;
}

/** SQLite-backed short-term state: chat history for the UI, model turns, usage, settings. */
export class Store {
  readonly db: Database.Database;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.migrate();
  }

  private migrate(): void {
    const version = this.db.pragma('user_version', { simple: true }) as number;
    for (let v = version; v < MIGRATIONS.length; v++) {
      this.db.transaction(() => {
        this.db.exec(MIGRATIONS[v]!);
        this.db.pragma(`user_version = ${v + 1}`);
      })();
    }
  }

  // ── UI items ──

  saveItem(item: ChatItem): void {
    this.db
      .prepare('INSERT INTO items (id, json, at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json')
      .run(item.id, JSON.stringify(item), item.at);
  }

  /**
   * At startup: a tool step or reply that was still running when Astra stopped can never
   * finish, so it shows as failed (a tool) or stopped (a reply) instead of running forever.
   */
  recoverItems(): number {
    const tools = this.db
      .prepare(`UPDATE items SET json = json_set(json, '$.state', 'failed') WHERE json_extract(json, '$.kind') = 'tool' AND json_extract(json, '$.state') = 'running'`)
      .run().changes;
    const replies = this.db
      .prepare(`UPDATE items SET json = json_set(json, '$.streaming', json('false'), '$.stopped', json('true')) WHERE json_extract(json, '$.kind') = 'assistant' AND json_extract(json, '$.streaming') = 1`)
      .run().changes;
    return tools + replies;
  }

  getItem(id: string): ChatItem | null {
    const row = this.db.prepare('SELECT json FROM items WHERE id = ?').get(id) as { json: string } | undefined;
    if (!row) return null;
    const parsed = ChatItem.safeParse(JSON.parse(row.json));
    return parsed.success ? parsed.data : null;
  }

  /**
   * The chat as the screen shows it: items after the last Clear, plus mail notifications from
   * before it, which the side rail's inbox still reads (the chat hides those, see `clearedAt`).
   */
  recentItems(limit = 200): ChatItem[] {
    const from = this.clearMark('items');
    const rows = this.db
      .prepare(`SELECT json FROM items WHERE seq > ? OR json_extract(json, '$.kind') = 'notification' ORDER BY seq DESC LIMIT ?`)
      .all(from, limit) as { json: string }[];
    return rows.reverse().flatMap((r) => {
      const parsed = ChatItem.safeParse(JSON.parse(r.json));
      return parsed.success ? [parsed.data] : [];
    });
  }

  /**
   * Clear (the chat's button, /clear): the screen and the model's context start again after
   * this point. Nothing is deleted; the knowledge base still reads the chat by time.
   */
  clearChat(at: number): void {
    const max = (table: 'items' | 'turns') => (this.db.prepare(`SELECT COALESCE(MAX(seq), 0) seq FROM ${table}`).get() as { seq: number }).seq;
    this.db.transaction(() => {
      this.setSetting('chat_cleared_items', String(max('items')));
      this.setSetting('chat_cleared_turns', String(max('turns')));
      this.setSetting('chat_cleared_at', String(at));
    })();
  }

  /** When the chat was last cleared (epoch ms), or null. */
  get clearedAt(): number | null {
    const v = Number(this.getSetting('chat_cleared_at'));
    return Number.isFinite(v) && v > 0 ? v : null;
  }

  private clearMark(table: 'items' | 'turns'): number {
    const v = Number(this.getSetting(`chat_cleared_${table}`));
    return Number.isInteger(v) && v > 0 ? v : 0;
  }

  // ── Model turns ──

  saveTurn(m: ChatMessage, at: number): void {
    const toolCalls = m.role === 'assistant' && m.toolCalls?.length ? JSON.stringify(m.toolCalls) : null;
    this.db
      .prepare('INSERT INTO turns (role, content, tool_calls, tool_call_id, name, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(m.role, m.content, toolCalls, m.role === 'tool' ? m.toolCallId : null, m.role === 'tool' ? m.name : null, at);
  }

  /**
   * The last `limit` turns, trimmed so the window starts at a user message: a tool
   * result or tool-calling assistant turn without its pair would be rejected by the API.
   * Nothing from before the last Clear.
   */
  recentTurns(limit = 30): ChatMessage[] {
    const rows = this.db.prepare('SELECT * FROM turns WHERE seq > ? ORDER BY seq DESC LIMIT ?').all(this.clearMark('turns'), limit) as {
      role: string;
      content: string | null;
      tool_calls: string | null;
      tool_call_id: string | null;
      name: string | null;
    }[];
    const msgs: ChatMessage[] = rows.reverse().map((r) => {
      if (r.role === 'tool') return { role: 'tool', toolCallId: r.tool_call_id ?? '', name: r.name ?? '', content: r.content ?? '' };
      if (r.role === 'assistant') {
        const toolCalls = r.tool_calls ? (JSON.parse(r.tool_calls) as ToolCall[]) : undefined;
        return { role: 'assistant', content: r.content, ...(toolCalls ? { toolCalls } : {}) };
      }
      return { role: r.role as 'user' | 'system', content: r.content ?? '' };
    });
    const firstUser = msgs.findIndex((m) => m.role === 'user');
    return firstUser < 0 ? [] : answerEveryToolCall(msgs.slice(firstUser));
  }

  /** User messages and assistant replies with text in [from, to), oldest first. No tool calls or tool results. */
  chatTurnsBetween(from: number, to: number): { role: 'user' | 'assistant'; content: string; at: number }[] {
    return this.db
      .prepare(
        `SELECT role, content, at FROM turns
         WHERE at >= ? AND at < ? AND role IN ('user', 'assistant') AND content IS NOT NULL AND content != '' AND tool_calls IS NULL
         ORDER BY seq`,
      )
      .all(from, to) as { role: 'user' | 'assistant'; content: string; at: number }[];
  }

  // ── Usage and cost ──

  recordUsage(u: UsageRow): void {
    this.db
      .prepare(
        'INSERT INTO usage (at, role, model, ok, error_kind, prompt_tokens, completion_tokens, cost_usd, latency_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(u.at, u.role, u.model, u.ok ? 1 : 0, u.errorKind ?? null, u.promptTokens ?? null, u.completionTokens ?? null, u.costUsd ?? null, u.latencyMs ?? null);
  }

  /** Cost and call count since `since` (epoch ms). */
  usageSince(since: number): { costUsd: number; calls: number; tokens: number } {
    const r = this.db
      .prepare('SELECT COALESCE(SUM(cost_usd), 0) cost, COUNT(*) calls, COALESCE(SUM(prompt_tokens), 0) + COALESCE(SUM(completion_tokens), 0) tokens FROM usage WHERE at >= ?')
      .get(since) as { cost: number; calls: number; tokens: number };
    return { costUsd: r.cost, calls: r.calls, tokens: r.tokens };
  }

  // ── Settings ──

  getSetting(key: string): string | null {
    return (this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  close(): void {
    this.db.close();
  }
}

/** Local midnight for `now` in the given IANA timezone, as epoch ms. */
export function startOfDay(now: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(now))
    .reduce<Record<string, number>>((a, p) => (p.type === 'literal' ? a : { ...a, [p.type]: Number(p.value) }), {});
  const sinceMidnight = ((parts.hour ?? 0) * 3600 + (parts.minute ?? 0) * 60 + (parts.second ?? 0)) * 1000 + (now % 1000);
  return now - sinceMidnight;
}

/** What the model is told for a tool call whose result was never saved (Astra stopped mid-call). */
export const UNFINISHED_TOOL_RESULT = 'Error: Astra stopped before this finished, so there is no result.';

/**
 * Every assistant tool call followed by its result, as the API requires. A restart in the middle
 * of a call leaves the call without one, and every later request would be refused.
 */
export function answerEveryToolCall(msgs: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]!;
    out.push(m);
    if (m.role !== 'assistant' || !m.toolCalls?.length) continue;
    const answered = new Set<string>();
    while (msgs[i + 1]?.role === 'tool') {
      const t = msgs[++i] as Extract<ChatMessage, { role: 'tool' }>;
      answered.add(t.toolCallId);
      out.push(t);
    }
    for (const call of m.toolCalls) {
      if (!answered.has(call.id)) out.push({ role: 'tool', toolCallId: call.id, name: call.name, content: UNFINISHED_TOOL_RESULT });
    }
  }
  return out;
}
