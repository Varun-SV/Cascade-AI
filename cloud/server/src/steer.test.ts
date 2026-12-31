// Something said to a run that is going on: over the wire to the run, back as it is dealt with, and
// kept with the chat, so that later turns, a shared link and a reconnecting page all know of it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { CloudStore } from './db.js';
import { loadEnv } from './env.js';
import { chatsForMemory } from './memory-build.js';
import { parseChatRunPayload, runChatTurn } from './runs.js';
import { snapshotOf } from './shares.js';
import { RebindableTransport, rememberForReplay, replayAdopted, type LiveRun } from './socket.js';
import { startStubOpenAIServer } from './test-support/stub-openai-server.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); vi.restoreAllMocks(); });

const PLAN = JSON.stringify([{ subtaskId: 'guide', subtaskTitle: 'Guide', description: 'Write the guide', expectedOutput: 'a guide', constraints: [], peerT3Ids: [] }]);

async function server() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-steer-'));
  const store = new CloudStore(path.join(dir, 'cloud.db'));
  cleanup.push(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const user = store.upsertUser({ provider: 'github', providerId: 'alice', email: 'a@example.com', name: 'Alice', avatar: null });
  let release = () => {};
  let begun = () => {};
  const held = new Promise<void>((r) => { release = r; });
  const working = new Promise<void>((r) => { begun = r; });
  let kind = 'change';
  const stub = await startStubOpenAIServer({
    models: ['gpt-4o-mini'],
    answer: async (last) => {
      if (last.startsWith('A team is working')) return `{"wants":"x","kind":"${kind}","for":["all"]}`;
      if (last.startsWith('Self-test')) return '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":""}';
      if (last.startsWith('Decompose')) return PLAN;
      if (last.startsWith('Extract durable')) return '[]';
      if (last.startsWith('Execute the following') && last.includes('Write the guide')) { begun(); await held; return 'An outdoor guide.'; }
      return last.includes('indoors') ? 'An indoor guide.' : 'A guide.';
    },
  });
  cleanup.push(() => stub.close());
  const env = loadEnv({ PORT: '8787', SESSION_SECRET: 'x'.repeat(20), DATA_DIR: dir, WEB_ORIGIN: 'http://localhost:5173', OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787', MAX_COST_PER_RUN_USD: '1' });
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
  const emitted: Array<{ event: string; p: Record<string, unknown> }> = [];
  const handlers = new Map<string, (d: unknown) => void>();
  const wire = { on: (e: string, fn: (d: unknown) => void) => { handlers.set(e, fn); return wire; }, off: (e: string) => { handlers.delete(e); return wire; }, emit: (event: string, p: Record<string, unknown>) => { emitted.push({ event, p }); return true; } };
  const run = { controller: new AbortController(), runId: 'run-1', done: false } as unknown as LiveRun;
  const ask = (prompt: string, more: Record<string, unknown> = {}) => runChatTurn(parseChatRunPayload({
    prompt, runId: 'run-1', forceTier: 'T2', ...more, // As a hosted provider: one on this machine does one thing at a time.
    providers: [{ type: 'openai', baseUrl: stub.url, apiKey: 'test-key' }],
  }), { env, store, userId: user.id, socket: new RebindableTransport(wire as unknown as Socket, (e, p) => rememberForReplay(run, e, p), () => 'run-1') });
  return {
    store, userId: user.id, stub, ask, run, release, working, emitted, sorts: (k: string) => { kind = k; },
    say: (d: Record<string, unknown>) => handlers.get('chat:steer')?.({ runId: 'run-1', ...d }),
    unsay: (d: Record<string, unknown>) => handlers.get('chat:unsteer')?.({ runId: 'run-1', ...d }),
    told: (id: string) => emitted.filter((e) => e.event === 'chat:steered' && e.p['id'] === id).map((e) => e.p['status']),
  };
}

describe('something said to a run that is going on', () => {
  it('answers a progress question while the worker is busy and replays it without changing the conversation', async () => {
    const s = await server();
    const running = s.ask('Write a composting guide');
    await s.working;
    const text = 'What are the managers and workers doing?';
    s.say({ id: 'progress', text });
    const live = s.emitted.find((e) => e.event === 'chat:steered')?.p;
    const replay: unknown[] = [];
    replayAdopted([s.run], { emit: (e: string, p: unknown) => { if (e === 'chat:steered') replay.push(p); return true; } } as never);
    s.release();
    const result = await running;
    expect(live).toMatchObject({ runId: 'run-1', status: 'answered', text, answer: expect.stringMatching(/manager.*worker.*Guide/i) });
    expect(replay).toEqual([live]);
    expect(s.told('progress')).toEqual(['answered']);
    expect(result.steered).toEqual([{ id: 'progress', status: 'answered', text, answer: live!['answer'] }]);
    const saved = s.store.getActivePath(result.conversationId);
    expect(saved[1]?.steered).toEqual(result.steered);
    expect(snapshotOf('t', saved, () => 0).messages[0]!.content).toBe('Write a composting guide');
    await s.ask('Now a title for it', { conversationId: result.conversationId });
    expect(s.stub.bodies.join('\n')).not.toContain(text);
    expect(s.stub.bodies.join('\n')).not.toContain(live!['answer']);
  }, 8_000);

  it('reaches it, is answered as it is dealt with, and stays with the chat', async () => {
    const s = await server();
    const running = s.ask('Write a composting guide');
    await s.working;
    s.say({ id: 'm1', text: 'It is for people composting indoors' });
    await vi.waitFor(() => expect(s.told('m1')).toContain('passed'));
    s.release();
    const got = await running;
    expect(got.output).toBe('An indoor guide.');
    expect(s.told('m1')).toEqual(['sorting', 'passed', 'working', 'done']);
    expect(s.emitted.find((e) => e.event === 'chat:steered')!.p).toMatchObject({ runId: 'run-1', conversationId: got.conversationId, text: 'It is for people composting indoors' });
    const said = [{ id: 'm1', text: 'It is for people composting indoors', status: 'done' }];
    expect(got.steered).toEqual(said);
    // With the answer it went into, for the chat's own page.
    const saved = s.store.getActivePath(got.conversationId);
    expect(saved.map((m) => [m.role, m.content, m.steered])).toEqual([['user', 'Write a composting guide', undefined], ['assistant', 'An indoor guide.', said]]);

    // A later turn is shown what the user had really asked for.
    s.stub.bodies.length = 0;
    await s.ask('Now a title for it', { conversationId: got.conversationId });
    expect(s.stub.bodies.join('\n')).toMatch(/Write a composting guide[^"]*Added while[^"]*It is for people composting indoors/);
    // So is a shared link, and whoever reads the chat for memories.
    expect(snapshotOf('t', saved, () => 0).messages[0]!.content).toMatch(/^Write a composting guide\n\n[\s\S]*- It is for people composting indoors$/);
    expect(chatsForMemory(s.store, s.userId)[0]!.messages[0]!.content).toContain('composting indoors');
  }, 8_000);

  it('is in the answer that replaces the one it went into, and stays with that', async () => {
    const s = await server();
    const running = s.ask('Write a composting guide');
    await s.working;
    s.say({ id: 'm1', text: 'It is for people composting indoors' });
    await vi.waitFor(() => expect(s.told('m1')).toContain('passed'));
    s.sorts('next');
    s.say({ id: 'm2', text: 'Then a tweet about it' });
    await vi.waitFor(() => expect(s.told('m2')).toContain('next'));
    s.release();
    const { conversationId } = await running;
    const [question] = s.store.getActivePath(conversationId);
    s.stub.bodies.length = 0;
    await s.ask('Write a composting guide', { conversationId, regenerateFromUserMessageId: question!.id });
    const asked = s.stub.bodies.join('\n');
    expect(asked).toMatch(/Write a composting guide[^"]*Added while[^"]*It is for people composting indoors/);
    expect(asked).not.toContain('tweet');
    const path = s.store.getActivePath(conversationId);
    expect(path.map((m) => [m.role, m.content])).toEqual([['user', 'Write a composting guide'], ['assistant', expect.any(String)]]);
    expect(path[1]!.steered).toEqual([{ id: 'm1', text: 'It is for people composting indoors', status: 'done' }]);
  }, 8_000);

  it('is kept as the next message when it is not for that run, and no later turn takes it as said', async () => {
    const s = await server();
    s.sorts('next');
    const running = s.ask('Write a composting guide');
    await s.working;
    s.say({ id: 'm1', text: 'Then a tweet about it' });
    s.say({ id: 'm2', text: 'And a poster', as: 'next' });
    await vi.waitFor(() => expect(s.told('m1')).toContain('next'));
    s.release();
    const got = await running;
    expect(got.steered).toEqual([{ id: 'm1', text: 'Then a tweet about it', status: 'next' }, { id: 'm2', text: 'And a poster', status: 'next' }]);
    s.stub.bodies.length = 0;
    await s.ask('Something else', { conversationId: got.conversationId });
    expect(s.stub.bodies.join('\n')).not.toContain('tweet');
    expect(snapshotOf('t', s.store.getActivePath(got.conversationId), () => 0).messages.map((m) => m.content).join()).not.toContain('tweet');
    // Sent or no longer wanted, it is forgotten: by its owner only, and never one that is in an answer.
    const [, answer] = s.store.getActivePath(got.conversationId);
    expect(s.store.takeBack(got.conversationId, 'someone else', 'm1')).toBe(false);
    expect(s.store.getMessageById(answer!.id)!.steered).toHaveLength(2);
    expect(s.store.takeBack(got.conversationId, s.userId, 'm1')).toBe(true);
    expect(s.store.getMessageById(answer!.id)!.steered!.map((m) => m.id)).toEqual(['m2']);
    expect(s.store.takeBack(got.conversationId, s.userId, 'm2')).toBe(true);
    expect(s.store.getMessageById(answer!.id)!.steered).toBeUndefined();
  }, 8_000);

  it('is not sent, nor put behind a later run, by a tab that still has it once it was taken back', async () => {
    const s = await server();
    s.sorts('next');
    const running = s.ask('Write a composting guide');
    await s.working;
    for (const id of ['m1', 'm2']) s.say({ id, text: 'Then a tweet about it' });
    await vi.waitFor(() => expect(s.told('m2')).toContain('next'));
    s.unsay({ id: 'm1' }); // during the run
    s.release();
    const { conversationId } = await running;
    s.store.takeBack(conversationId, s.userId, 'm2'); // and after it
    const [turns, calls] = [s.store.getActivePath(conversationId).length, s.stub.bodies.length];
    for (const id of ['m1', 'm2']) {
      await expect(s.ask('Then a tweet about it', { conversationId, waited: id })).rejects.toThrow(/removed/);
      expect(s.emitted.filter((e) => e.event === 'chat:unsteered').at(-1)!.p).toMatchObject({ conversationId, id }); // that tab lets go of it
    }
    expect([s.store.getActivePath(conversationId).length, s.stub.bodies.length]).toEqual([turns, calls]);
    const later = s.ask('Something else', { conversationId });
    for (const id of ['m1', 'm2', 'm3']) s.say({ id, text: 'Then a tweet about it', as: 'next' });
    expect((await later).steered?.map((m) => m.id)).toEqual(['m3']);
    // Taken back a moment before the answer it was to follow is saved: not kept with that.
    const late = s.store.addMessage({ conversationId, role: 'assistant', content: 'x', steered: [{ id: 'm1', text: 'x', status: 'next' }, { id: 'm4', text: 'y', status: 'done' }] });
    expect(late.steered?.map((m) => m.id)).toEqual(['m4']);
  }, 8_000);

  it('waits until its own turn is saved: a turn that never came about leaves it where it was', async () => {
    const s = await server();
    s.sorts('next');
    const running = s.ask('Write a composting guide');
    await s.working;
    s.say({ id: 'm1', text: 'Then a tweet about it' });
    await vi.waitFor(() => expect(s.told('m1')).toContain('next'));
    s.release();
    const { conversationId } = await running;
    const waiting = () => s.store.getActivePath(conversationId).flatMap((m) => m.steered ?? []).map((m) => m.id);
    const letGo = () => s.emitted.filter((e) => e.event === 'chat:unsteered').map((e) => e.p);
    // Refused at the start: this server has no way to a computer.
    await expect(s.ask('Then a tweet about it', { conversationId, waited: 'm1', workspaceDeviceId: 'laptop' })).rejects.toThrow(/computer/);
    expect([waiting(), letGo()]).toEqual([['m1'], []]);
    await s.ask('Then a tweet about it', { conversationId, waited: 'm1' });
    expect([waiting(), letGo()]).toEqual([[], [{ runId: 'run-1', conversationId, id: 'm1' }]]);
    expect(s.store.getActivePath(conversationId).map((m) => m.content).slice(2, 3)).toEqual(['Then a tweet about it']);
    // A page that was away then is told of it too.
    const page: Array<[string, unknown]> = [];
    replayAdopted([s.run], { emit: (e: string, p: unknown) => { page.push([e, p]); return true; } } as never);
    expect(page.filter(([e]) => e === 'chat:unsteered').map(([, p]) => p)).toEqual([expect.objectContaining({ id: 'm1' })]);
  }, 8_000);

  it('is one turn, whichever tab sends it: a second one with the same list is told so, and starts nothing', async () => {
    const s = await server();
    s.release();
    const { conversationId } = await s.ask('Write a composting guide');
    const turns = () => s.store.getActivePath(conversationId).filter((m) => m.role === 'user').map((m) => m.content);
    // One the server never kept: it can go once, like one it did.
    await s.ask('Then a tweet', { conversationId, waited: 'm1', runId: 'tab-1' });
    const before = [s.stub.bodies.length, s.emitted.length];
    await expect(s.ask('Then a tweet', { conversationId, waited: 'm1', runId: 'tab-2' })).rejects.toThrow(/already/);
    expect(turns()).toEqual(['Write a composting guide', 'Then a tweet']);
    expect(s.stub.bodies).toHaveLength(before[0]!);
    expect(s.emitted.slice(before[1]).filter((e) => e.event === 'chat:unsteered').map((e) => e.p)).toEqual([expect.objectContaining({ id: 'm1', runId: 'tab-2' })]);
    // Both let in at the same moment: the turn is saved once.
    const add = () => s.store.addMessage({ conversationId, role: 'user', content: 'Then a poster', parentId: null, waited: 'm2' });
    add();
    expect(add).toThrow(/already/);
    // The same name in another chat is another message.
    const other = await s.ask('Something else', { waited: 'm1', runId: 'tab-3' });
    expect(other.conversationId).not.toBe(conversationId);
  }, 8_000);

  it('is not put back behind a later run by a tab that does not know it was sent', async () => {
    const s = await server();
    const first = s.ask('Write a composting guide');
    await s.working;
    s.release();
    const { conversationId } = await first;
    await s.ask('Then a tweet', { conversationId, waited: 'm1' });
    const later = s.ask('And a poster', { conversationId });
    s.say({ id: 'm1', text: 'Then a tweet', as: 'next' });
    s.say({ id: 'm3', text: 'And a flyer', as: 'next' });
    expect((await later).steered?.map((m) => m.id)).toEqual(['m3']);
    expect(s.emitted.filter((e) => e.event === 'chat:unsteered').at(-1)!.p).toMatchObject({ id: 'm1' });
  }, 8_000);

  it('is not lost when it comes before the run has got going, and is never taken by another run', async () => {
    const s = await server();
    const running = s.ask('Write a composting guide');
    s.say({ id: 'early', text: 'It is for people composting indoors' });
    s.say({ runId: 'run-2', id: 'other', text: 'Not for this one' });
    s.say({ id: 'empty', text: '  ' });
    s.say({ id: 7, text: 'no name' });
    await s.working;
    s.release();
    expect((await running).steered).toEqual([expect.objectContaining({ id: 'early', status: 'done' })]);
  }, 8_000);

  it('can be taken back, and a page that reconnects is told what stands', async () => {
    const s = await server();
    const running = s.ask('Write a composting guide');
    await s.working;
    s.say({ id: 'm1', text: 'Shorter' });
    s.say({ id: 'm2', text: 'Then a poster', as: 'next' });
    await vi.waitFor(() => expect(s.told('m1')).toContain('passed'));
    s.unsay({ id: 'm1' });
    expect(s.emitted.at(-1)).toMatchObject({ event: 'chat:unsteered', p: { id: 'm1', runId: 'run-1' } });
    s.unsay({ id: 'never heard of' }); // lost on the way, say: the page has it, and wants it gone
    expect(s.emitted.at(-1)).toMatchObject({ event: 'chat:unsteered', p: { id: 'never heard of' } });
    const page: Array<[string, unknown]> = [];
    replayAdopted([s.run], { emit: (e: string, p: unknown) => { page.push([e, p]); return true; } } as never);
    expect(page.filter(([e]) => e === 'chat:steered').map(([, p]) => p)).toEqual([expect.objectContaining({ id: 'm2', status: 'next' })]);
    s.release();
    expect((await running).steered!.map((m) => m.id)).toEqual(['m2']);
  }, 8_000);
});
