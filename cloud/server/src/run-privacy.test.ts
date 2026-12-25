// What the server keeps of a run: the chat, for its owner, and nothing beside it. Not in its
// log, and not in a record on its disk that a deleted chat would leave behind.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { CloudStore } from './db.js';
import { loadEnv } from './env.js';
import { describeRunFailure, describeRunLog, parseChatRunPayload, runChatTurn } from './runs.js';
import { RebindableTransport } from './socket.js';
import { startStubOpenAIServer } from './test-support/stub-openai-server.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); vi.restoreAllMocks(); });

async function server(say?: (last: string) => string | undefined) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-run-privacy-'));
  const store = new CloudStore(path.join(dir, 'cloud.db'));
  cleanup.push(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const user = store.upsertUser({ provider: 'github', providerId: 'alice', email: 'a@example.com', name: 'Alice', avatar: null });
  // A model that plans, works and checks, with the subject of the request in all it says.
  const stub = await startStubOpenAIServer({
    answer: (last) => {
      const said = say?.(last);
      if (said) return said;
      const subject = /MARMALADE/.test(last) ? 'MARMALADE' : 'something else';
      if (last.startsWith('Self-test')) return '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":""}';
      if (last.startsWith('Analyze this task and create an execution plan')) return JSON.stringify({
        complexity: 'Complex', reasoning: 'one part',
        sections: [{ sectionId: 's', sectionTitle: `Price of ${subject}`, description: `Price ${subject}`, expectedOutput: 'a price', constraints: [], dependsOn: [], t3Subtasks: [{ subtaskId: 'a', subtaskTitle: `Price ${subject}`, description: `Price ${subject}`, expectedOutput: 'a price', constraints: [], peerT3Ids: [], dependsOn: [] }] }],
      });
      if (last.startsWith('You check finished work against')) return 'APPROVED';
      if (last.startsWith('Decompose')) return JSON.stringify([{ subtaskId: 'a', subtaskTitle: `Price ${subject}`, description: `Price ${subject}`, expectedOutput: 'a price', constraints: [], peerT3Ids: [] }]);
      return `${subject} costs 5.`;
    },
  });
  cleanup.push(() => stub.close());
  const env = loadEnv({
    PORT: '8787', SESSION_SECRET: 'x'.repeat(20), DATA_DIR: dir, WEB_ORIGIN: 'http://localhost:5173',
    OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787', MAX_COST_PER_RUN_USD: '1',
  });
  const logged: string[] = [];
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); });
  const streamed: string[] = [];
  const ask = async (prompt: string, forceTier: 'T1' | 'T2' | 'T3', more: Record<string, unknown> = {}) => {
    const wire = { on: () => wire, off: () => wire, emit: (event: string, p?: { text?: string; primary?: boolean }) => { if (event === 'stream:token' && p?.primary) streamed.push(p.text ?? ''); return true; } };
    return runChatTurn(parseChatRunPayload({
      prompt, runId: `run-${prompt.length}`, forceTier, ...more, providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }],
    }), { env, store, userId: user.id, socket: new RebindableTransport(wire as unknown as Socket, () => {}, () => 'r') });
  };
  return { dir, ask, logged, streamed, stub, store, userId: user.id };
}

describe('a run on the server', () => {
  it.each(['T1', 'T2'] as const)('leaves nothing of what it was about in the log (%s)', async (tier) => {
    const s = await server();
    expect((await s.ask('What does MARMALADE cost?', tier)).output).toContain('MARMALADE');
    expect(s.logged.join('\n')).not.toMatch(/MARMALADE/i);
  }, 30_000);

  it('leaves no copy of a picture given to it but the chat\'s own, which goes with the chat', async () => {
    const s = await server();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const own = path.join(s.dir, 'uploaded.png');
    fs.writeFileSync(own, png);
    const { id } = s.store.addAttachment({ userId: s.userId, messageId: null, kind: 'image', mime: 'image/png', path: own });
    await s.ask('What is in this?', 'T2', { attachmentIds: [id] });
    expect(s.stub.bodies.join('\n')).toContain('.cascade/inputs/'); // it was there for the run to look at
    const files = fs.readdirSync(s.dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name));
    expect(files.filter((f) => fs.readFileSync(f).includes(png))).toEqual([own]);
  }, 30_000);

  it('leaves no record of it on disk but the chat, and tells later chats nothing of it', async () => {
    const s = await server();
    await s.ask('What does MARMALADE cost?', 'T2');
    const kept = fs.readdirSync(path.join(s.dir, 'tenant-state', s.userId), { recursive: true }).map(String);
    // Which models no longer answer, which says nothing of the run, is all it may leave.
    expect(kept.filter((f) => !/^dead-models/.test(f))).toEqual([]);
    s.stub.bodies.length = 0;
    await s.ask('Plan a birthday for ten', 'T1');
    expect(s.stub.bodies.length).toBeGreaterThan(0);
    expect(s.stub.bodies.join('\n')).not.toContain('MARMALADE');
  }, 30_000);
});

describe('what a run answers', () => {
  it('is shown and saved as the model wrote it, though it speaks of a settings page as the engine does', async () => {
    const said = 'Check in Settings > Providers that the key is there, or Add an API key in Settings > Providers.';
    const s = await server((last) => (last.includes('my own app') && !last.startsWith('Self-test') ? said : undefined));
    const got = await s.ask('Write the help text for the key page of my own app', 'T3');
    expect(got.output).toBe(said);
    expect(s.streamed.join('')).toBe(said);
    const saved = s.store.getMessages(got.conversationId).filter((m) => m.role === 'assistant').map((m) => m.content);
    expect(saved).toEqual([said]);
  }, 30_000);
});

describe('what the server logs of a run', () => {
  it('is the diagnostics about its own working, never a line an agent wrote', () => {
    expect(describeRunLog({ level: 'warn', message: 'Provider openai has no working key.' })).toBe('warn: Provider openai has no working key.');
    expect(describeRunLog({ tierId: 'T3_1', role: 'T3', message: 'T3 executing subtask: Price MARMALADE' })).toBeNull();
    expect(describeRunLog('[privacy] Written by a local-only subtask: diary.md')).toBeNull();
  });

  it('is where a failure happened and its reason, not the work it carried', () => {
    const err = Object.assign(new Error(`400 bad request\n${'x'.repeat(2000)}`), { partialOutput: 'MARMALADE costs 5' });
    const line = describeRunFailure(err);
    expect(line).toContain('400 bad request');
    expect(line).toContain('run-privacy.test');
    expect(line).not.toContain('MARMALADE');
    expect(line).not.toContain('x'.repeat(400));
    expect(describeRunFailure('plain')).toBe('plain');
  });
});
