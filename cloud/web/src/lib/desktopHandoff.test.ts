import { describe, expect, it, vi } from 'vitest';
import { desktopHandoffNotice, handoffFiles, switchThenSend } from './desktopHandoff.js';

describe('handing a message to the desktop app', () => {
  it('says nothing of files when there are none', () => {
    expect(desktopHandoffNotice([])).not.toMatch(/with it|couldn't/);
  });

  it('says which files go with it, and names any that could not be read', () => {
    expect(desktopHandoffNotice(['report.pdf'])).toMatch(/report\.pdf goes with it\./);
    expect(desktopHandoffNotice(['a.png', 'b.pdf'], ['c.png'])).toMatch(/a\.png, b\.pdf go with it\. c\.png couldn't be read: attach it again in the app\./);
  });

  it('reads images as their bytes and documents as their text; a failure is named, not dropped', async () => {
    const image = vi.fn(async (id: string) => {
      if (id === 'gone') throw new Error('404');
      return { mime: 'image/png', data: 'QUJD' };
    });
    const text = vi.fn(async () => ({ filename: 'server-name.pdf', text: 'the text' }));
    const out = await handoffFiles([
      { id: 'i1', mime: 'image/png', kind: 'image', filename: 'shot.png' },
      { id: 'd1', mime: 'application/pdf', kind: 'document', filename: null },
      { id: 'gone', mime: 'image/jpeg', kind: 'image', filename: null },
    ], { image, text });
    expect(out.files).toEqual([
      { kind: 'image', mime: 'image/png', filename: 'shot.png', data: 'QUJD' },
      { kind: 'document', filename: 'server-name.pdf', text: 'the text' },
    ]);
    expect(out.missed).toEqual(['an image']);
  });

  it('says it is the Browser setting that sends the chat to the desktop', () => {
    expect(desktopHandoffNotice([])).toMatch(/^Settings → Browser is set to Run on my desktop/);
  });
});

describe('Use my devices instead', () => {
  it('sends once the switch is saved, if it is still wanted', async () => {
    const send = vi.fn();
    expect(await switchThenSend({ switchToDevices: async () => {}, stillWanted: () => true, send })).toBe('sent');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("doesn't send when the dialog was closed or another chat opened while the switch was out", async () => {
    const send = vi.fn();
    let wanted = true;
    let finish: () => void = () => {};
    const pending = switchThenSend({ switchToDevices: () => new Promise<void>((r) => { finish = r; }), stillWanted: () => wanted, send });
    wanted = false; // the user closed the dialog, or went to another chat
    finish();
    expect(await pending).toBe('dropped');
    expect(send).not.toHaveBeenCalled();
  });

  it("doesn't send when the switch fails", async () => {
    const send = vi.fn();
    expect(await switchThenSend({ switchToDevices: async () => { throw new Error('nope'); }, stillWanted: () => true, send })).toBe('failed');
    expect(send).not.toHaveBeenCalled();
  });
});
