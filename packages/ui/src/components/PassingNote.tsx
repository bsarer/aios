import { useEffect, useRef, useState } from 'react';
import { Icon } from './ui';

/** How long a passing note shows: 5 s, plus a little per word for longer ones, at most 12 s. */
export function noteMillis(text: string): number {
  return Math.min(12_000, 5_000 + Math.max(0, text.length - 60) * 50);
}

/**
 * One passing note above the message box: a line written by code that only confirms something
 * happened ("Settings opened…", "Stopped."). It goes after a few seconds, stays while the pointer
 * is over it, and has a close button. A new note replaces the last; the same words again (a new
 * `n`) restart the timer, so repeats never stack. Shown as plain text; nothing is sent to core.
 */
export function PassingNote({ note }: { note: { text: string; n: number } | null }) {
  const [closed, setClosed] = useState<number | null>(null);
  const [hover, setHover] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const n = note?.n ?? null;
  const open = note !== null && closed !== note.n;

  useEffect(() => {
    clearTimeout(timer.current);
    if (!note || !open || hover) return;
    timer.current = setTimeout(() => setClosed(note.n), noteMillis(note.text));
    return () => clearTimeout(timer.current);
    // `n` changes for every note, including the same words again.
  }, [n, open, hover]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!note || !open) return null;
  return (
    <div className="mx-auto flex w-[min(760px,calc(100%-24px))] justify-center pb-2">
      <div
        key={note.n}
        data-testid="passing-note"
        role="status"
        aria-live="polite"
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        className="passing-note flex max-w-full items-center gap-2.5 rounded-full border py-1.5 pl-3.5 pr-2 text-[14px]"
      >
        <span className="shrink-0" style={{ color: 'var(--accent)' }}>
          <Icon name="info" size={14} />
        </span>
        <span className="min-w-0">{note.text}</span>
        <button type="button" data-testid="passing-note-close" aria-label="Close" onClick={() => setClosed(note.n)} className="passing-note-close shrink-0">
          <Icon name="cross" size={13} />
        </button>
      </div>
    </div>
  );
}
