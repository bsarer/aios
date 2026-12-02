/** The floating Feedback button sends only `/feedback <kind>: <text>`, like typing it. */
import { describe, expect, it } from 'vitest';
import { FEEDBACK_MAX, FEEDBACK_PICTURE_BYTES, clipboardPictures, feedbackCommand, parseIdeas, pastedPictures } from '../src/components/FeedbackButton';

describe('feedbackCommand', () => {
  it('prefixes the kind and keeps the text as typed', () => {
    expect(feedbackCommand('idea', '  Show the weather\non the brief ')).toBe('/feedback Idea: Show the weather\non the brief');
    expect(feedbackCommand('problem', 'x')).toBe('/feedback Problem: x');
    expect(feedbackCommand('like', 'x')).toBe('/feedback Like: x');
  });

  it('sends nothing for blank text and stays under the /feedback limit', () => {
    expect(feedbackCommand('idea', '   ')).toBeNull();
    const cmd = feedbackCommand('idea', 'y'.repeat(10_000)) ?? '';
    expect(cmd.length).toBeLessThanOrEqual('/feedback Problem: '.length + FEEDBACK_MAX);
    // The saved idea (everything after "/feedback ") must fit FEEDBACK_MAX_CHARS (4000) in core.
    expect(cmd.slice('/feedback '.length).length).toBeLessThanOrEqual(4000);
  });
});

describe('pasted pictures', () => {
  const id = '0f8e2c4a-1b2c-4d5e-8f90-123456789abc';

  it('adds held picture ids after the words, at most three, and nothing else', () => {
    expect(feedbackCommand('problem', 'x', [id])).toBe(`/feedback Problem: x [pictures: ${id}]`);
    expect(feedbackCommand('idea', 'x', ['not an id]'])).toBe('/feedback Idea: x');
    expect(feedbackCommand('idea', 'x', [id, id, id, id])).toBe(`/feedback Idea: x [pictures: ${id} ${id} ${id}]`);
    expect(feedbackCommand('idea', ' ', [id])).toBeNull();
  });

  it('takes PNG, JPEG, WebP and GIF up to 15 MB and three per idea', () => {
    const png = { type: 'image/png', size: 10 };
    expect(pastedPictures([png, { type: 'text/plain', size: 1 }], 0)).toEqual({ ok: [0], error: null });
    expect(pastedPictures([{ type: 'image/svg+xml', size: 10 }], 0).error).toMatch(/PNG, JPEG/);
    expect(pastedPictures([{ type: 'image/png', size: FEEDBACK_PICTURE_BYTES + 1 }], 0).error).toMatch(/too big/);
    expect(pastedPictures([png, png], 2)).toEqual({ ok: [0], error: 'Up to 3 pictures for one idea.' });
  });

  it('reads the saved list and keeps only picture names code makes', () => {
    expect(parseIdeas(null)).toEqual([]);
    expect(parseIdeas({ ideas: [{ n: 1, at: 'a', text: 't', images: [`${id}.png`, '../x.png', 3] }, { n: 'x' }] })).toEqual([{ n: 1, at: 'a', text: 't', images: [`${id}.png`] }]);
  });
});

describe('clipboardPictures', () => {
  const file = (type: string) => ({ type }) as File;
  const data = (files: File[], items: { kind: string; type: string; file: File | null }[]) =>
    ({ files: files as unknown as FileList, items: items.map((i) => ({ kind: i.kind, type: i.type, getAsFile: () => i.file })) as unknown as DataTransferItemList });

  it('takes image files, else image items of kind "file", and nothing from text', () => {
    const png = file('image/png');
    expect(clipboardPictures(null)).toEqual([]);
    expect(clipboardPictures(data([png, file('text/plain')], []))).toEqual([png]);
    expect(clipboardPictures(data([], [{ kind: 'file', type: 'image/png', file: png }, { kind: 'string', type: 'text/plain', file: null }]))).toEqual([png]);
    expect(clipboardPictures(data([], [{ kind: 'string', type: 'text/html', file: null }]))).toEqual([]);
  });
});
