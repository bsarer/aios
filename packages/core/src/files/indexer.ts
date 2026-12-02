/**
 * Keeps the file index current (F2). A scan walks the allowed folders (no links followed,
 * hidden files skipped, a limit on how many files) comparing size and modification time
 * with the index; it runs at start, a few seconds after the folders change (fs.watch), after
 * the chat's own file changes, every half hour, and on /reindex. Then one file at a time,
 * newest first, its facts are read and, while today's summary allowance and the daily cost
 * cap last, the no-tools worker describes it. F3: each file's text goes into the full-text
 * index, and the local embedding model (when set) gives each file one meaning vector.
 */
import { type FSWatcher, watch } from 'node:fs';
import { lstat, opendir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { ModelRole } from '@aios/shared';
import type { AuditLog } from '../audit.js';
import { ModelError } from '../model.js';
import { type Store, startOfDay } from '../store.js';
import type { CatalogStats, FileCatalog, IndexedFile, SeenFile } from './catalog.js';
import type { FactReader, FileReading } from './facts.js';
import type { FileRoots, FileKind } from './roots.js';
import { describePicture, type SummaryModel, summarizeFile } from './summarizer.js';
import { type Embedder, vectorText } from './meaning.js';

const SCAN_DEPTH = 10;
const RESCAN_MS = 30 * 60_000;
const DEBOUNCE_MS = 3000;
const BATCH = 20;
const MAX_SUMMARY_ATTEMPTS = 3;
/** After the model refuses (paused, cost cap, no key), wait this long before asking again. */
const MODEL_BACKOFF_MS = 30 * 60_000;
/** Larger pictures are not sent to the vision model. */
const MAX_PICTURE_BYTES = 20 * 1024 * 1024;
/** Model errors that are not the file's fault: wait and try again, without counting. */
const NOT_THE_FILE = ['paused', 'cost_cap', 'key_missing', 'auth', 'credits', 'forbidden', 'rate_limited', 'timeout', 'unavailable', 'network', 'aborted', 'not_configured'];
const SHORT_WAIT = ['rate_limited', 'timeout', 'unavailable', 'network'];

const EXT_KIND: Record<string, FileKind> = {
  '.pdf': 'pdf',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.mp4': 'video',
  '.m4v': 'video',
  '.mov': 'video',
  '.mkv': 'video',
  '.webm': 'video',
  '.avi': 'video',
  '.mp3': 'audio',
  '.m4a': 'audio',
  '.flac': 'audio',
  '.wav': 'audio',
  '.ogg': 'audio',
  '.opus': 'audio',
  '.docx': 'word',
  '.xlsx': 'sheet',
  '.txt': 'text',
  '.md': 'text',
  '.csv': 'text',
  '.log': 'text',
  '.json': 'text',
};

/** A first guess from the name; the facts step replaces it with what the bytes say. */
export function kindByName(name: string): FileKind {
  const dot = name.lastIndexOf('.');
  return (dot > 0 && EXT_KIND[name.slice(dot).toLowerCase()]) || 'other';
}

export interface FileIndexerOptions {
  roots: Pick<FileRoots, 'realRoots' | 'display'>;
  catalog: FileCatalog;
  facts: Pick<FactReader, 'read'>;
  /** The summary worker's model; without it, files get facts only. */
  model?: SummaryModel | undefined;
  /** L1: 'local' when file summaries run on the local model. Default 'triage'. */
  summaryRole?: ModelRole | undefined;
  store: Store;
  audit: AuditLog;
  timeZone: string;
  summariesPerDay: number;
  maxFiles: number;
  /**
   * Pictures described by `model` on `role` ([files] pictures: the cloud photo model on the photo
   * client's triage role, or the local vision model); without it, pictures get facts and dates
   * only. At most `perDay` a day, apart from summariesPerDay.
   */
  pictures?: { describer: SummaryModel; model: string; role: 'local' | 'triage'; perDay: number } | undefined;
  /** F3: the local embedding model; without it, files get no meaning vectors. */
  embedder?: Embedder | undefined;
  /** Watch the folders for changes (off in tests). */
  watch?: boolean;
  clock?: () => number;
}

export interface IndexStatus extends CatalogStats {
  scanning: boolean;
  summariesToday: number;
  summariesPerDay: number;
  truncated: boolean;
  /** F3: whether search by meaning is on. */
  meaning: boolean;
  /** Whether pictures are described, and how many today. */
  pictures: boolean;
  picturesToday: number;
  picturesPerDay: number;
}

export class FileIndexer {
  private readonly clock: () => number;
  private watchers: FSWatcher[] = [];
  private timer: NodeJS.Timeout | undefined;
  private interval: NodeJS.Timeout | undefined;
  private scanning: Promise<void> | null = null;
  private rescan = false;
  private working: Promise<void> | null = null;
  private modelBlockedUntil = 0;
  private embedBlockedUntil = 0;
  private pictureBlockedUntil = 0;
  private truncated = false;
  private lastScan = 0;
  private stopped = false;

  constructor(private readonly o: FileIndexerOptions) {
    this.clock = o.clock ?? Date.now;
  }

  async start(): Promise<void> {
    // Pictures skipped before photos were described (or with another model) get a try with this one.
    if (this.o.pictures && this.o.store.getSetting('file_pictures_model') !== this.o.pictures.model) {
      const n = this.o.catalog.retrySkippedPictures();
      this.o.store.setSetting('file_pictures_model', this.o.pictures.model);
      if (n) this.o.audit.append({ kind: 'files', event: 'pictures_queued', files: n });
    }
    if (this.o.embedder) {
      const stale = this.o.catalog.useEmbeddingModel(this.o.embedder.model);
      if (stale) this.o.audit.append({ kind: 'files', event: 'vectors_reset', files: stale });
    }
    await this.scan();
    if (this.o.watch !== false) {
      for (const root of await this.o.roots.realRoots()) {
        try {
          const w = watch(root, { recursive: true, persistent: false }, () => this.soon());
          w.on('error', () => w.close());
          this.watchers.push(w);
        } catch {
          // No recursive watching here: the half-hourly scan still catches up.
        }
      }
    }
    this.interval = setInterval(() => void this.scan(), RESCAN_MS);
    this.interval.unref();
  }

  stop(): void {
    this.stopped = true;
    for (const w of this.watchers) w.close();
    this.watchers = [];
    clearTimeout(this.timer);
    clearInterval(this.interval);
  }

  /** A scan a few seconds from now; changes in a burst share one. */
  soon(): void {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.scan(), DEBOUNCE_MS);
    this.timer.unref();
  }

  /** The chat renamed a file: keep what is known about it (tags included) under the new name. */
  async renamed(from: string, to: string): Promise<void> {
    const st = await lstat(to).catch(() => null);
    if (st?.isFile()) this.o.catalog.move(from, this.seenFile(to, st), this.clock());
    this.soon();
  }

  private seenFile(path: string, st: { size: number; mtimeMs: number; birthtimeMs: number; atimeMs?: number }): SeenFile {
    const name = basename(path);
    return { path, name, folder: this.o.roots.display(dirname(path)), kind: kindByName(name), bytes: st.size, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs, atimeMs: st.atimeMs };
  }

  /** Walks the folders; concurrent calls share a scan and one more follows if asked meanwhile. */
  scan(): Promise<void> {
    if (this.scanning) {
      this.rescan = true;
      return this.scanning;
    }
    // .finally() runs after the assignment even when the work finishes at once.
    const p = this.scanLoop().finally(() => {
      if (this.scanning === p) this.scanning = null;
      void this.work();
    });
    this.scanning = p;
    return p;
  }

  private async scanLoop(): Promise<void> {
    do {
      this.rescan = false;
      await this.scanOnce();
    } while (this.rescan && !this.stopped);
  }

  private async scanOnce(): Promise<void> {
    // Each scan's mark is later than the last one's, even within one millisecond.
    const started = (this.lastScan = Math.max(this.clock(), this.lastScan + 1));
    const t0 = Date.now();
    const c = { files: 0, new: 0, changed: 0, moved: 0, gone: 0 };
    const fresh: SeenFile[] = [];
    let truncated = false;
    const walk = async (dir: string, depth: number): Promise<void> => {
      const handle = await opendir(dir).catch(() => null);
      if (!handle) return;
      for await (const e of handle) {
        if (this.stopped) return;
        if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (depth < SCAN_DEPTH) await walk(p, depth + 1);
          continue;
        }
        if (!e.isFile()) continue;
        if (c.files >= this.o.maxFiles) {
          truncated = true;
          return;
        }
        const st = await lstat(p).catch(() => null);
        if (!st?.isFile()) continue;
        c.files++;
        const f = this.seenFile(p, st);
        const how = this.o.catalog.seen(f, started);
        if (how === 'new') {
          c.new++;
          fresh.push(f);
        } else if (how === 'changed') c.changed++;
      }
    };
    const roots = await this.o.roots.realRoots();
    for (const r of roots) await walk(r, 1);
    if (this.stopped) return;
    // A file that vanished while one of the same size and time appeared was moved outside the chat.
    // With the file limit reached, unseen rows may just be beyond it: they stay.
    if (!truncated) {
      for (const u of this.o.catalog.unseen(started)) {
        const twins = fresh.filter((f) => f.bytes === u.bytes && f.mtimeMs === u.mtimeMs);
        if (twins.length === 1 && this.o.catalog.adopt(u.path, twins[0]!.path)) {
          c.moved++;
          fresh.splice(fresh.indexOf(twins[0]!), 1);
        }
      }
      c.gone = this.o.catalog.dropUnseen(started).length;
    }
    this.truncated = truncated;
    if (c.new || c.changed || c.moved || c.gone || truncated) this.o.audit.append({ kind: 'files', event: 'indexed', ...c, truncated, ms: Date.now() - t0 });
  }

  private summariesToday(): { key: string; n: number } {
    const key = `file_summaries:${startOfDay(this.clock(), this.o.timeZone)}`;
    return { key, n: Number(this.o.store.getSetting(key) ?? 0) };
  }

  private picturesToday(): { key: string; n: number } {
    const key = `file_pictures:${startOfDay(this.clock(), this.o.timeZone)}`;
    return { key, n: Number(this.o.store.getSetting(key) ?? 0) };
  }

  private mayDescribe(): boolean {
    return !!this.o.model && this.clock() >= this.modelBlockedUntil && this.summariesToday().n < this.o.summariesPerDay;
  }

  private mayDescribePictures(): boolean {
    return !!this.o.pictures && this.clock() >= this.pictureBlockedUntil && this.picturesToday().n < this.o.pictures.perDay;
  }

  /** Reads facts and writes summaries until nothing is left that may be done now. */
  work(): Promise<void> {
    if (this.working) return this.working;
    const p = this.workLoop().finally(() => {
      if (this.working === p) this.working = null;
    });
    this.working = p;
    return p;
  }

  private mayEmbed(): boolean {
    return !!this.o.embedder && this.clock() >= this.embedBlockedUntil;
  }

  private async workLoop(): Promise<void> {
    while (!this.stopped) {
      const batch = [...this.o.catalog.needingFacts(BATCH), ...this.o.catalog.needingSummary(BATCH, { pictures: this.mayDescribePictures(), others: this.mayDescribe() })];
      if (!batch.length) {
        // F3: meaning vectors once facts and today's descriptions are done.
        if (this.mayEmbed() && (await this.embedBatch())) continue;
        return;
      }
      for (const f of batch) {
        if (this.stopped) return;
        await this.one(f);
      }
    }
  }

  /** F3: one call's worth of files to vectors. False when there was nothing to do or it must wait. */
  private async embedBatch(): Promise<boolean> {
    const e = this.o.embedder!;
    const files = this.o.catalog.needingVector(e.batchSize);
    if (!files.length) return false;
    const texts = files.map((f) => vectorText(f, this.o.roots.display(f.path), this.o.catalog.body(f.path, 1500)));
    const t0 = Date.now();
    try {
      const vecs = await e.embed(texts);
      files.forEach((f, n) => this.o.catalog.setVector(f, e.model, vecs[n]!));
      this.o.audit.append({ kind: 'files', event: 'embedded', files: files.length, ms: Date.now() - t0 });
      return true;
    } catch (err) {
      if (err instanceof ModelError && err.kind === 'malformed_output' && files.length === 1) {
        this.o.catalog.setVector(files[0]!, e.model, null);
        return true;
      }
      if (err instanceof ModelError && err.kind === 'malformed_output') {
        // One file at a time, so one bad answer doesn't hold up the rest.
        for (const f of files) {
          const one = await e.embed([texts[files.indexOf(f)]!]).catch(() => null);
          this.o.catalog.setVector(f, e.model, one?.[0] ?? null);
        }
        return true;
      }
      // Ollama off, paused or slow: try again later, nothing counted against the files.
      this.embedBlockedUntil = this.clock() + (err instanceof ModelError && err.kind === 'paused' ? MODEL_BACKOFF_MS : 5 * 60_000);
      this.o.audit.append({ kind: 'files', event: 'embed_failed', error: (err as Error).message.slice(0, 200) });
      return false;
    }
  }

  private async one(f: IndexedFile): Promise<void> {
    let reading: FileReading;
    try {
      reading = await this.o.facts.read(f);
    } catch (err) {
      this.o.catalog.setFacts(f, f.kind, null, 'failed');
      this.o.catalog.setSummary(f, null, 'skipped');
      this.o.audit.append({ kind: 'files', event: 'facts_failed', path: f.path, error: (err as Error).message.slice(0, 200) });
      return;
    }
    this.o.catalog.setFacts(f, reading.kind, reading.facts, 'done', reading.text);
    const current = this.o.catalog.get(f.path);
    if (!current || current.summary) return;
    if (reading.kind === 'image' && this.o.pictures) {
      await this.onePicture(f, reading);
      return;
    }
    if (!reading.excerpt) {
      this.o.catalog.setSummary(f, null, 'skipped');
      return;
    }
    if (!this.mayDescribe()) return;
    const excerpt = reading.excerpt;
    await this.describe(f, 'model', () => summarizeFile(this.o.model!, { display: this.o.roots.display(f.path), kind: reading.kind, facts: reading.facts, excerpt }, this.o.summaryRole));
  }

  /** A picture to the local vision model: PNG and JPEG only, up to MAX_PICTURE_BYTES, read again as it is now. */
  private async onePicture(f: IndexedFile, reading: FileReading): Promise<void> {
    const bytes = f.bytes <= MAX_PICTURE_BYTES ? await readFile(f.path).catch(() => null) : null;
    const mediaType = bytes && bytes.length === f.bytes ? (bytes.readUInt32BE(0) === 0x89504e47 ? 'image/png' : bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : null) : null;
    if (!bytes || !mediaType) {
      this.o.catalog.setSummary(f, null, 'skipped');
      return;
    }
    if (!this.mayDescribePictures()) return;
    const p = this.o.pictures!;
    await this.describe(f, 'pictures', () => describePicture(p.describer, { display: this.o.roots.display(f.path), kind: 'image', facts: reading.facts }, { mediaType, base64: bytes.toString('base64') }, p.role));
  }

  /** One description within today's allowance; a model that can't answer now blocks only its own kind. */
  private async describe(f: IndexedFile, which: 'model' | 'pictures', call: () => Promise<{ summary: string; keywords: string[] }>): Promise<void> {
    const day = which === 'pictures' ? this.picturesToday() : this.summariesToday();
    this.o.store.setSetting(day.key, String(day.n + 1));
    try {
      const s = await call();
      this.o.catalog.setSummary(f, s, 'done');
      this.o.audit.append({ kind: 'files', event: 'summarized', path: f.path, keywords: s.keywords.length, ...(which === 'pictures' ? { picture: true } : {}) });
    } catch (err) {
      if (err instanceof ModelError && NOT_THE_FILE.includes(err.kind)) {
        // Not the file's fault: try it again later, without counting it.
        this.o.store.setSetting(day.key, String(day.n));
        const until = this.clock() + (SHORT_WAIT.includes(err.kind) ? 60_000 : MODEL_BACKOFF_MS);
        if (which === 'pictures') this.pictureBlockedUntil = until;
        else this.modelBlockedUntil = until;
        return;
      }
      const giveUp = this.o.catalog.attempts(f.path) + 1 >= MAX_SUMMARY_ATTEMPTS;
      this.o.catalog.setSummary(f, null, giveUp ? 'failed' : 'pending');
      this.o.audit.append({ kind: 'files', event: 'summary_failed', path: f.path, error: (err as Error).message.slice(0, 200) });
    }
  }

  /** /reindex: facts again for every file, failed summaries retried, then a full scan. */
  async reindex(): Promise<void> {
    this.o.catalog.resetForReindex();
    this.modelBlockedUntil = 0;
    this.embedBlockedUntil = 0;
    this.pictureBlockedUntil = 0;
    await this.scan();
  }

  status(): IndexStatus {
    return { ...this.o.catalog.stats(), scanning: !!this.scanning || !!this.working, summariesToday: this.summariesToday().n, summariesPerDay: this.o.summariesPerDay, truncated: this.truncated, meaning: !!this.o.embedder, pictures: !!this.o.pictures, picturesToday: this.picturesToday().n, picturesPerDay: this.o.pictures?.perDay ?? 0 };
  }
}

/** One line for /reindex. */
export function indexStatusText(s: IndexStatus): string {
  const read = s.files - s.factsPending;
  return [
    `${s.files} file${s.files === 1 ? '' : 's'} in the index, ${read} read${s.factsPending ? `, ${s.factsPending} still to read` : ''}.`,
    `${s.summarized} described${s.summaryPending ? `, ${s.summaryPending} waiting` : ''}; ${s.summariesToday} of ${s.summariesPerDay} descriptions used today.`,
    s.pictures ? `${s.picturesToday} of ${s.picturesPerDay} photo descriptions used today.` : '',
    s.meaning ? `${s.embedded} searchable by meaning${s.vectorPending ? `, ${s.vectorPending} waiting` : ''}.` : '',
    s.truncated ? 'The folders hold more files than [files] maxIndexedFiles; the rest are left out.' : '',
  ]
    .filter(Boolean)
    .join(' ');
}
