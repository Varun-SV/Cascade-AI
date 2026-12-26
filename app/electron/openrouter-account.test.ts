import { describe, expect, it, vi } from 'vitest';
import { createOpenRouterAccount, keepOpenRouterKey, type OpenRouterCore, type OpenRouterView } from './openrouter-account';

function account(key: (signal: AbortSignal) => Promise<string>, more: Partial<OpenRouterCore> = {}, keepFails?: string) {
  let kept: string | undefined;
  const views: OpenRouterView[] = [];
  const opened: string[] = [];
  const core: OpenRouterCore = {
    signInToOpenRouterHere: async (signal) => ({ url: 'https://openrouter.ai/auth?code_challenge=x', key: key(signal!) }),
    openRouterAccount: async () => ({ free: true }), openRouterAccountLines: () => ['Free account'], ...more,
  };
  const keep = vi.fn(async (next: string | undefined) => { if (keepFails) throw new Error(keepFails); kept = next; });
  return { views, opened, keep, account: createOpenRouterAccount({ core, key: () => kept, keep, openExternal: (url) => { opened.push(url); }, notify: (view) => { views.push(view); } }) };
}

describe('OpenRouter in the desktop app', () => {
  it('opens the browser, keeps the key, and tells the window only that there is one', async () => {
    const t = account(async () => 'sk-or-v1-mine');
    expect(t.account.status()).toEqual({ connected: false, connecting: false });
    expect(await t.account.connect()).toEqual({ ok: true });
    expect(t.opened).toEqual(['https://openrouter.ai/auth?code_challenge=x']);
    expect(t.keep).toHaveBeenCalledWith('sk-or-v1-mine');
    expect(t.views).toEqual([{ connected: false, connecting: true }, { connected: true, connecting: false }]);
    expect(JSON.stringify([t.views, await t.account.left()])).not.toContain('sk-or');
    await t.account.disconnect();
    expect(t.account.status().connected).toBe(false);
  });

  it('can be stopped, and keeps no key that arrives after that', async () => {
    let arrive!: (key: string) => void;
    const t = account(() => new Promise((done) => { arrive = done; }));
    const first = t.account.connect();
    expect(await t.account.connect()).toMatchObject({ ok: false, error: expect.stringContaining('already') as string });
    await vi.waitFor(() => expect(t.opened).toHaveLength(1));
    t.account.cancel();
    arrive('sk-or-v1-late');
    expect(await first).toEqual({ ok: false, error: 'Stopped.' });
    expect(t.keep).not.toHaveBeenCalled();
  });

  it('says why it did not work', async () => {
    expect(await account(async () => { throw new Error('OpenRouter was not allowed to connect.'); }).account.connect()).toEqual({ ok: false, error: 'OpenRouter was not allowed to connect.' });
    expect(await account(async () => 'k', {}, 'The settings could not be saved.').account.connect()).toEqual({ ok: false, error: 'The settings could not be saved.' });
    const gone = account(async () => 'k', { openRouterAccount: async () => null });
    expect(await gone.account.left()).toMatchObject({ ok: false, error: 'OpenRouter is not connected.' });
    await gone.account.connect();
    expect(await gone.account.left()).toMatchObject({ ok: false, error: expect.stringContaining('Connect again') as string });
  });

  it('uses a key only once it is saved, and goes on with the one before when it could not be', async () => {
    const live = { providers: [{ type: 'openai', apiKey: 'sk' }, { type: 'openrouter', apiKey: 'before' }], autoBias: 'balanced' };
    const apply = (rows: Array<{ type: string; apiKey?: string }>, key: string) => { rows.find((row) => row.type === 'openrouter')!.apiKey = key; };
    const full = async () => { throw new Error('The disk is full.'); };
    await expect(keepOpenRouterKey(live, 'after', { apply, save: full })).rejects.toThrow('The disk is full.');
    await expect(keepOpenRouterKey(live, undefined, { apply, save: full })).rejects.toThrow('The disk is full.');
    expect(live.providers).toEqual([{ type: 'openai', apiKey: 'sk' }, { type: 'openrouter', apiKey: 'before' }]);
    // Another key is saved in the settings meanwhile, and stays.
    const save = vi.fn(async () => { live.providers.push({ type: 'gemini', apiKey: 'g' }); });
    await keepOpenRouterKey(live, 'after', { apply, save });
    expect(save).toHaveBeenCalledWith({ autoBias: 'balanced', providers: [{ type: 'openai', apiKey: 'sk' }, { type: 'openrouter', apiKey: 'after' }] });
    expect(live.providers).toEqual([{ type: 'openai', apiKey: 'sk' }, { type: 'openrouter', apiKey: 'after' }, { type: 'gemini', apiKey: 'g' }]);
    await keepOpenRouterKey(live, undefined, { apply, save: async () => undefined });
    expect(live.providers.map((row) => row.type)).toEqual(['openai', 'gemini']);
  });

  it('opens only the pages it names', async () => {
    const t = account(async () => 'k');
    await t.account.open('privacy');
    expect(await t.account.open('https://evil.example')).toMatchObject({ ok: false });
    expect(await t.account.open('constructor')).toMatchObject({ ok: false });
    expect(t.opened).toEqual(['https://openrouter.ai/settings/privacy']);
  });
});
