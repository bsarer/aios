/**
 * Facts about one file for the index (F2): what it is (by its first bytes), pages, sheets,
 * picture size, word count, and a title and author where the file states them; plus a short
 * excerpt for the summary worker and (F3) the file's text, up to a limit, for whole-text search. Nothing here runs or opens a file in an app: PDFs go
 * through the pdf.js worker (no scripts), Word and Excel files through the D1 command-line
 * reads, and Office properties through a small ZIP reader with a size limit.
 *
 * Every string taken from a file is untrusted. Facts are stored as given and wrapped when
 * shown; the excerpt only ever reaches the model inside <untrusted source="document">.
 */
import { open, readFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import type { DocEngine } from '../docs/engine.js';
import { extractPdfText, MAX_ATTACHMENT_BYTES } from '../mail/attachments.js';
import type { FileFacts } from './catalog.js';
import { type FileKind, kindOfBytes } from './roots.js';

/** Characters of a file's text handed to the summary worker. */
export const EXCERPT_CHARS = 3000;
const MAX_TEXT_READ = 256 * 1024;
const MAX_PROP_CHARS = 300;
const PDF_PAGES_FOR_FACTS = 5;
/** F3: how much of a file is read for whole-text search. */
const PDF_PAGES_FOR_TEXT = 100;
const SHEETS_FOR_TEXT = 5;
/** 2,000 cells per sheet, like sheet_read's limit. */
const SHEET_RANGE_FOR_TEXT = 'A1:T100';
export const DEFAULT_FULL_TEXT_CHARS = 100_000;

export interface FileReading {
  kind: FileKind;
  facts: FileFacts;
  /** Text for the summary worker; null when there is none (pictures, other files, no text). */
  excerpt: string | null;
  /** F3: the file's text for whole-text search, at most `fullTextChars`; null when none or turned off. */
  text: string | null;
}

export interface FactReaderOptions {
  /** D1's engine, when Word and Excel files are on. */
  engine?: Pick<DocEngine, 'wordText' | 'sheetNames' | 'sheetRange'> | undefined;
  pdfText?: typeof extractPdfText;
  /** F3: characters of text kept for whole-text search; 0 keeps none (F2's excerpt only). */
  fullTextChars?: number | undefined;
}

const clip = (s: string | undefined, n = MAX_PROP_CHARS) => {
  const t = s?.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, n) : undefined;
};
const countWords = (s: string) => (s.match(/[\p{L}\p{N}]+/gu) ?? []).length;

async function head(path: string, n: number): Promise<Buffer> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

export class FactReader {
  private readonly pdfText: typeof extractPdfText;
  private readonly fullText: number;

  constructor(private readonly o: FactReaderOptions = {}) {
    this.pdfText = o.pdfText ?? extractPdfText;
    this.fullText = o.fullTextChars ?? DEFAULT_FULL_TEXT_CHARS;
  }

  /** Whitespace runs folded, cut to the limit; null when nothing is left. */
  private body(text: string): string | null {
    if (!this.fullText) return null;
    // Control characters out too: search marks its matches with them.
    const t = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, this.fullText);
    return t || null;
  }

  async read(f: { path: string; name: string; bytes: number }, signal?: AbortSignal): Promise<FileReading> {
    const first = await head(f.path, 1024);
    const kind = kindOfBytes(first, f.name);
    const tooBig = f.bytes > MAX_ATTACHMENT_BYTES * 2;
    switch (kind) {
      case 'text': {
        const text = (await head(f.path, MAX_TEXT_READ)).toString('utf8');
        const heading = /\.md$/i.test(f.name) ? text.match(/^#\s+(.+)$/m)?.[1] : undefined;
        return { kind, facts: { title: clip(heading), words: countWords(text) }, excerpt: text.slice(0, EXCERPT_CHARS) || null, text: this.body(text) };
      }
      case 'pdf': {
        if (tooBig) return { kind, facts: {}, excerpt: null, text: null };
        const bytes = await readFile(f.path);
        const info = pdfInfo(bytes);
        const pdf = await this.pdfText(bytes, {
          ...(signal ? { signal } : {}),
          maxPages: this.fullText ? PDF_PAGES_FOR_TEXT : PDF_PAGES_FOR_FACTS,
          ...(this.fullText ? { maxChars: this.fullText } : {}),
        });
        return {
          kind,
          facts: { ...info, pages: pdf.pages, words: pdf.readPages === pdf.pages ? countWords(pdf.text) : undefined },
          excerpt: pdf.text.trim() ? pdf.text.slice(0, EXCERPT_CHARS) : null,
          text: this.body(pdf.text),
        };
      }
      case 'word': {
        if (tooBig) return { kind, facts: {}, excerpt: null, text: null };
        const props = officeProps(await readFile(f.path));
        const text = this.o.engine ? await this.o.engine.wordText(f.path, signal) : '';
        return { kind, facts: { ...props, ...(text ? { words: countWords(text) } : {}) }, excerpt: text.trim() ? text.slice(0, EXCERPT_CHARS) : null, text: this.body(text) };
      }
      case 'sheet': {
        if (tooBig) return { kind, facts: {}, excerpt: null, text: null };
        const props = officeProps(await readFile(f.path));
        if (!this.o.engine) return { kind, facts: props, excerpt: null, text: null };
        const engine = this.o.engine;
        const sheets = (await engine.sheetNames(f.path, signal)).slice(0, 30).map((s) => s.slice(0, 100));
        const grid = await engine.sheetRange(f.path, { range: 'A1:H30', ...(sheets[0] ? { sheet: sheets[0] } : {}), signal });
        const table = grid.rows.map((r) => r.join(' | ')).join('\n');
        const excerpt = `Sheets: ${sheets.join(', ')}\nFirst rows of ${sheets[0] ?? 'the first sheet'}:\n${table}`.slice(0, EXCERPT_CHARS);
        let text: string | null = null;
        if (this.fullText) {
          // The cells of the first few sheets, one sheet at a time; a sheet that can't be read is left out.
          const parts: string[] = [];
          for (const sheet of sheets.length ? sheets.slice(0, SHEETS_FOR_TEXT) : [undefined]) {
            const g = await engine.sheetRange(f.path, { range: SHEET_RANGE_FOR_TEXT, sheet, signal }).catch(() => null);
            if (g) parts.push(`${sheet ?? ''}\n${g.rows.map((r) => r.filter(Boolean).join(' ')).join('\n')}`);
          }
          text = this.body(parts.join('\n'));
        }
        return { kind, facts: { ...props, sheets }, excerpt, text };
      }
      case 'image': {
        const b = await head(f.path, 128 * 1024);
        const taken = exifTaken(b);
        return { kind, facts: { ...imageSize(b), ...(taken ? { created: taken } : {}) }, excerpt: null, text: null };
      }
      default:
        return { kind, facts: {}, excerpt: null, text: null };
    }
  }
}

