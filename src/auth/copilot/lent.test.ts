import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CascadeConfigSchema } from '../../config/schema.js';
import { copilotSignInFor, lendCopilot } from './lent.js';

const of = (accessToken: string) => ({ ready: () => true, token: async () => ({ kind: 'token' as const, accessToken, expiresIn: 28_000 }) });
beforeEach(() => { vi.stubEnv('CASCADE_GLOBAL_DIR', '/nowhere'); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('a sign-in lent to a run', () => {
  it('is the one of the person whose run it is, through the settings of a run, and only until it is taken back', async () => {
    const [ann, bob] = [lendCopilot(of('ghu_ann')), lendCopilot(of('ghu_bob'))];
    const rowOf = (lent: typeof ann) => CascadeConfigSchema.parse({ providers: [lent.row] }).providers[0]!;
    expect((await copilotSignInFor(rowOf(ann)).token()).accessToken).toBe('ghu_ann');
    expect((await copilotSignInFor(rowOf(bob)).token()).accessToken).toBe('ghu_bob');
    // The settings carry a made-up name and no token.
    expect(JSON.stringify([ann.row, bob.row])).not.toContain('ghu_');
    ann.takeBack();
    expect(copilotSignInFor(ann.row).ready()).toBe(false);
    await expect(copilotSignInFor(ann.row).token()).rejects.toMatchObject({ kind: 'sign_in_required' });
    expect(copilotSignInFor(bob.row).ready()).toBe(true);
  });

  it('is nobody\'s for a name that was made up elsewhere, and never the one of the server itself', () => {
    expect(copilotSignInFor({ authToken: 'lent-guess' }).ready()).toBe(false);
    expect(copilotSignInFor({ authToken: '' }).ready()).toBe(false);
  });
});
