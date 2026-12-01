import { describe, expect, it, vi } from 'vitest';
import { applyChromiumProxy, proxyLoginAnswer, type ChromiumProxy } from './proxy-session';
import { chromiumProxyConfig } from '../../src/utils/proxy';

const proxy: ChromiumProxy = { proxyRules: 'http://p.corp:3128', proxyBypassRules: 'localhost', host: 'p.corp', port: 3128, username: 'ann', password: 'pw' };

describe('the Proxy setting on Electron sessions', () => {
  it('sets the proxy on every session, and restores the system proxy when there is none', async () => {
    const a = { setProxy: vi.fn(async () => {}) };
    const b = { setProxy: vi.fn(async () => {}) };
    await applyChromiumProxy([a, b], proxy);
    expect(a.setProxy).toHaveBeenCalledWith({ proxyRules: 'http://p.corp:3128', proxyBypassRules: 'localhost' });
    expect(b.setProxy).toHaveBeenCalledTimes(1);
    await applyChromiumProxy([a], null);
    expect(a.setProxy).toHaveBeenLastCalledWith({ mode: 'system' });
  });

  it('answers only the configured proxy\'s own login', () => {
    const now = () => proxy;
    expect(proxyLoginAnswer(now, { isProxy: true, host: 'P.corp', port: 3128 })).toEqual({ username: 'ann', password: 'pw' });
    expect(proxyLoginAnswer(now, { isProxy: false, host: 'p.corp', port: 3128 })).toBeNull();
    expect(proxyLoginAnswer(now, { isProxy: true, host: 'evil.example', port: 3128 })).toBeNull();
    expect(proxyLoginAnswer(() => null, { isProxy: true, host: 'p.corp', port: 3128 })).toBeNull();
    expect(proxyLoginAnswer(() => ({ ...proxy, username: undefined }), { isProxy: true, host: 'p.corp', port: 3128 })).toBeNull();
  });

  it('builds Chromium rules from the setting or the environment', () => {
    const fromSetting = chromiumProxyConfig({}, { url: 'http://ann:pw@p.corp:3128', noProxy: 'internal.corp, 10.0.0.0/8' });
    expect(fromSetting).toMatchObject({ proxyRules: 'http://p.corp:3128', host: 'p.corp', port: 3128, username: 'ann', password: 'pw' });
    expect(fromSetting?.proxyBypassRules.split(',')).toEqual(expect.arrayContaining(['localhost', '127.0.0.1', 'internal.corp', '*.internal.corp', '10.0.0.0/8']));
    const fromEnv = chromiumProxyConfig({ HTTPS_PROXY: 'http://e.corp:8080', NO_PROXY: '.lan' }, undefined);
    expect(fromEnv).toMatchObject({ proxyRules: 'http://e.corp:8080', port: 8080 });
    expect(fromEnv?.username).toBeUndefined();
    expect(fromEnv?.proxyBypassRules.split(',')).toContain('*.lan');
    expect(chromiumProxyConfig({}, undefined)).toBeNull();
  });
});
