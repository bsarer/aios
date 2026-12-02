import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * The floating Feedback button, bottom right. A click opens a small card for an idea, a problem or
 * something the user likes. Saving sends `/feedback <kind>: <text>` exactly like typing it, so the
 * words reach feedback.jsonl only through Shell's /feedback command and never the model.
 *
 * Pictures: Ctrl+V in the card adds a pasted picture (up to 3). On Save each one is posted to
 * /feedback-image, which only holds it in memory, and the /feedback line ends with
 * `[pictures: <id>…]` so Shell's /feedback saves them with the idea. "See what I've saved" shows the
 * ideas in the card (from /feedback-list), with thumbnails that open full size.
 */
const KINDS = [
  { id: 'idea', label: 'Idea', icon: '💡', prefix: 'Idea', hint: 'What would make Astra better?' },
  { id: 'problem', label: 'Problem', icon: '🐞', prefix: 'Problem', hint: 'What went wrong, and what did you expect?' },
  { id: 'like', label: 'I like', icon: '💚', prefix: 'Like', hint: 'What works well for you?' },
] as const;
type Kind = (typeof KINDS)[number]['id'];

export const FEEDBACK_MAX = 3900;
/** Pictures per idea; core checks the same number. */
export const FEEDBACK_MAX_PICTURES = 3;
/** Core refuses a bigger picture (the wallpaper's limit). */
export const FEEDBACK_PICTURE_BYTES = 15 * 1024 * 1024;
const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** The command the card sends: one kind word, the user's own text, then any held pictures' ids. */
export function feedbackCommand(kind: Kind, text: string, pictureIds: string[] = []): string | null {
  const t = text.trim();
  if (!t) return null;
  const k = KINDS.find((x) => x.id === kind) ?? KINDS[0];
  const ids = pictureIds.filter((id) => /^[0-9a-f-]{36}$/.test(id)).slice(0, FEEDBACK_MAX_PICTURES);
  return `/feedback ${k.prefix}: ${t.slice(0, FEEDBACK_MAX)}${ids.length ? ` [pictures: ${ids.join(' ')}]` : ''}`;
}

/** The pictures on a paste, or an error line when there are too many or one won't do. */
export function pastedPictures(files: { type: string; size: number }[], already: number): { ok: number[]; error: string | null } {
  const ok: number[] = [];
  let error: string | null = null;
  files.forEach((f, i) => {
    if (!f.type.startsWith('image/')) return;
    if (!PICTURE_TYPES.has(f.type)) error = 'That picture type won’t do. Paste a PNG, JPEG, WebP or GIF.';
    else if (f.size > FEEDBACK_PICTURE_BYTES) error = 'That picture is too big (over 15 MB).';
    else if (already + ok.length >= FEEDBACK_MAX_PICTURES) error = `Up to ${FEEDBACK_MAX_PICTURES} pictures for one idea.`;
    else ok.push(i);
  });
  return { ok, error };
}

/** One saved idea, as /feedback-list gives it. */
export interface SavedIdea {
  n: number;
  at: string;
  text: string;
  images: string[];
}

/** Checks /feedback-list's answer; anything that isn't one is dropped. */
export function parseIdeas(data: unknown): SavedIdea[] {
  const ideas = (data as { ideas?: unknown } | null)?.ideas;
  if (!Array.isArray(ideas)) return [];
  return ideas.flatMap((x: unknown) => {
    const o = x as Partial<SavedIdea> | null;
    if (!o || typeof o.n !== 'number' || typeof o.at !== 'string' || typeof o.text !== 'string' || !Array.isArray(o.images)) return [];
    const images = o.images.filter((n): n is string => typeof n === 'string' && /^[0-9a-f-]{36}\.(png|jpg|webp|gif)$/.test(n));
    return [{ n: o.n, at: o.at, text: o.text, images }];
  });
}

/**
 * The pictures on the clipboard: its files, or else its items of kind "file" (Chromium gives a
 * screenshot copied as image/png either way, depending on the version and the copying app).
 */
export function clipboardPictures(data: Pick<DataTransfer, 'files' | 'items'> | null): File[] {
  if (!data) return [];
  const files = [...data.files].filter((f) => f.type.startsWith('image/'));
  if (files.length) return files;
  return [...data.items].flatMap((it) => (it.kind === 'file' && it.type.startsWith('image/') ? [it.getAsFile()].filter((f): f is File => !!f) : []));
}

