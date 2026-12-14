import { describe, expect, it } from 'vitest';
import { MAX_FILE_BYTES, MAX_INPUT_CHARS, MAX_JSON_CHARS, isRunnerHello, isSandboxPath, parseAppToRunner, parseRunnerToApp, runnerHello } from './runnerProtocol';

const TOOLS = ['shell', 'file_read'];

describe('the messages between the app and the Python runner', () => {
  it('lets the runner take only the app\'s run control: boot, a call of its own tools, a file list, a read', () => {
    expect(parseAppToRunner({ type: 'boot' }, TOOLS)).toEqual({ type: 'boot' });
    expect(parseAppToRunner({ type: 'call', id: 'c1', tool: 'shell', input: '{"command":"ls"}' }, TOOLS)).toEqual({ type: 'call', id: 'c1', tool: 'shell', input: '{"command":"ls"}' });
    expect(parseAppToRunner({ type: 'files', id: 'c22' }, TOOLS)).toEqual({ type: 'files', id: 'c22' });
    expect(parseAppToRunner({ type: 'read', id: 'c3', path: 'out/chart.png' }, TOOLS)).toEqual({ type: 'read', id: 'c3', path: 'out/chart.png' });
    for (const bad of [
      null, 'boot', [], { type: 'boot', url: 'https://x' }, { type: 'boot', indexURL: '/x/' },
      { type: 'call', id: 'c1', tool: 'fetch', input: '{}' }, { type: 'call', id: 'x1', tool: 'shell', input: '{}' },
      { type: 'call', id: 'c1', tool: 'shell', input: {} }, { type: 'call', id: 'c1', tool: 'shell', input: '{}', extra: 1 },
      { type: 'call', id: 'c1', tool: 'shell', input: 'x'.repeat(MAX_INPUT_CHARS + 1) },
      { type: 'read', id: 'c1', path: '../etc/passwd' }, { type: 'read', id: 'c1', path: '/etc/passwd' }, { type: 'read', id: 'c1', path: 'a/../../b' },
      { type: 'read', id: 'c1', path: 'a\0b' }, { type: 'read', id: 'c1', path: '' }, { type: 'fetch', id: 'c1', url: 'https://x' },
      Object.create({ type: 'boot' }),
    ]) expect(parseAppToRunner(bad, TOOLS), JSON.stringify(bad)).toBeNull();
  });

  it('lets the app take only the runner\'s replies, of the right shape and size', () => {
    expect(parseRunnerToApp({ type: 'ready', protocol: 1 })).toEqual({ type: 'ready', protocol: 1 });
    expect(parseRunnerToApp({ type: 'booted', packages: ['numpy'] })).toEqual({ type: 'booted', packages: ['numpy'] });
    expect(parseRunnerToApp({ type: 'result', id: 'c1', json: '{}' })).toEqual({ type: 'result', id: 'c1', json: '{}' });
    expect(parseRunnerToApp({ type: 'read', id: 'c1', bytes: new Uint8Array([1]) })).toMatchObject({ type: 'read', id: 'c1' });
    expect(parseRunnerToApp({ type: 'failed', id: 'c1', error: 'e'.repeat(10_000) })).toEqual({ type: 'failed', id: 'c1', error: 'e'.repeat(4000) });
    expect(parseRunnerToApp({ type: 'stopped', error: 'gone' })).toEqual({ type: 'stopped', error: 'gone' });
    for (const bad of [
      { type: 'ready', protocol: 2 }, { type: 'booted', packages: [1] }, { type: 'result', id: 'c1', json: 'x'.repeat(MAX_JSON_CHARS + 1) },
      { type: 'read', id: 'c1', bytes: [1, 2] }, { type: 'read', id: 'c1', bytes: { byteLength: 1 } }, { type: 'result', id: 'c1', json: '{}', cookie: 'x' },
      { type: 'navigate', url: 'https://x' }, { type: 'result', id: 1, json: '{}' },
    ]) expect(parseRunnerToApp(bad), JSON.stringify(bad).slice(0, 80)).toBeNull();
    expect(parseRunnerToApp({ type: 'read', id: 'c1', bytes: { byteLength: MAX_FILE_BYTES + 1 } })).toBeNull();
  });

  it('knows the hello and a sandbox path', () => {
    expect(isRunnerHello(runnerHello())).toBe(true);
    expect(isRunnerHello({ ...runnerHello(), port: 1 })).toBe(false);
    expect(isRunnerHello({ type: 'cascade-python-runner-hello', protocol: 2 })).toBe(false);
    expect(isSandboxPath('a/b.txt')).toBe(true);
    expect(isSandboxPath('a\\b')).toBe(false);
  });
});
