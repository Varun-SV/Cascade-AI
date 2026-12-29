// What a quick answer is told of the chat it is in, on the hosted site.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { CloudStore } from './db.js';
import type { CloudEnv } from './env.js';
import { parseChatRunPayload, runChatTurn } from './runs.js';
import { startStubOpenAIServer, type StubOpenAIServer } from './test-support/stub-openai-server.js';

// Nobody answers at this address, so that no session with a connected service is opened.
const wired = vi.hoisted(() => vi.fn(async () => [{ name: 'Gmail', transport: 'http' as const, url: 'http://127.0.0.1:1/mcp' }]));
vi.mock('./mcp-oauth.js', async (original) => ({ ...(await original<object>()), resolveRunMcpServers: wired }));

describe('a quick answer in a chat with a connected service, and the web off', () => {
  let dir: string;
  let store: CloudStore;
  let stub: StubOpenAIServer;
  beforeEach(async () => {
    wired.mockClear();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-fast-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    stub = await startStubOpenAIServer();
  });
  afterEach(async () => { store.close(); await stub.close(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

  const told = async (more: object) => {
    const env = { PORT: 0, SESSION_SECRET: 'x'.repeat(20), DATA_DIR: dir, WEB_ORIGIN: 'http://localhost:5173', OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787', CLOUD_DEV_BYPASS: false, MAX_COST_PER_RUN_USD: 1 } as CloudEnv;
    const user = store.upsertUser({ provider: 'dev', providerId: 'tester', email: null, name: 'Tester', avatar: null });
    store.addMcpServer({ userId: user.id, name: 'Gmail', url: 'https://mcp.example.com' });
    const payload = parseChatRunPayload({ prompt: 'What can you do', webSearch: false, providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'k', model: 'stub-model' }], ...more });
    await runChatTurn(payload, { env, store, userId: user.id, socket: { id: 's', connected: true, emit: () => true, on: () => {}, off: () => {} } as unknown as Socket });
    expect(stub.bodies).toHaveLength(1);
    return stub.bodies[0]!;
  };

  it('does not look at the service where Fast answer is on, and says so instead of that there is none', async () => {
    const words = await told({ fastAnswer: true });
    expect(wired).not.toHaveBeenCalled();
    expect(words).toContain('connected services for one, can\'t be seen from this reply');
    expect(words).toContain('Fast answer has to be off');
    expect(words).not.toMatch(/No tools are switched on|is not switched on here|search the web/);
  });

  it('goes by what is there otherwise, and takes nothing that is missing for impossible', async () => {
    const words = await told({});
    expect(wired).toHaveBeenCalledTimes(1);
    expect(words).toContain('What is not in this list may have to be switched on or connected first');
    expect(words).not.toMatch(/Fast answer|No tools are switched on|search the web/);
  });
});