async function postPicture(blob: Blob): Promise<string> {
  const res = await fetch('/feedback-image', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: blob });
  const body = (await res.json().catch(() => null)) as { ok?: boolean; id?: unknown; message?: unknown } | null;
  if (!res.ok || !body?.ok || typeof body.id !== 'string') throw new Error(typeof body?.message === 'string' ? body.message : 'I couldn’t keep that picture. Try again.');
  return body.id;
}

interface Picture {
  blob: Blob;
  url: string;
}

export function FeedbackButton({ disabled, onSend }: { disabled: boolean; onSend: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>('idea');
  const [text, setText] = useState('');
  const [saved, setSaved] = useState(false);
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [savedPictures, setSavedPictures] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<'write' | 'list'>('write');
  const [ideas, setIdeas] = useState<SavedIdea[] | null>(null);
  const [viewer, setViewer] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const dropPictures = useCallback(() => {
    setPictures((ps) => {
      for (const p of ps) URL.revokeObjectURL(p.url);
      return [];
    });
  }, []);
  const loadIdeas = useCallback(async () => {
    try {
      const res = await fetch('/feedback-list');
      setIdeas(res.ok ? parseIdeas(await res.json()) : []);
    } catch {
      setIdeas([]);
    }
  }, []);

  useEffect(() => {
    if (open && view === 'write') box.current?.focus();
  }, [open, kind, view]);
  useEffect(() => {
    if (!saved) return;
    const t = window.setTimeout(() => {
      setSaved(false);
      setOpen(false);
    }, 1400);
    return () => window.clearTimeout(t);
  }, [saved]);

  const close = () => {
    setOpen(false);
    setSaved(false);
    setView('write');
    setViewer(null);
    setError(null);
  };
  const save = async () => {
    if (!feedbackCommand(kind, text) || disabled || busy) return;
    setBusy(true);
    setError(null);
    try {
      const ids: string[] = [];
      for (const p of pictures) ids.push(await postPicture(p.blob));
      const cmd = feedbackCommand(kind, text, ids);
      if (!cmd) return;
      onSend(cmd);
      setText('');
      setSavedPictures(ids.length);
      dropPictures();
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'I couldn’t keep that picture. Try again.');
    } finally {
      setBusy(false);
    }
  };
  // While the card is open, a picture pasted anywhere in the chat comes here: the text box may not
  // have the focus (a click on the chat, or the screenshot tool taking it). Text pastes are left alone.
  const picturesRef = useRef(0);
  picturesRef.current = pictures.length;
  useEffect(() => {
    if (!open || view !== 'write' || saved) return;
    const onPaste = (e: globalThis.ClipboardEvent) => {
      const files = clipboardPictures(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      e.stopPropagation();
      const r = pastedPictures(files, picturesRef.current);
      setError(r.error);
      const add = r.ok.flatMap((i) => (files[i] ? [{ blob: files[i], url: URL.createObjectURL(files[i]) }] : []));
      if (add.length) setPictures((ps) => [...ps, ...add]);
    };
    document.addEventListener('paste', onPaste, true);
    return () => document.removeEventListener('paste', onPaste, true);
  }, [open, view, saved]);
  const removePicture = (i: number) =>
    setPictures((ps) => {
      const p = ps[i];
      if (p) URL.revokeObjectURL(p.url);
      return ps.filter((_, k) => k !== i);
    });
  const removeIdea = (n: number) => {
    onSend(`/feedback remove ${n}`);
    // Numbers move up after a removal: show nothing to click until the list is read again.
    setIdeas(null);
    window.setTimeout(() => void loadIdeas(), 400);
  };
  const current = KINDS.find((k) => k.id === kind) ?? KINDS[0];

  return (
    // Bottom right, beside the chat column. On a screen too narrow for that, top right under the
    // status strip, opening downwards, so it never covers the message box.
    <div data-testid="feedback-dock" className="fixed right-5 bottom-5 z-30 flex flex-col items-end gap-3 max-[1199px]:top-16 max-[1199px]:bottom-auto max-[1199px]:flex-col-reverse">
      {open && (
        <div
          data-testid="feedback-card"
          role="dialog"
          aria-label="Share feedback"
          tabIndex={-1}
          className="glass w-[min(360px,calc(100vw-40px))] rounded-2xl p-4 shadow-2xl"
          style={{ border: '1px solid var(--border)', background: 'color-mix(in srgb, var(--bg) 90%, transparent)' }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              // Close the picture, else the card: don't also stop a reply.
              e.preventDefault();
              e.stopPropagation();
              if (viewer) setViewer(null);
              else close();
            }
          }}
        >
          {saved ? (
            <div data-testid="feedback-saved" role="status" className="flex flex-col items-center gap-2 py-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full text-2xl" style={{ background: 'color-mix(in srgb, var(--accent) 20%, transparent)', color: 'var(--accent)' }}>
                ✓
              </div>
              <div className="text-[16px] font-medium">Thanks, it's saved</div>
              <div className="text-[13px]" style={{ color: 'var(--muted)' }}>
                {savedPictures ? `With ${savedPictures === 1 ? 'your picture' : `your ${savedPictures} pictures`}. ` : ''}It's on your list for the next review.
              </div>
            </div>
          ) : view === 'list' ? (
            <div data-testid="feedback-saved-list">
              <div className="mb-2 flex items-center justify-between">
                <button type="button" onClick={() => setView('write')} className="rounded-md px-1 text-[13px]" style={{ color: 'var(--muted)' }} data-testid="feedback-back">
                  ← Back
                </button>
                <div className="text-[16px] font-semibold">What you've saved</div>
                <button type="button" onClick={close} aria-label="Close" className="rounded-md px-1.5 text-lg leading-none" style={{ color: 'var(--muted)' }}>
                  ×
                </button>
              </div>
              <div className="max-h-[min(420px,60vh)] overflow-y-auto pr-1">
                {ideas === null ? (
                  <div className="py-4 text-center text-[13px]" style={{ color: 'var(--muted)' }}>
                    Loading…
                  </div>
                ) : ideas.length === 0 ? (
                  <div className="py-4 text-center text-[13px]" style={{ color: 'var(--muted)' }}>
                    Nothing saved yet.
                  </div>
                ) : (
                  [...ideas].reverse().map((idea) => (
                    <div key={`${idea.n}-${idea.at}`} data-testid="feedback-idea" className="mb-2 rounded-xl px-3 py-2" style={{ background: 'var(--panel)' }}>
                      <div className="flex items-center justify-between text-[12px]" style={{ color: 'var(--muted)' }}>
                        <span>
                          #{idea.n} · {idea.at.slice(0, 10)}
                        </span>
                        <button type="button" disabled={disabled} onClick={() => removeIdea(idea.n)} className="underline-offset-2 hover:underline disabled:opacity-40" data-testid="feedback-idea-remove">
                          Remove
                        </button>
                      </div>
                      {/* The user's own words, as plain text. */}
                      <div className="mt-1 whitespace-pre-wrap break-words text-[14px]">{idea.text}</div>
                      {idea.images.length > 0 && (
                        <div className="mt-2 flex gap-2">
                          {idea.images.map((name) => (
                            <button key={name} type="button" onClick={() => setViewer(name)} aria-label="Open picture" className="overflow-hidden rounded-lg" style={{ border: '1px solid var(--border)' }}>
                              <img data-testid="feedback-idea-picture" src={`/feedback-image/${name}`} alt="" className="h-14 w-20 object-cover" />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="mb-1 flex items-center justify-between">
                <div className="text-[16px] font-semibold">Share feedback</div>
                <button type="button" onClick={close} aria-label="Close" className="rounded-md px-1.5 text-lg leading-none" style={{ color: 'var(--muted)' }}>
                  ×
                </button>
              </div>
              <div className="mb-3 text-[13px]" style={{ color: 'var(--muted)' }}>
                Saved on this computer for your backlog. It isn't sent to the AI.
              </div>
              <div className="mb-3 flex gap-2" role="radiogroup" aria-label="Kind of feedback">
                {KINDS.map((k) => (
                  <button
                    key={k.id}
                    type="button"
                    role="radio"
                    aria-checked={kind === k.id}
                    data-testid={`feedback-kind-${k.id}`}
                    onClick={() => setKind(k.id)}
                    className="flex-1 rounded-xl px-2 py-1.5 text-[14px] transition-colors"
                    style={kind === k.id ? { background: 'var(--accent)', color: 'var(--bg)' } : { background: 'var(--panel)', color: 'var(--fg)' }}
                  >
                    <span aria-hidden>{k.icon}</span> {k.label}
                  </button>
                ))}
              </div>
              <textarea
                ref={box}
                data-testid="feedback-text"
                rows={4}
                value={text}
                maxLength={FEEDBACK_MAX}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void save();
                  }
                }}
                placeholder={current.hint}
                aria-label={current.hint}
                className="w-full resize-none rounded-xl px-3 py-2 text-[15px] outline-none placeholder:opacity-50"
                style={{ background: 'var(--panel)', border: '1px solid var(--border)' }}
              />
              {pictures.length > 0 && (
                <div className="mt-2 flex gap-2" data-testid="feedback-pictures">
                  {pictures.map((p, i) => (
                    <div key={p.url} className="relative overflow-hidden rounded-lg" style={{ border: '1px solid var(--border)' }}>
                      <img data-testid="feedback-picture" src={p.url} alt={`Pasted picture ${i + 1}`} className="h-14 w-20 object-cover" />
                      <button
                        type="button"
                        onClick={() => removePicture(i)}
                        aria-label={`Remove picture ${i + 1}`}
                        data-testid="feedback-picture-remove"
                        className="absolute top-0.5 right-0.5 flex h-5 w-5 items-center justify-center rounded-full text-[13px] leading-none"
                        style={{ background: 'color-mix(in srgb, var(--bg) 80%, transparent)', color: 'var(--fg)' }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {error && (
                <div role="alert" data-testid="feedback-error" className="mt-2 text-[13px]" style={{ color: 'var(--danger)' }}>
                  {error}
                </div>
              )}
              <div className="mt-3 flex items-center justify-between gap-2">
                <button
                  type="button"
                  data-testid="feedback-list"
                  onClick={() => {
                    setIdeas(null);
                    setView('list');
                    void loadIdeas();
                  }}
                  className="text-[13px] underline-offset-2 hover:underline disabled:opacity-40"
                  style={{ color: 'var(--muted)' }}
                >
                  See what I've saved
                </button>
                <button
                  type="button"
                  data-testid="feedback-save"
                  onClick={() => void save()}
                  disabled={!text.trim() || disabled || busy}
                  className="rounded-xl px-4 py-1.5 text-[15px] font-medium disabled:opacity-40"
                  style={{ background: 'var(--accent)', color: 'var(--bg)' }}
                >
                  {busy ? 'Saving…' : 'Save'}
                </button>
              </div>
              <div className="mt-2 text-right text-[11px]" style={{ color: 'var(--muted)' }}>
                Ctrl+V adds a picture · Enter saves · Shift+Enter for a new line · Esc closes
              </div>
            </>
          )}
        </div>
      )}
      {viewer && (
        // Full size over the chat; a click anywhere or Esc closes it.
        <div
          data-testid="feedback-viewer"
          role="dialog"
          aria-label="Picture"
          tabIndex={-1}
          ref={(el) => el?.focus()}
          onClick={() => setViewer(null)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setViewer(null);
            }
          }}
          className="fixed inset-0 z-40 flex cursor-zoom-out items-center justify-center p-8"
          style={{ background: 'color-mix(in srgb, var(--bg) 85%, transparent)' }}
        >
          <img src={`/feedback-image/${viewer}`} alt="Saved feedback picture" className="max-h-full max-w-full rounded-xl shadow-2xl" />
        </div>
      )}
      <button
        type="button"
        data-testid="feedback"
        onClick={() => (open ? close() : setOpen(true))}
        aria-expanded={open}
        aria-label="Feedback"
        title="Share an idea, a problem or something you like"
        className="glass flex items-center gap-2 rounded-full px-4 py-2.5 text-[15px] font-medium shadow-lg transition-transform hover:scale-105"
        style={{ border: '1px solid var(--border)', color: open ? 'var(--accent)' : 'var(--fg)' }}
      >
        <span aria-hidden className="text-lg leading-none">
          💡
        </span>
        Feedback
      </button>
    </div>
  );
}
