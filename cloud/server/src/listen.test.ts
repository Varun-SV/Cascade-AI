// Where the server can be reached. The end-to-end tests run it with a login that asks for no password.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bootstrap } from './index.js';

const freePort = (): Promise<number> => new Promise((resolve) => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address() as AddressInfo; probe.close(() => resolve(port)); });
});

describe('the address the server listens on', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-listen-')); vi.spyOn(console, 'log').mockImplementation(() => undefined); });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

  async function addressWith(host: string | undefined): Promise<string> {
    vi.stubEnv('PORT', String(await freePort()));
    vi.stubEnv('SESSION_SECRET', 'a-secret-for-this-test-only');
    vi.stubEnv('DATA_DIR', dir);
    vi.stubEnv('LISTEN_HOST', host);
    const { httpServer, shutdown } = bootstrap();
    try {
      if (!httpServer.listening) await new Promise((resolve, reject) => { httpServer.once('listening', resolve).once('error', reject); });
      return (httpServer.address() as AddressInfo).address;
    } finally { await shutdown('test'); }
  }

  it('is this computer alone where it is told so, and every one otherwise, as a host needs it', async () => {
    expect(await addressWith('127.0.0.1')).toBe('127.0.0.1');
    expect(['::', '0.0.0.0']).toContain(await addressWith(undefined));
    // An empty line in a .env is not an address.
    expect(['::', '0.0.0.0']).toContain(await addressWith(''));
  });
});