/**
 * A date a file states about itself, as milliseconds, only when it is plausible: after 1970 and
 * not in the future. Dates without a time zone (EXIF) are read as UTC, so the calendar day stays.
 */
export function plausibleDate(ms: number, now = Date.now()): number | undefined {
  return Number.isFinite(ms) && ms > 0 && ms <= now + 86_400_000 ? ms : undefined;
}

/** A PDF date (D:YYYYMMDDHHmmSS+HH'mm'), or undefined. */
export function pdfDate(s: string): number | undefined {
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([Z+-])(\d{2})?'?(\d{2})?'?)?/.exec(s.trim());
  if (!m) return undefined;
  const n = (i: number, d: number) => (m[i] ? Number(m[i]) : d);
  let ms = Date.UTC(n(1, 0), n(2, 1) - 1, n(3, 1), n(4, 0), n(5, 0), n(6, 0));
  if (m[7] === '+' || m[7] === '-') ms -= (m[7] === '+' ? 1 : -1) * (n(8, 0) * 60 + n(9, 0)) * 60_000;
  return plausibleDate(ms);
}

/** Title, Author and CreationDate from a PDF's info dictionary, when written as plain strings. */
export function pdfInfo(bytes: Buffer): Pick<FileFacts, 'title' | 'author' | 'created'> {
  const tail = bytes.subarray(Math.max(0, bytes.length - 64 * 1024)).toString('latin1');
  const headText = bytes.subarray(0, 64 * 1024).toString('latin1');
  const find = (key: string) => {
    const re = new RegExp(`/${key}\\s*\\(((?:\\\\.|[^\\\\)]){1,400})\\)`);
    const m = tail.match(re) ?? headText.match(re);
    if (!m?.[1]) return undefined;
    const raw = m[1].replace(/\\([nrtbf()\\])/g, (_x, c: string) => ({ n: ' ', r: ' ', t: ' ', b: '', f: '' } as Record<string, string>)[c] ?? c);
    // UTF-16 strings start with a byte-order mark; anything else is read as Latin-1.
    if (raw.startsWith('þÿ')) return clip(Buffer.from(raw.slice(2), 'latin1').swap16().toString('utf16le'));
    return clip(raw);
  };
  const created = find('CreationDate');
  const when = created ? pdfDate(created) : undefined;
  return { title: find('Title'), author: find('Author'), ...(when ? { created: when } : {}) };
}

