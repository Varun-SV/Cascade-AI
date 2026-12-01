// A rejected key and a network that can't reach the provider printed the same
// "not available or unreachable"; `login` printed only "fetch failed". Fakes
// stand in for every request.
import { describe, expect, it } from 'vitest';
import type { ProviderConfig } from '../types.js';
import { causeOf, cliProviderText, cloudErrorText, diagnoseProvider, explainStartupError, unreachableText } from './net-error.js';

const fetchFailed = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`getaddrinfo ${code} cascadeai.in`), { code }) });
const noProxy: NodeJS.ProcessEnv = {};
const viaProxy: NodeJS.ProcessEnv = { HTTPS_PROXY: 'http://127.0.0.1:9' };

describe('login / cloud errors', () => {
  it('finds the cause under "fetch failed"', () => {
    expect(causeOf(fetchFailed('ENOTFOUND')).code).toBe('ENOTFOUND');
    const happyEyeballs = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new AggregateError([Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })]), {}) });
    expect(causeOf(happyEyeballs).code).toBe('ECONNREFUSED');
  });

  it('names the host and the cause, and the proxy when there is one', () => {
    expect(cloudErrorText(fetchFailed('ENOTFOUND'), 'https://cascadeai.in', noProxy))
      .toBe('Could not reach cascadeai.in: ENOTFOUND (check your network or proxy setting)');
    expect(unreachableText('https://cascadeai.in', fetchFailed('ECONNREFUSED'), viaProxy))
      .toBe('Could not reach cascadeai.in: ECONNREFUSED through proxy http://127.0.0.1:9 (check your network or proxy setting)');
  });

  it('leaves the server\'s own errors as they are', () => {
    expect(cloudErrorText(new Error('Sign-in was denied.'), 'https://cascadeai.in', noProxy)).toBe('Sign-in was denied.');
  });
});

describe('a provider that is "not available or unreachable"', () => {
  const openai: ProviderConfig = { type: 'openai', apiKey: 'test-key-not-real' };
  const fakeFetch = (impl: (url: string, init?: RequestInit) => Promise<Response>) => impl as unknown as typeof fetch;

  it('tells a rejected key (401) from a host it can\'t reach', async () => {
    const seen: string[] = [];
    const rejected = await diagnoseProvider(openai, fakeFetch(async (url) => { seen.push(url); return new Response('{}', { status: 401 }); }), noProxy);
    expect(seen).toEqual(['https://api.openai.com/v1/models']);
    expect(rejected).toBe('the API key was rejected (401). Check it in /settings → Models & keys or the OPENAI_API_KEY environment variable');

    const unreachable = await diagnoseProvider(openai, fakeFetch(async () => { throw fetchFailed('ECONNREFUSED'); }), viaProxy);
    expect(unreachable).toBe('could not reach api.openai.com (ECONNREFUSED through proxy http://127.0.0.1:9)');

    expect(await diagnoseProvider(openai, fakeFetch(async () => new Response('{}', { status: 200 })), noProxy)).toBeNull();
    expect(await diagnoseProvider({ type: 'ollama' }, fakeFetch(async () => { throw new Error('not asked'); }), noProxy)).toBeNull();
  });

  it('puts the reason in the start-up error', async () => {
    const message = 'Configured model "openai:gpt-5" for T1 cannot be used: provider \'openai\' is not available or unreachable. Check that the provider is running and accessible.';
    expect(await explainStartupError(message, [openai], async () => 'the API key was rejected (401)'))
      .toBe('Configured model "openai:gpt-5" for T1 cannot be used: provider \'openai\': the API key was rejected (401).');
    // No reason found: the message stands.
    expect(await explainStartupError(message, [openai], async () => null)).toBe(message);
    expect(await explainStartupError(message, [], async () => null)).toContain("provider 'openai' is not configured");
  });

  it('calls the settings section by its name', () => {
    expect(cliProviderText('re-check the key in Settings > Providers. Provider said: 401')).toBe('re-check the key in /settings → Models & keys. Provider said: 401');
  });
});
