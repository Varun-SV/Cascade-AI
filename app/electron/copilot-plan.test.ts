import { describe, expect, it, vi } from 'vitest';
import { createCopilotPlan, type CopilotCore, type CopilotStep, type CopilotView } from './copilot-plan';

function plan(connect: (onStep: (step: CopilotStep) => void, signal: AbortSignal) => Promise<string>, more: Partial<CopilotCore> = {}) {
  let login: string | undefined;
  const views: CopilotView[] = [];
  const opened: string[] = [];
  const onChanged = vi.fn();
  const core: CopilotCore = {
    copilotClientId: () => 'Iv1', copilotUsable: () => login !== undefined, readCopilotAccount: () => (login ? { login } : undefined),
    connectCopilotHere: async (onStep, signal) => (login = await connect(onStep, signal!)),
    disconnectCopilotHere: async () => { login = undefined; return true; }, copilotQuotas: async () => ['chat: no limit'], ...more,
  };
  return { views, opened, onChanged, plan: createCopilotPlan({ core, openExternal: (url) => { opened.push(url); }, onChanged, notify: (view) => { views.push(structuredClone(view)); } }) };
}

describe('GitHub Copilot in the desktop app', () => {
  it('shows the code, then how much has arrived, then who is connected', async () => {
    const t = plan(async (onStep) => {
      onStep({ code: 'WDJB-MJHT', url: 'https://github.com/login/device' });
      onStep({ signedInAs: 'octo' });
      for (let i = 1; i <= 1000; i++) onStep({ fetched: i / 1000 });
      return 'octo';
    });
    expect(t.plan.status()).toEqual({ offered: true, login: null, ready: false, connecting: null });
    expect(await t.plan.connect()).toEqual({ ok: true });
    expect(t.views.map((v) => v.connecting?.code).filter(Boolean)).toEqual(['WDJB-MJHT']);
    // The window hears of each hundredth part, not of every piece.
    const shares = t.views.flatMap((v) => v.connecting?.fetched ?? []);
    expect(shares.length).toBeLessThanOrEqual(102);
    expect(shares.at(-1)).toBe(1);
    expect(t.views.at(-1)).toEqual({ offered: true, login: 'octo', ready: true, connecting: null });
    expect(t.onChanged).toHaveBeenCalledOnce();
    expect(await t.plan.quotas()).toEqual({ ok: true, lines: ['chat: no limit'] });
    await t.plan.disconnect();
    expect(t.plan.status()).toMatchObject({ login: null, ready: false });
  });

  it('can be stopped, says why it failed, and does not run twice at once', async () => {
    const waiting = plan((_, signal) => new Promise((_done, no) => { signal.addEventListener('abort', () => no(signal.reason as Error)); }));
    const first = waiting.plan.connect();
    expect(await waiting.plan.connect()).toMatchObject({ ok: false, error: expect.stringContaining('already') as string });
    waiting.plan.cancel();
    expect(await first).toEqual({ ok: false, error: 'Stopped.' });
    expect(waiting.plan.status().connecting).toBeNull();
    expect(await plan(async () => { throw new Error('The sign-in was cancelled at GitHub.'); }).plan.connect()).toEqual({ ok: false, error: 'The sign-in was cancelled at GitHub.' });
  });

  it('is not offered in a build that GitHub does not know, and opens only the pages it names', async () => {
    const t = plan(async () => 'octo', { copilotClientId: () => '' });
    expect(t.plan.status().offered).toBe(false);
    await t.plan.open('usage');
    expect(await t.plan.open('https://evil.example')).toMatchObject({ ok: false });
    expect(await t.plan.open('constructor')).toMatchObject({ ok: false });
    expect(t.opened).toEqual(['https://github.com/settings/copilot']);
  });
});