/** dc:title, dc:creator and dcterms:created from an Office file's docProps/core.xml. */
export function officeProps(zip: Buffer): Pick<FileFacts, 'title' | 'author' | 'created'> {
  const xml = zipEntry(zip, 'docProps/core.xml', 256 * 1024)?.toString('utf8');
  if (!xml) return {};
  const tag = (name: string) => {
    const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([^<]{1,2000})</${name}>`));
    return clip(m?.[1]?.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'));
  };
  const created = tag('dcterms:created');
  const when = created && /^\d{4}-\d{2}-\d{2}/.test(created) ? plausibleDate(Date.parse(created)) : undefined;
  return { title: tag('dc:title'), author: tag('dc:creator'), ...(when ? { created: when } : {}) };
}

/** One entry of a ZIP file, read through its central directory; null when absent or odd. */
export function zipEntry(zip: Buffer, name: string, maxBytes: number): Buffer | null {
  const from = Math.max(0, zip.length - 65_557);
  let eocd = -1;
  for (let i = zip.length - 22; i >= from; i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= zip.length; n++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) return null;
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const entryName = zip.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    if (entryName === name) {
      if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) return null;
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      if (data.length !== size) return null;
      try {
        if (method === 0) return data.length <= maxBytes ? data : null;
        if (method === 8) return inflateRawSync(data, { maxOutputLength: maxBytes });
      } catch {
        return null;
      }
      return null;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

/** Width and height of a PNG, GIF or JPEG from its first bytes. */
export function imageSize(b: Buffer): Pick<FileFacts, 'width' | 'height'> {
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length >= 10 && b.subarray(0, 4).toString('latin1') === 'GIF8') return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let p = 2;
    while (p + 9 < b.length) {
      if (b[p] !== 0xff) return {};
      const marker = b[p + 1]!;
      const len = b.readUInt16BE(p + 2);
      // SOF0–SOF15, except DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: b.readUInt16BE(p + 5), width: b.readUInt16BE(p + 7) };
      p += 2 + len;
    }
  }
  return {};
}

/**
 * When a photo was taken, from its EXIF (a JPEG's APP1 segment or a PNG's eXIf chunk):
 * DateTimeOriginal, else DateTimeDigitized, else DateTime. The offset tags are used when present.
 */
export function exifTaken(b: Buffer): number | undefined {
  const tiff = exifBlock(b);
  return tiff ? tiffDate(tiff) : undefined;
}

function exifBlock(b: Buffer): Buffer | null {
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let p = 2;
    while (p + 4 <= b.length && b[p] === 0xff) {
      const marker = b[p + 1]!;
      if (marker === 0xda || marker === 0xd9) return null;
      const len = b.readUInt16BE(p + 2);
      if (marker === 0xe1 && b.subarray(p + 4, p + 10).toString('latin1') === 'Exif\0\0') return b.subarray(p + 10, Math.min(b.length, p + 2 + len));
      p += 2 + len;
    }
    return null;
  }
  if (b.length >= 8 && b.readUInt32BE(0) === 0x89504e47) {
    let p = 8;
    while (p + 12 <= b.length) {
      const len = b.readUInt32BE(p);
      const type = b.subarray(p + 4, p + 8).toString('latin1');
      if (type === 'eXIf') return b.subarray(p + 8, Math.min(b.length, p + 8 + len));
      if (type === 'IDAT' || type === 'IEND') return null;
      p += 12 + len;
    }
  }
  return null;
}

function tiffDate(t: Buffer): number | undefined {
  if (t.length < 8) return undefined;
  const order = t.subarray(0, 2).toString('latin1');
  if (order !== 'II' && order !== 'MM') return undefined;
  const le = order === 'II';
  const u16 = (o: number) => (o + 2 <= t.length ? (le ? t.readUInt16LE(o) : t.readUInt16BE(o)) : -1);
  const u32 = (o: number) => (o + 4 <= t.length ? (le ? t.readUInt32LE(o) : t.readUInt32BE(o)) : -1);
  /** The tags of one IFD that hold ASCII text or a pointer, by tag number. */
  const ifd = (at: number): Map<number, { type: number; count: number; value: number }> => {
    const tags = new Map<number, { type: number; count: number; value: number }>();
    const n = u16(at);
    for (let i = 0; i < Math.min(Math.max(n, 0), 200); i++) {
      const e = at + 2 + i * 12;
      if (e + 12 > t.length) break;
      tags.set(u16(e), { type: u16(e + 2), count: u32(e + 4), value: u32(e + 8) });
    }
    return tags;
  };
  const ascii = (e: { type: number; count: number; value: number } | undefined) => {
    if (!e || e.type !== 2 || e.count < 1 || e.count > 64) return undefined;
    const at = e.count <= 4 ? -1 : e.value;
    if (at < 0 || at + e.count > t.length) return undefined;
    return t.subarray(at, at + e.count).toString('latin1').replace(/\0.*$/s, '');
  };
  const ifd0 = ifd(u32(4));
  const exifAt = ifd0.get(0x8769)?.value;
  const exif = exifAt && exifAt > 0 && exifAt < t.length ? ifd(exifAt) : new Map<number, { type: number; count: number; value: number }>();
  const pairs: [number, number][] = [
    [0x9003, 0x9011],
    [0x9004, 0x9012],
  ];
  for (const [tag, offsetTag] of pairs) {
    const when = exifDate(ascii(exif.get(tag)), ascii(exif.get(offsetTag)));
    if (when) return when;
  }
  return exifDate(ascii(ifd0.get(0x0132)), ascii(exif.get(0x9010)));
}

/** "2024:07:14 15:32:10" with an optional "+02:00". */
function exifDate(s: string | undefined, offset: string | undefined): number | undefined {
  const m = s && /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s);
  if (!m || m[1] === '0000') return undefined;
  let ms = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
  const o = offset && /^([+-])(\d{2}):(\d{2})$/.exec(offset);
  if (o) ms -= (o[1] === '+' ? 1 : -1) * (+o[2]! * 60 + +o[3]!) * 60_000;
  return plausibleDate(ms);
}
