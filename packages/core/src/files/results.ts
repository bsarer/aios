/**
 * The results card of a file search (F3): the best three files, each with its folder, a "why it
 * matched" line made by code, and an Open button that shows the file in the chat's viewer, the
 * same way as file_show's card. The rows' paths were resolved by the index; every Open resolves
 * the file again inside the allowed folders (AttachmentFiles / DocumentFiles).
 *
 * Names and snippets come from files anyone can send: the UI shows them as plain text only.
 */
import { randomUUID } from 'node:crypto';
import type { ChatItem } from '@aios/shared';
import type { Store } from '../store.js';
import { nameText } from '../untrusted.js';
import type { IndexedFile } from './catalog.js';
import { type RankedFiles, whyMatched } from './meaning.js';

export type FileResultsItem = Extract<ChatItem, { kind: 'file_results' }>;
type Row = FileResultsItem['files'][number];

export const RESULTS_ON_CARD = 3;
/** When several files are named like what was asked, the card shows all of them, up to this. */
export const MAX_ON_CARD = 5;
const SNIPPET_CHARS = 160;
const ROW_ID = /^(fr-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-([0-9])$/;

/** Plain one-line text for the card: no control characters, collapsed spaces, cut short. */
function line(s: string, n: number): string {
  const t = s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/** How a row opens: PDFs, text and pictures in the attachment viewer, Word and Excel in the document viewer. */
function opener(f: IndexedFile, documents: boolean): Row['open'] {
  if (f.kind === 'pdf' || f.kind === 'text' || f.kind === 'image') return 'attachment';
  if ((f.kind === 'word' || f.kind === 'sheet') && documents) return 'document';
  return undefined;
}

/** How many of the ranked files go on the card: 3, or every file named like the words (up to 5). */
export function onCard(ranked: Pick<RankedFiles, 'files' | 'hits'>): number {
  const named = ranked.files.findIndex((f) => !ranked.hits.get(f.path)?.title);
  const leading = named === -1 ? ranked.files.length : named;
  return Math.min(ranked.files.length, Math.max(RESULTS_ON_CARD, Math.min(leading, MAX_ON_CARD)));
}

export function resultsCard(ranked: RankedFiles, o: { documents: boolean; now: number; copies?: ReadonlyMap<string, string> | undefined }): FileResultsItem {
  return filesCard(ranked.files.slice(0, onCard(ranked)), (f) => whyMatched(f.path, ranked), o);
}

/**
 * A results card for these files, in this order. `copies` maps a file's path to an earlier
 * file's path with the same bytes, so a copy says which row it repeats.
 */
export function filesCard(
  list: IndexedFile[],
  why: (f: IndexedFile) => { why: string; snippet?: string | undefined },
  o: { documents: boolean; now: number; copies?: ReadonlyMap<string, string> | undefined },
): FileResultsItem {
  const id = `fr-${randomUUID()}`;
  const shown = list.slice(0, MAX_ON_CARD);
  const files: Row[] = shown.map((f, n) => {
    const { why: w, snippet } = why(f);
    const open = opener(f, o.documents);
    const twin = o.copies?.get(f.path);
    const sameAs = twin ? shown.findIndex((x) => x.path === twin) : -1;
    return {
      id: `${id}-${n}`,
      name: line(f.name, 200) || 'file',
      folder: line(f.folder, 300),
      fileKind: f.kind === 'folder' || f.kind === 'video' || f.kind === 'audio' ? 'other' : f.kind,
      why: w,
      ...(snippet ? { snippet: line(snippet, SNIPPET_CHARS) } : {}),
      ...(sameAs >= 0 && sameAs < n ? { sameAs: sameAs + 1 } : {}),
      ...(open ? { open } : {}),
      path: f.path,
    };
  });
  return { kind: 'file_results', id, files, at: o.now };
}

/**
 * The viewer card behind one row's Open button, for /attachments and /documents: an attachment
 * or document item that exists only inside the results card. Null for anything else.
 */
export function resultRowItem(store: Pick<Store, 'getItem'>, rowId: string): ChatItem | null {
  const m = ROW_ID.exec(rowId);
  if (!m) return null;
  const card = store.getItem(m[1]!);
  if (!card || card.kind !== 'file_results') return null;
  const row = card.files.find((r) => r.id === rowId);
  if (!row?.open) return null;
  if (row.open === 'attachment' && (row.fileKind === 'pdf' || row.fileKind === 'text' || row.fileKind === 'image')) {
    return { kind: 'attachment', id: row.id, name: row.name, fileKind: row.fileKind, path: row.path, at: card.at };
  }
  if (row.open === 'document' && (row.fileKind === 'word' || row.fileKind === 'sheet')) {
    return { kind: 'document', id: row.id, name: row.name, fileKind: row.fileKind, path: row.path, at: card.at };
  }
  return null;
}

/** For the model: which files are on the card, named as plain text, and which are copies. */
export function cardNote(card: FileResultsItem): string {
  if (!card.files.length) return '';
  const copies = card.files.flatMap((r, n) => (r.sameAs ? [`${n + 1} is a copy of ${r.sameAs}`] : []));
  const same = copies.length ? ` Same contents: ${copies.join(', ')} (one file in several places).` : '';
  return ` A card with ${card.files.length === 1 ? 'the best one' : `these ${card.files.length}, numbered`} (${card.files.map((r, n) => `${n + 1}. ${nameText(r.name)}`).join(', ')}) and their Open buttons is in the chat: don't list them again, say in a line or two which fits best and why.${same}`;
}
