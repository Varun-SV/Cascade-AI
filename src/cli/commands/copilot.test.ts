import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COPILOT_NOTICE, quotaText } from '../../auth/copilot/index.js';
import { connectCopilot, copilotStatusText, disconnectCopilot } from './copilot.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-cli-')); vi.stubEnv('CASCADE_GLOBAL_DIR', dir); });
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true }); });
const quota = { isUnlimitedEntitlement: false, entitlementRequests: 300, usedRequests: 75, remainingPercentage: 75, overageAllowedWithExhaustedQuota: false };

describe('cascade copilot', () => {
  it('says what is left of the plan, and when GitHub would go on and send a bill', () => {
    expect(quotaText('premium_interactions', { ...quota, resetDate: '2027-01-01T00:00:00Z' })).toBe('premium interactions: 75 % left, new on 2027-01-01');
    expect(quotaText('premium_interactions', { ...quota, overageAllowedWithExhaustedQuota: true })).toMatch(/After that GitHub goes on and bills you for it$/);
    expect(quotaText('chat', { ...quota, isUnlimitedEntitlement: true })).toBe('chat: no limit');
    expect(quotaText('chat', { ...quota, remainingPercentage: -3 })).toContain('0 % left');
  });

  it('is plain about not being connected, and about a build that GitHub does not know', async () => {
    vi.stubEnv('CASCADE_COPILOT_CLIENT_ID', '');
    expect(await connectCopilot(() => {})).toMatch(/^Couldn't connect GitHub Copilot: This build of Cascade is not registered/);
    expect(await copilotStatusText()).toMatch(/not connected/);
    expect(await disconnectCopilot()).toMatch(/was not connected/);
  });

  it('says before anything else where what one asks goes, and that GitHub may train on it', () => {
    expect(COPILOT_NOTICE).toMatch(/sent to GitHub and counts against your Copilot plan.*may use it to train its models unless you switch that off: https:\/\/github\.com\/settings\/copilot/);
  });
});
