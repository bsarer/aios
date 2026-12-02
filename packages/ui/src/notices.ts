import type { ChatItem } from '@aios/shared/protocol';

/**
 * A notice that says exactly what the one just before it said (same level, same words) is shown
 * once. Mail notifications that leave nothing in the chat don't separate two notices. Display
 * only: nothing is removed from the store, and the newest copy is the one kept, so its time is right.
 */
export function dropRepeatedNotices(items: ChatItem[]): ChatItem[] {
  const out: ChatItem[] = [];
  for (const item of items) {
    const prevIndex = findLastVisible(out);
    const prev = prevIndex === -1 ? undefined : out[prevIndex];
    if (item.kind === 'notice' && prev?.kind === 'notice' && prev.level === item.level && prev.text === item.text) {
      out.splice(prevIndex, 1);
    }
    out.push(item);
  }
  return out;
}

function findLastVisible(items: ChatItem[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind === 'notification' && !it.catchUp) continue;
    return i;
  }
  return -1;
}
