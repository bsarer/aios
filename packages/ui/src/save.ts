/**
 * Save to knowledge base sits under replies worth keeping only: a greeting or a one-line answer
 * has nothing to file. Display only; core still checks every Save click.
 */
export const SAVE_MIN_CHARS = 160;

export function worthSaving(text: string): boolean {
  const t = text.trim();
  return t.length >= SAVE_MIN_CHARS || /\n\s*\S/.test(t);
}
