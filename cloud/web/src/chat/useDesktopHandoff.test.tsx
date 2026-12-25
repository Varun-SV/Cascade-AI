// A message under "Run on my desktop" is held in a dialog. One that had waited for the last run to
// end is the user's still, whatever becomes of that dialog.
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useDesktopHandoff } from './useDesktopHandoff.js';
import type { SendInput } from './useChatSession.js';

const files: Array<() => void> = [];
vi.mock('../lib/api.js', () => ({ fetchUploadBase64: vi.fn(() => new Promise((r) => files.push(() => r({ mime: 'image/png', data: 'AA' })))), fetchUploadText: vi.fn() }));

const TWEET: SendInput = { prompt: 'Then a tweet', waited: 'm1' };

async function opened(input = TWEET) {
  const send = vi.fn();
  const holdWaiting = vi.fn();
  const view = renderHook(({ id }) => useDesktopHandoff({ id, send, holdWaiting }), { initialProps: { id: 'c1' as string | null } });
  const now = () => view.result.current;
  act(() => { now().open(input); });
  if (!input.attachments) await waitFor(() => expect(now().handoff?.input).toBe(input));
  return { now, send, holdWaiting, showChat: (id: string) => view.rerender({ id }) };
}

describe('a message held for the desktop app', () => {
  it('that had waited waits again when its dialog is closed, and is not sent', async () => {
    const { now, send, holdWaiting } = await opened();
    expect(holdWaiting).not.toHaveBeenCalled();
    act(() => { now().close(); });
    expect(now().handoff).toBeNull();
    expect(holdWaiting.mock.calls).toEqual([['m1']]);
    expect(send).not.toHaveBeenCalled();
  });

  it('waits again when another takes its place, even before its dialog was there', async () => {
    const photo = { id: 'p', kind: 'image', filename: 'a.png', mime: 'image/png' } as never;
    const { now, holdWaiting } = await opened({ ...TWEET, attachments: [photo] });
    act(() => { now().open({ prompt: 'Something else' }); });
    await waitFor(() => expect(now().handoff?.input.prompt).toBe('Something else'));
    expect(holdWaiting.mock.calls).toEqual([['m1']]);
    // Its files arrive too late: the dialog is the other one's.
    await act(async () => { files.shift()!(); });
    expect(now().handoff?.input.prompt).toBe('Something else');
    act(() => { now().close(); });
    expect(holdWaiting).toHaveBeenCalledTimes(1);
  });

  it('is sent from here, under its name, once the user\'s devices have the browser', async () => {
    const { now, send } = await opened();
    await act(async () => { expect(await now().sendHere(async () => {})).toBe('sent'); });
    expect(send.mock.calls).toEqual([[TWEET]]);
    expect(now().handoff).toBeNull();
  });

  it('waits again when another chat is on screen by then, and stays where it is when the switch failed', async () => {
    const { now, send, holdWaiting, showChat } = await opened();
    await act(async () => { expect(await now().sendHere(async () => { throw new Error('offline'); })).toBe('failed'); });
    expect([now().handoff?.input, holdWaiting.mock.calls.length]).toEqual([TWEET, 0]);
    let saved!: () => void;
    let outcome!: Promise<string>;
    act(() => { outcome = now().sendHere(() => new Promise<void>((r) => { saved = r; })); });
    showChat('c2');
    await act(async () => { saved(); expect(await outcome).toBe('elsewhere'); });
    expect([now().handoff, holdWaiting.mock.calls]).toEqual([null, [['m1']]]);
    expect(send).not.toHaveBeenCalled();
  });
});
