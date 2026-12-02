/**
 * Document cards in the chat and what their Open button shows (D1). A card's id is random
 * and is the only way to fetch what is behind it, so GET /documents/<id> serves exactly the
 * files the chat has shown. The file is resolved again on every open, so a file moved
 * out of the folders, or swapped for a link, is refused then too.
 *
 * Word files are shown as a PDF that WordCraft makes, drawn by the same pdf.js viewer as
 * email attachments (S2). Excel files are sent as JSON cells and drawn as a plain table.
 */
import { randomUUID } from 'node:crypto';
import type { ChatItem } from '@aios/shared';
import type { ChatWindow } from '../apps/window.js';
import type { AuditLog } from '../audit.js';
import type { Store } from '../store.js';
import { cleanName } from '../system/controls.js';
import { colLetters } from './cells.js';
import type { DocEngine } from './engine.js';
import { APP_NAME, type OpenDocument } from './open.js';
import { type DocFile, type DocFiles, DocPathError } from './files.js';

type DocumentItem = Extract<ChatItem, { kind: 'document' }>;

/** What the viewer shows of a workbook: the first sheets, each up to this many rows and columns. */
export const VIEW_SHEETS = 10;
export const VIEW_ROWS = 200;
export const VIEW_COLS = 26;

export interface SheetView {
  sheets: { name: string; rows: string[][] }[];
  /** More sheets than were sent. */
  moreSheets: number;
  rows: number;
  cols: number;
}

export type DocumentFile = { kind: 'pdf'; bytes: Buffer } | { kind: 'sheet'; view: SheetView } | { error: string };

export interface DocumentFilesOptions {
  store: Store;
  files: Pick<DocFiles, 'resolve'>;
  engine: Pick<DocEngine, 'wordPdf' | 'sheetNames' | 'sheetRange'>;
  audit: AuditLog;
  post: (item: ChatItem) => void;
  /** F3: viewer cards that live inside another card (a file search's results), by id. */
  innerItem?: (id: string) => ChatItem | null;
  /** D3: what the Edit button needs. Without it, Edit clicks are ignored (and audited). */
  edit?: {
    open: OpenDocument;
    /** S7: apps open away from the chat's screen or workspace. */
    window: Pick<ChatWindow, 'appStarting' | 'appFailed'>;
    /** 'note' passes above the message box (Agent.notice); the others stay in the chat. */
    notice: (level: 'note' | 'info' | 'warning', text: string) => void;
  };
  clock?: () => number;
}

/** Without the empty cells after the last value in each row, and the empty rows at the end. */
export function trimEmpty(rows: string[][]): string[][] {
  const out = rows.map((r) => {
    let n = r.length;
    while (n > 0 && !r[n - 1]!.trim()) n--;
    return r.slice(0, n);
  });
  while (out.length && !out.at(-1)!.length) out.pop();
  return out;
}

export class DocumentFiles {
  private readonly clock: () => number;

  constructor(private readonly o: DocumentFilesOptions) {
    this.clock = o.clock ?? Date.now;
  }

  /** Post a card with an Open button. Reads nothing; the file is read when opened. */
  show(file: DocFile): DocumentItem {
    const item: DocumentItem = { kind: 'document', id: `doc-${randomUUID()}`, name: cleanName(file.name) || 'document', fileKind: file.kind, path: file.path, at: this.clock() };
    this.o.post(item);
    return item;
  }

  /** What is behind a card. Null when there is no such card. */
  async file(itemId: string, signal?: AbortSignal): Promise<DocumentFile | null> {
    const item = this.o.store.getItem(itemId) ?? this.o.innerItem?.(itemId) ?? null;
    if (!item || item.kind !== 'document') return null;
    const log = (entry: Record<string, unknown>) => this.o.audit.append({ kind: 'docs', event: 'document_opened', itemId, path: item.path, ...entry });
    let file: DocFile;
    try {
      file = await this.o.files.resolve(item.path);
    } catch (err) {
      const why = err instanceof DocPathError ? err.message : "the file couldn't be found";
      log({ ok: false, error: why });
      return { error: `This file can't be opened now: ${why}.` };
    }
    if (file.kind !== item.fileKind) {
      log({ ok: false, error: 'kind changed' });
      return { error: "This file can't be opened now." };
    }
    try {
      if (file.kind === 'word') {
        const bytes = await this.o.engine.wordPdf(file.path, signal);
        if (!bytes.subarray(0, 1024).includes('%PDF-')) throw new Error('WordCraft did not make a PDF');
        log({ ok: true, fileKind: 'word', bytes: file.bytes, pdfBytes: bytes.length });
        return { kind: 'pdf', bytes };
      }
      const names = await this.o.engine.sheetNames(file.path, signal);
      const range = `A1:${colLetters(VIEW_COLS)}${VIEW_ROWS}`;
      const sheets: SheetView['sheets'] = [];
      for (const name of names.length ? names.slice(0, VIEW_SHEETS) : ['']) {
        const grid = await this.o.engine.sheetRange(file.path, { range, sheet: name || undefined, signal });
        sheets.push({ name: cleanName(name) || 'Sheet', rows: trimEmpty(grid.rows.slice(0, VIEW_ROWS).map((r) => r.slice(0, VIEW_COLS))) });
      }
      log({ ok: true, fileKind: 'sheet', bytes: file.bytes, sheets: sheets.length });
      return { kind: 'sheet', view: { sheets, moreSheets: Math.max(0, names.length - VIEW_SHEETS), rows: VIEW_ROWS, cols: VIEW_COLS } };
    } catch (err) {
      log({ ok: false, error: (err as Error).message });
      return { error: `I couldn't show it: ${(err as Error).message}.` };
    }
  }

  /**
   * D3: the Edit click. Opens the file behind a document card in its app. The card id is all the
   * click carries; the path comes from the stored card and is resolved again, so a file moved out
   * of the folders, swapped for a link or changed to another kind is refused.
   */
  async edit(itemId: string): Promise<void> {
    const audit = (entry: Record<string, unknown>) => this.o.audit.append({ kind: 'tool', tool: 'doc_open_app', tier: 'device', via: 'click', itemId, ...entry });
    const item = this.o.store.getItem(itemId) ?? this.o.innerItem?.(itemId) ?? null;
    if (!item || item.kind !== 'document') return void audit({ decision: 'denied', reason: 'not a document card' });
    const ed = this.o.edit;
    if (!ed) return void audit({ decision: 'denied', reason: 'editing is off', path: item.path });
    let file: DocFile;
    try {
      file = await this.o.files.resolve(item.path);
    } catch (err) {
      const why = err instanceof DocPathError ? err.message : "the file couldn't be found";
      audit({ decision: 'denied', reason: why, path: item.path });
      return ed.notice('warning', `I can't open ${item.name} for editing now: ${why}.`);
    }
    if (file.kind !== item.fileKind) {
      audit({ decision: 'denied', reason: 'kind changed', path: item.path });
      return ed.notice('warning', `I can't open ${item.name} for editing now.`);
    }
    const app = APP_NAME[file.kind];
    audit({ decision: 'approved', path: file.path, app });
    const at = await ed.window.appStarting(app);
    try {
      await ed.open(file.kind, file.path);
    } catch (err) {
      await ed.window.appFailed(app);
      return ed.notice('warning', `${app} didn't start: ${(err as Error).message.slice(0, 200)}`);
    }
    const where = at && 'screen' in at ? ` on screen ${at.screen}` : at ? ` on workspace ${at.workspace}` : '';
    ed.notice('note', `Opened ${item.name} in ${app}${where}. Save it there; Open here shows the saved version.`);
  }
}
