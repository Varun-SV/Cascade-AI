import { describe, expect, it, vi } from 'vitest';
import type { Preview, PreviewOptions } from '../preview/serve.js';
import { FolderPreview } from './preview.js';

// No browser or server needed. Each launch stands for a fresh set of tabs with its own permissions.
function terminal() {
  const asks: Array<NonNullable<PreviewOptions['onAsk']>> = [];
  const draft: string[] = [];
  const close = vi.fn(async () => {});
  const show = vi.fn(() => false);
  const start = vi.fn(async ({ onAsk }: PreviewOptions): Promise<Preview> => {
    asks.push(onAsk!);
    return {
      url: `http://127.0.0.1/session-${asks.length}/`, close,
      reader: async () => null, pages: { list: async () => [], check: async () => [] },
    };
  });
  const preview = new FolderPreview('.', { startWith: start, onAsk: (text) => { draft.push(text); return 'added'; } });
  return { preview, draft, asks, close, show, start };
}

describe('the preview across terminal chats', () => {
  it('ignores selections from a previous chat even while closing its tabs', async () => {
    const { preview, draft, asks, close, show } = terminal();
    const first = await preview.open('', show);
    const closing = preview.close();
    asks[0]!('late selection');
    const next = await preview.open('', show);
    await closing;
    expect(close).toHaveBeenCalledOnce();
    expect(next.url).not.toBe(first.url);
    asks[0]!('old tab');
    asks[1]!('new tab');
    expect(draft).toEqual(['new tab']);
  });

  it('does not open a browser for a chat left while its preview was starting', async () => {
    const { preview, show } = terminal();
    const opening = preview.open('', show);
    const closing = preview.close();
    await expect(opening).rejects.toThrow(/ended/);
    await closing;
    expect(show).not.toHaveBeenCalled();
  });

  it('keeps the next preview if the earlier launch fails late', async () => {
    const { preview, start, show } = terminal();
    let fail!: (error: Error) => void;
    start.mockImplementationOnce(() => new Promise<Preview>((_, reject) => { fail = reject; }));
    const opening = preview.open('', show);
    const closing = preview.close();
    const current = await preview.open('', show);
    fail(new Error('failed to start'));
    await expect(opening).rejects.toThrow(/failed to start/);
    await closing;
    expect(await preview.open('', show)).toEqual(current);
    expect(start).toHaveBeenCalledTimes(2);
  });
});
