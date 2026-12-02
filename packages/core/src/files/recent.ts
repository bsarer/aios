/**
 * The files the chat found lately, kept by code so a follow-up ("yes", "open it", "the other
 * two", "the second one") means the same files. A file exchange is hidden from the model on
 * the next turn, because file names and text come from anywhere; without this, the model only
 * knew that it had read "a document" and searched again in its own words.
 *
 * Only paths that files_search or files_list found inside the allowed folders are kept, in the
 * order they were given, in memory only; file_results resolves each one again before use.
 */
import { createHash } from 'node:crypto';

export interface FileResultSet {
  /** What found them: a search of the index, or a listing by name. */
  source: 'search' | 'list';
  at: number;
  paths: string[];
  /** How many of them (from the first) were on the results card; 0 for none. */
  onCard: number;
  /** path → an earlier path in this set with the same bytes. */
  copies: Map<string, string>;
}

const KEEP_SETS = 5;
export const KEEP_PATHS = 50;

export class RecentFileResults {
  private sets: FileResultSet[] = [];

  add(set: Omit<FileResultSet, 'paths'> & { paths: readonly string[] }): void {
    if (!set.paths.length) return;
    this.sets.unshift({ ...set, paths: set.paths.slice(0, KEEP_PATHS) });
    this.sets.length = Math.min(this.sets.length, KEEP_SETS);
  }

  /** The latest set (n = 1) or one before it. */
  get(n = 1): FileResultSet | undefined {
    return this.sets[n - 1];
  }

  get size(): number {
    return this.sets.length;
  }

  clear(): void {
    this.sets = [];
  }
}

const MAX_HASH_BYTES = 64 * 1024 * 1024;

/**
 * Which files are copies of an earlier one: same size, then the same SHA-256 of their bytes.
 * `read` resolves the file again inside the allowed folders (null when it can't be read).
 */
export async function findCopies(files: readonly { path: string; bytes: number }[], read: (path: string) => Promise<Buffer | null>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const bySize = new Map<number, { path: string }[]>();
  for (const f of files) {
    if (f.bytes <= 0 || f.bytes > MAX_HASH_BYTES) continue;
    bySize.set(f.bytes, [...(bySize.get(f.bytes) ?? []), f]);
  }
  for (const group of bySize.values()) {
    if (group.length < 2) continue;
    const seen = new Map<string, string>();
    for (const f of group) {
      const bytes = await read(f.path).catch(() => null);
      if (!bytes) continue;
      const h = createHash('sha256').update(bytes).digest('hex');
      const first = seen.get(h);
      if (first) out.set(f.path, first);
      else seen.set(h, f.path);
    }
  }
  return out;
}
