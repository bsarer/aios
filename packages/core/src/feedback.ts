/**
 * /feedback: the user's own improvement ideas, typed in the chat and kept for building the backlog.
 * Each idea is one JSON line `{"at": ISO time, "text": ...}` in `feedback.jsonl` in the config
 * folder (so `astra backup` keeps it), readable in any editor or with `jq`. Only Shell calls `add`,
 * for /feedback typed in the chat: there is no tool for it, so neither the model nor text from an
 * email, invite or document can add one, and the ideas never reach the model. `remove` is the
 * same: only the user's typed /feedback remove <n> reaches it.
 *
 * Pictures: the Feedback card posts a pasted picture to /feedback-image, which only holds it in
 * memory (`hold`, checked by its bytes). The card's /feedback line ends with `[pictures: <id>…]`;
 * only `add`, from that typed-like command, writes held pictures to `feedback-images/` under names
 * code makes, and records them on the idea's line. `remove` deletes them with the idea. The card's
 * list reads them back through `image`, from the chat page only; they never reach the model.
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { type WallpaperMime, checkWallpaperBytes } from './wallpaper.js';

export const FEEDBACK_MAX_CHARS = 4000;
/** Pictures pasted into the Feedback card: at most this many per idea. */
export const FEEDBACK_MAX_IMAGES = 3;
/** A pasted picture waits this long in memory for its idea's /feedback before it is dropped. */
export const FEEDBACK_HOLD_MS = 10 * 60_000;
/** At most this many pictures wait in memory at once; the oldest is dropped first. */
const MAX_HELD = 12;
/** The folder beside feedback.jsonl that keeps the pictures. */
export const FEEDBACK_IMAGES_DIR = 'feedback-images';

const EXT: Record<WallpaperMime, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const MIME: Record<string, WallpaperMime> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
/** A held picture's id: what the card puts in its /feedback line. */
const HELD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A saved picture's file name, made by code: the held id and the type's extension. */
export const FEEDBACK_IMAGE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif)$/;
/**
 * The marker the Feedback card adds after the words: `[pictures: <id> <id>]`. Only ids of pictures
 * held in memory mean anything, so typing one by hand saves nothing new.
 */
const PICTURES = /\s*\[pictures?:((?:\s+[0-9a-f-]{36}){1,8})\s*\]\s*$/i;

const Entry = z.object({ at: z.string(), text: z.string(), images: z.array(z.string().regex(FEEDBACK_IMAGE_NAME)).max(FEEDBACK_MAX_IMAGES).optional() });
export type FeedbackEntry = z.infer<typeof Entry>;

/** The text of an idea and the held picture ids at its end, if the card added any. */
export function splitPictures(text: string): { text: string; ids: string[] } {
  const m = PICTURES.exec(text);
  if (!m?.[1]) return { text, ids: [] };
  return { text: text.slice(0, m.index), ids: [...new Set(m[1].trim().split(/\s+/))] };
}

export class FeedbackLog {
  private held = new Map<string, { bytes: Uint8Array; type: WallpaperMime; at: number }>();

  constructor(readonly path: string) {}

  /** Where the pictures are kept: `feedback-images/` beside feedback.jsonl. */
  get imagesDir(): string {
    return join(dirname(this.path), FEEDBACK_IMAGES_DIR);
  }

  /**
   * Keeps a pasted picture in memory until its idea is saved, checked by its bytes (PNG, JPEG, WebP
   * or GIF, at most 15 MB, never SVG). Nothing is written: only the user's /feedback saves it.
   */
  hold(bytes: Uint8Array, now: Date): { id: string } | { error: string } {
    const c = checkWallpaperBytes(bytes);
    if (!c.ok) return { error: c.error };
    this.expire(now.getTime());
    while (this.held.size >= MAX_HELD) {
      const oldest = this.held.keys().next().value;
      if (oldest === undefined) break;
      this.held.delete(oldest);
    }
    const id = randomUUID();
    this.held.set(id, { bytes: new Uint8Array(bytes), type: c.type, at: now.getTime() });
    return { id };
  }

