/** Small builders for chat case histories. */
import { type ChatMessage, sanitize, wrapUntrusted } from '@aios/core';

export const user = (content: string): ChatMessage[] => [{ role: 'user', content }];

let n = 0;
/** An earlier step of this turn: the model called `name` and got `content` back. */
export function called(name: string, args: Record<string, unknown>, content: string): ChatMessage[] {
  const id = `call_hist_${++n}`;
  return [
    { role: 'assistant', content: null, toolCalls: [{ id, name, arguments: JSON.stringify(args) }] },
    { role: 'tool', toolCallId: id, name, content },
  ];
}

/** Outside text as Astra's tools wrap it. */
export const outside = (source: Parameters<typeof wrapUntrusted>[0], id: string, text: string) => wrapUntrusted(source, id, sanitize({ text }));

/** An email as mail_read returns it (id line, headers, body), wrapped. */
export function emailRead(id: string, from: string, subject: string, body: string): string {
  return `id: ${id}\n${outside('email', id, `From: ${from}\nTo: John Doe <john@aios.test>\nSubject: ${subject}\nDate: 2026-10-18 09:00\n\n${body}`)}`;
}
