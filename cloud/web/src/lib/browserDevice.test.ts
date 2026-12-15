import { describe, expect, it } from 'vitest';
import { browserDeviceNote } from './browserDevice.js';

describe('which device a run\'s browser is on', () => {
  it('names the device and its kind', () => {
    expect(browserDeviceNote({ device: { name: 'Old laptop', kind: 'cli' } })).toEqual({
      text: "This run's browser is on “Old laptop” (Cascade CLI). Choose the device in Settings → Browser.", warn: false,
    });
  });

  it('says a chosen device is offline, or that none is online', () => {
    expect(browserDeviceNote({ device: null, chosen: { name: 'Work Chrome' } })?.text).toMatch(/^“Work Chrome”, the device chosen in Settings → Browser, isn't online/);
    expect(browserDeviceNote({ device: null })).toMatchObject({ warn: true, text: expect.stringMatching(/^None of your paired devices is online/) });
  });

  it("says when the run uses this server's own browser instead", () => {
    expect(browserDeviceNote({ device: null, hosted: true })?.text).toMatch(/^None of your paired devices is online, so this run uses this server's browser instead\./);
    expect(browserDeviceNote({ device: null, chosen: { name: 'Work Chrome' }, hosted: true })?.text).toContain("isn't online, so this run uses this server's browser instead.");
  });

  it('ignores anything malformed', () => {
    expect(browserDeviceNote(null)).toBeNull();
    expect(browserDeviceNote({})).toBeNull();
    expect(browserDeviceNote({ device: { name: '' } })).toBeNull();
    expect(browserDeviceNote({ device: { name: 'x'.repeat(200), kind: 'toaster' } })?.text).toContain(`“${'x'.repeat(80)}”.`);
  });
});
