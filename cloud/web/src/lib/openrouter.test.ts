import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { goToOpenRouter, takeOpenRouterReturn, withOpenRouterKey } from './openrouter.js';
import { takePendingPrompt } from './pendingPrompt.js';

const at = (path: string) => window.history.replaceState(null, '', path);
beforeEach(() => { sessionStorage.clear(); at('/'); });
afterEach(() => { document.body.innerHTML = ''; });

async function leave(): Promise<URL> {
  const go = vi.fn();
  await goToOpenRouter(go);
  return new URL((go.mock.calls[0] as [string])[0]);
}

describe('signing in to OpenRouter in the page', () => {
  it('leaves with an address to come back to, and keeps the verifier in this tab', async () => {
    const to = await leave();
    expect(to.origin + to.pathname).toBe('https://openrouter.ai/auth');
    expect(to.searchParams.get('callback_url')).toBe(`${window.location.origin}/`);
    at(`/?code=abc&state=${to.searchParams.get('state')}&copilot=x#here`);
    const back = takeOpenRouterReturn();
    expect(back).toMatchObject({ code: 'abc', verifier: expect.stringMatching(/^[\w-]{43}$/) as string });
    expect(to.toString()).not.toContain((back as { verifier: string }).verifier);
    // Neither in the address any more nor good a second time.
    expect(window.location.href).toMatch(/\/\?copilot=x#here$/);
    expect(takeOpenRouterReturn()).toBeNull();
  });

  it('does nothing with a code that it did not ask for', async () => {
    at('/?code=evil&state=guessed');
    expect(takeOpenRouterReturn()).toBeNull();
    const state = (await leave()).searchParams.get('state');
    at('/?code=evil&state=guessed');
    expect(takeOpenRouterReturn()).toBeNull();
    at('/?code=evil');
    expect(takeOpenRouterReturn()).toBeNull();
    // The one that was asked for still counts.
    at(`/?code=good&state=${state}`);
    expect(takeOpenRouterReturn()).toMatchObject({ code: 'good' });
  });

  it('knows a no', async () => {
    await leave();
    at('/?error=access_denied');
    expect(takeOpenRouterReturn()).toBe('refused');
    expect(window.location.search).toBe('');
  });

  it('keeps what was being written for the way back', async () => {
    document.body.innerHTML = '<textarea aria-label="Message Cascade">Plan a trip to Kyoto</textarea>';
    await leave();
    expect(takePendingPrompt()).toBe('Plan a trip to Kyoto');
  });

  it('puts the new key in place of an earlier one, and leaves the others', () => {
    expect(withOpenRouterKey([{ type: 'openrouter', apiKey: 'old' }, { type: 'openai', apiKey: 'sk' }], 'new')).toEqual([{ type: 'openai', apiKey: 'sk' }, { type: 'openrouter', apiKey: 'new' }]);
  });
});