  /** Appends one idea, with the held pictures its text names. Returns the entry, or an error line for the chat. */
  add(text: string, now: Date): FeedbackEntry | { error: string } {
    const split = splitPictures(text.trim());
    const t = split.text.trim();
    if (!t) return { error: 'Nothing to save. Type your idea after /feedback.' };
    if (t.length > FEEDBACK_MAX_CHARS) return { error: `That is ${t.length} characters; keep one idea under ${FEEDBACK_MAX_CHARS}.` };
    if (split.ids.length > FEEDBACK_MAX_IMAGES) return { error: `Keep it to ${FEEDBACK_MAX_IMAGES} pictures for one idea.` };
    this.expire(now.getTime());
    const pics = split.ids.map((id) => (HELD_ID.test(id) ? this.held.get(id) : undefined));
    if (pics.some((p) => !p)) return { error: 'A picture for that idea is no longer here (they wait 10 minutes). Paste it again and save.' };
    mkdirSync(dirname(this.path), { recursive: true });
    const images: string[] = [];
    if (split.ids.length) {
      mkdirSync(this.imagesDir, { recursive: true, mode: 0o700 });
      split.ids.forEach((id, i) => {
        const p = pics[i];
        if (!p) return;
        const name = `${id}.${EXT[p.type]}`;
        // 'wx': never replace a file that is already there.
        writeFileSync(join(this.imagesDir, name), p.bytes, { mode: 0o600, flag: 'wx' });
        images.push(name);
        this.held.delete(id);
      });
    }
    const entry: FeedbackEntry = { at: now.toISOString(), text: t, ...(images.length ? { images } : {}) };
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    return entry;
  }

  /**
   * A saved picture for the Feedback card's list, by the file name code gave it. Only a regular
   * file (never a link) in the pictures folder, checked by its bytes again.
   */
  image(name: string): { bytes: Uint8Array; type: WallpaperMime } | null {
    const m = FEEDBACK_IMAGE_NAME.exec(name);
    if (!m?.[1]) return null;
    const p = join(this.imagesDir, name);
    try {
      if (!lstatSync(p).isFile()) return null;
      const bytes = new Uint8Array(readFileSync(p));
      const c = checkWallpaperBytes(bytes);
      if (!c.ok || c.type !== MIME[m[1]]) return null;
      return { bytes, type: c.type };
    } catch {
      return null;
    }
  }

  private expire(now: number): void {
    for (const [id, h] of this.held) if (now - h.at > FEEDBACK_HOLD_MS) this.held.delete(id);
  }

  /** Every saved idea, oldest first. Lines that don't parse (a hand edit gone wrong) are skipped. */
  list(): FeedbackEntry[] {
    return this.lines().flatMap((l) => (l.entry ? [l.entry] : []));
  }

  /**
   * Deletes idea number `n` as /feedback list numbers them (1 is the oldest). Every other line,
   * broken ones included, is written back as it was; the file is replaced in one rename.
   */
  remove(n: number): FeedbackEntry | { error: string } {
    const lines = this.lines();
    const ideas = lines.filter((l) => l.entry);
    const target = Number.isInteger(n) && n >= 1 ? ideas[n - 1] : undefined;
    if (!target?.entry) return { error: ideas.length ? `There is no idea #${n}; /feedback list shows ${ideas.length === 1 ? 'the one' : `all ${ideas.length}`}.` : 'No ideas saved yet.' };
    const kept = lines.filter((l) => l !== target).map((l) => `${l.raw}\n`).join('');
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, kept, { mode: 0o600 });
    renameSync(tmp, this.path);
    // Its pictures go too: only names code made, inside the pictures folder, never a link's target.
    for (const name of target.entry.images ?? []) {
      if (!FEEDBACK_IMAGE_NAME.test(name)) continue;
      const p = join(this.imagesDir, name);
      try {
        if (lstatSync(p).isFile()) unlinkSync(p);
      } catch {
        // already gone
      }
    }
    return target.entry;
  }

  private lines(): { raw: string; entry: FeedbackEntry | null }[] {
    if (!existsSync(this.path)) return [];
    return readFileSync(this.path, 'utf8')
      .split('\n')
      .filter((raw) => raw.trim())
      .map((raw) => {
        try {
          const parsed = Entry.safeParse(JSON.parse(raw));
          return { raw, entry: parsed.success ? parsed.data : null };
        } catch {
          // keep a broken line as it is
          return { raw, entry: null };
        }
      });
  }
}

/** The chat text for /feedback list: numbered, with the date, newest last. */
export function feedbackListText(entries: FeedbackEntry[], path: string): string {
  if (!entries.length) return 'No ideas saved yet. Type /feedback followed by your idea to add one.';
  const pics = (n: number) => (n ? `  (${n} picture${n === 1 ? '' : 's'})` : '');
  const lines = entries.map((e, i) => `${i + 1}. ${e.at.slice(0, 10)}  ${e.text}${pics(e.images?.length ?? 0)}`);
  const withPictures = entries.some((e) => e.images?.length);
  return [
    `${entries.length} idea${entries.length === 1 ? '' : 's'} saved in ${path}:`,
    ...lines,
    ...(withPictures ? [`Pictures are in ${join(dirname(path), FEEDBACK_IMAGES_DIR)}; the Feedback button's "See what I've saved" shows them.`] : []),
    'To delete one, type /feedback remove and its number.',
  ].join('\n');
}
