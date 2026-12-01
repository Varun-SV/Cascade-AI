import { describe, expect, it } from 'vitest';
import { COMMANDS_HINT, COMMANDS_LABELS, COMMANDS_OPTIONS } from './commands-setting.js';
import { desktopNoticeStore } from '../../electron/commands-notice.js';
import { UNSANDBOXED_NOTICE } from '../../../src/tools/jail/unsandboxed.js';

describe('the desktop Commands setting', () => {
  it('offers the three choices the core accepts, each in plain words', () => {
    expect(COMMANDS_OPTIONS).toEqual(['sandboxed', 'ask', 'never']);
    expect(COMMANDS_OPTIONS.map((o) => COMMANDS_LABELS[o])).toEqual(['Sandboxed when available', 'Always ask first', 'Never run commands']);
    for (const label of Object.values(COMMANDS_LABELS)) expect(COMMANDS_HINT).toContain(label);
  });

  it('the one-time notice names the control the desktop shows', () => {
    expect(UNSANDBOXED_NOTICE).toContain('Settings → Commands');
  });

  it('the notice flag lives in the app settings', () => {
    let kept: Record<string, unknown> = {};
    const store = desktopNoticeStore(() => kept, (patch) => { kept = { ...kept, ...patch }; });
    expect(store.seen()).toBe(false);
    store.mark();
    expect(kept).toEqual({ commandsNoticeSeen: true });
    expect(desktopNoticeStore(() => kept, () => undefined).seen()).toBe(true);
  });
});
