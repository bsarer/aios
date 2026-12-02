/** Info clutter: passing notes above the message box, and the same notice twice in a row shown once. */
import { type ChatItem, type Status, applyEvent, initialChatState } from '@aios/shared/protocol';
import { describe, expect, it } from 'vitest';
import { noteMillis } from '../src/components/PassingNote';
import { dropRepeatedNotices } from '../src/notices';

const notice = (id: string, text: string, level: 'info' | 'warning' = 'info'): ChatItem => ({ kind: 'notice', id, level, text, at: Number(id) });
const STATUS: Status = { battery: null, wifi: null, mail: 'connected', agent: 'idle', costTodayUsd: 0, costCapUsd: 2, model: 'm' };
const user = (id: string, text: string): ChatItem => ({ kind: 'user', id, text, at: Number(id) });

describe('dropRepeatedNotices', () => {
  it('shows the same notice in a row once, keeping the newest copy', () => {
    const items = [notice('1', 'Settings opened.'), notice('2', 'Settings opened.'), notice('3', 'Settings opened.'), user('4', 'hi')];
    expect(dropRepeatedNotices(items).map((i) => i.id)).toEqual(['3', '4']);
  });

  it('keeps repeats that something else sits between, and different words or levels', () => {
    const items = [notice('1', 'A'), user('2', 'hi'), notice('3', 'A'), notice('4', 'B'), notice('5', 'B', 'warning')];
    expect(dropRepeatedNotices(items).map((i) => i.id)).toEqual(['1', '2', '3', '4', '5']);
  });

  it('looks past mail notifications that leave nothing in the chat, but not a catch-up line', () => {
    const quiet: ChatItem = { kind: 'notification', id: '2', text: 'New mail', at: 2 };
    const catchUp: ChatItem = { kind: 'notification', id: '5', text: 'While you were away', at: 5, catchUp: true };
    expect(dropRepeatedNotices([notice('1', 'A'), quiet, notice('3', 'A')]).map((i) => i.id)).toEqual(['2', '3']);
    expect(dropRepeatedNotices([notice('4', 'A'), catchUp, notice('6', 'A')]).map((i) => i.id)).toEqual(['4', '5', '6']);
  });
});

describe('passing notes', () => {
  it('are held in state only, and the same words again count as a new note', () => {
    let s = applyEvent(initialChatState, { type: 'note', text: 'Stopped.' });
    expect(s.note).toEqual({ text: 'Stopped.', n: 1 });
    s = applyEvent(s, { type: 'note', text: 'Stopped.' });
    expect(s.note).toEqual({ text: 'Stopped.', n: 2 });
    expect(s.items).toEqual([]);
  });

  it('are gone after a reconnect', () => {
    const s = applyEvent(initialChatState, { type: 'note', text: 'Stopped.' });
    const hello = applyEvent(s, { type: 'hello', userName: 'J', items: [], status: STATUS, theme: {} });
    expect(hello.note).toBeNull();
  });

  it('stay longer for longer words, within 5 to 12 seconds', () => {
    expect(noteMillis('Stopped.')).toBe(5_000);
    expect(noteMillis('x'.repeat(100))).toBe(7_000);
    expect(noteMillis('x'.repeat(1000))).toBe(12_000);
  });
});

describe('Save to knowledge base', () => {
  it('sits under replies worth keeping, not greetings or one-liners', async () => {
    const { worthSaving } = await import('../src/save');
    expect(worthSaving('Evening, Baris. What can I do for you?')).toBe(false);
    expect(worthSaving('   ')).toBe(false);
    expect(worthSaving('Steps:\n1. Press Print')).toBe(true);
    expect(worthSaving('x'.repeat(160))).toBe(true);
  });
});
