import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { attachSocket, endOf, RebindableTransport, rememberForReplay, replayAdopted, replaySupervision, resumeAndReplay, type LiveRun, type SocketOptions } from './socket.js';
import { CloudStore } from './db.js';
import type { CloudEnv } from './env.js';
import { createSessionToken, SESSION_COOKIE_NAME } from './auth/session.js';
import { startStubOpenAIServer, type StubOpenAIServer } from './test-support/stub-openai-server.js';
import { parseChatRunPayload, runChatTurn } from './runs.js';
import { offerSandbox } from './sandbox-offer.js';

describe('attachSocket', () => {
  let dir: string;
  let store: CloudStore;
  let httpServer: http.Server;
  let baseUrl: string;
  let env: CloudEnv;
  let stub: StubOpenAIServer | undefined;
  const clients: ClientSocket[] = [];

  function connect(cookie?: string): ClientSocket {
    const client = ioClient(baseUrl, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: cookie ? { Cookie: cookie } : undefined,
    });
    clients.push(client);
    return client;
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-socket-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    env = {
      PORT: 0,
      SESSION_SECRET: 'socket-test-secret-value',
      DATA_DIR: dir,
      WEB_ORIGIN: 'http://localhost:5173',
      OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787',
      GITHUB_CLIENT_ID: undefined,
      GITHUB_CLIENT_SECRET: undefined,
      GOOGLE_CLIENT_ID: undefined,
      GOOGLE_CLIENT_SECRET: undefined,
      CLOUD_DEV_BYPASS: false,
      MAX_COST_PER_RUN_USD: 1,
    };
    httpServer = http.createServer();
    attachSocket(httpServer, env, store);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    store.close();
    await new Promise((resolve) => httpServer.close(resolve));
    // The SDK's fire-and-forget perf/benchmark saves may still be flushing into
    // DATA_DIR as we tear down — retry the cleanup to dodge the ENOTEMPTY race.
    for (let i = 0; i < 4; i++) {
      try { await fs.rm(dir, { recursive: true, force: true }); break; }
      catch { await new Promise((r) => setTimeout(r, 50)); }
    }
    await stub?.close();
    stub = undefined;
  });

  it('rejects a connection with no session cookie', async () => {
    const client = connect();
    const err = await new Promise<Error>((resolve) => client.on('connect_error', resolve));
    expect(err.message).toMatch(/unauthorized/);
  });

  it('rejects a connection with a forged/invalid session cookie', async () => {
    const client = connect(`${SESSION_COOKIE_NAME}=not-a-real-token`);
    const err = await new Promise<Error>((resolve) => client.on('connect_error', resolve));
    expect(err.message).toMatch(/unauthorized/);
  });

  it('authenticates via the session cookie and error-acks an invalid chat:run payload', async () => {
    const user = store.upsertUser({ provider: 'dev', providerId: 'sock', email: null, name: 'Sock', avatar: null });
    const token = createSessionToken({ userId: user.id }, env.SESSION_SECRET);
    const client = connect(`${SESSION_COOKIE_NAME}=${token}`);
    await new Promise<void>((resolve, reject) => {
      client.on('connect', () => resolve());
      client.on('connect_error', reject);
    });

    const ack = await new Promise<{ error?: string }>((resolve) => {
      client.emit('chat:run', { prompt: '', providers: [] }, resolve);
    });
    expect(ack.error).toBeTruthy();
  });

  it('runs a real chat:run against the stub provider and acks the result', async () => {
    stub = await startStubOpenAIServer();
    const user = store.upsertUser({ provider: 'dev', providerId: 'sock-run', email: null, name: 'Runner', avatar: null });
    const token = createSessionToken({ userId: user.id }, env.SESSION_SECRET);
    const client = connect(`${SESSION_COOKIE_NAME}=${token}`);
    await new Promise<void>((resolve, reject) => {
      client.on('connect', () => resolve());
      client.on('connect_error', reject);
    });

    const streamEvents: unknown[] = [];
    client.on('stream:token', (e) => streamEvents.push(e));

    const ack = await new Promise<{ conversationId?: string; output?: string; error?: string }>((resolve) => {
      client.emit(
        'chat:run',
        { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub!.url, apiKey: 'test-key', model: 'stub-model' }] },
        resolve,
      );
    });

    expect(ack.error).toBeUndefined();
    expect(ack.output).toContain('Hello from the stub model.');
    expect(streamEvents.length).toBeGreaterThan(0);
  }, 30_000);

  it('rejects an overlapping chat:run on the same connection', async () => {
    stub = await startStubOpenAIServer();
    const user = store.upsertUser({ provider: 'dev', providerId: 'sock-overlap', email: null, name: 'Overlap', avatar: null });
    const token = createSessionToken({ userId: user.id }, env.SESSION_SECRET);
    const client = connect(`${SESSION_COOKIE_NAME}=${token}`);
    await new Promise<void>((resolve, reject) => {
      client.on('connect', () => resolve());
      client.on('connect_error', reject);
    });

    const payload = { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] };

    // Fire both without awaiting the first — checkDailyLimit/beginRun
    // (entitlements.ts) run synchronously before Cascade's first `await`,
    // so the second call reliably observes the per-user concurrency guard
    // regardless of timing.
    const firstAck = new Promise((resolve) => client.emit('chat:run', payload, resolve));
    const secondAck = await new Promise<{ error?: string }>((resolve) => client.emit('chat:run', payload, resolve));

    expect(secondAck.error).toMatch(/run\(s\) in progress/);
    await firstAck;
  }, 30_000);
});

describe('attachSocket — a dropped connection does not kill the run', () => {
  // Reported symptom: "I tried stopping it myself, navigating outside the page,
  // and leaving it to run, and in all three cases the response just died."
  // Only the first of those is a cancellation. `disconnect` also fires on a
  // missed heartbeat and on a proxy idle-timeout, and it aborted the run
  // outright — so a run that took longer than one network hiccup could not
  // finish, however healthy it was. The client reconnects, but as a NEW socket,
  // so nothing revived the run.
  let dir: string;
  let store: CloudStore;
  let httpServer: http.Server;
  let baseUrl: string;
  let env: CloudEnv;
  let stub: StubOpenAIServer | undefined;
  const clients: ClientSocket[] = [];

  async function start(graceMs: number, more: SocketOptions = {}): Promise<void> {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-grace-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    env = {
      PORT: 0,
      SESSION_SECRET: 'socket-grace-secret-value',
      DATA_DIR: dir,
      WEB_ORIGIN: 'http://localhost:5173',
      OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787',
      GITHUB_CLIENT_ID: undefined,
      GITHUB_CLIENT_SECRET: undefined,
      GOOGLE_CLIENT_ID: undefined,
      GOOGLE_CLIENT_SECRET: undefined,
      CLOUD_DEV_BYPASS: false,
      MAX_COST_PER_RUN_USD: 1,
    };
    httpServer = http.createServer();
    attachSocket(httpServer, env, store, { reconnectGraceMs: graceMs, ...more });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
  }

  /**
   * `clientId` is the TAB identity a reconnect is matched on — the same tab
   * coming back passes the same one. Tests that model a different tab pass a
   * different one, and a test that models a client too old to send one passes
   * `undefined`.
   */
  function connect(cookie: string, tab: string | null = 'tab-a'): ClientSocket {
    const client = ioClient(baseUrl, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: { Cookie: cookie },
      auth: tab ? { clientId: tab } : {},
    });
    clients.push(client);
    return client;
  }

  const connected = (c: ClientSocket) =>
    new Promise<void>((resolve, reject) => { c.on('connect', () => resolve()); c.on('connect_error', reject); });

  /** The persisted assistant reply for a conversation, or '' if there is none. */
  function assistantReply(conversationId: string): string {
    const rows = store.getMessages(conversationId) as Array<{ role: string; content: string }>;
    return rows.filter((r) => r.role === 'assistant').map((r) => r.content).join('');
  }

  /** Poll until `predicate` holds or the budget runs out. */
  async function until(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 25));
    }
    return predicate();
  }

  afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    store.close();
    await new Promise((resolve) => httpServer.close(resolve));
    for (let i = 0; i < 4; i++) {
      try { await fs.rm(dir, { recursive: true, force: true }); break; }
      catch { await new Promise((r) => setTimeout(r, 50)); }
    }
    await stub?.close();
    stub = undefined;
  });

  it('tells the person\'s browsers when a longer run is done, also with the tab closed', async () => {
    const notify = vi.fn(async () => {});
    await start(5_000, { notifier: { notify }, worthTellingMs: 300 });
    stub = await startStubOpenAIServer({ delayMs: 600 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'told', email: null, name: 'T', avatar: null });
    const client = connect(`${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`);
    await connected(client);
    const provider = { type: 'openai-compatible', baseUrl: stub.url, apiKey: 'k', model: 'stub-model' };
    client.emit('chat:run', { prompt: 'Hello there', fastAnswer: true, providers: [provider] });
    await until(() => stub!.bodies.length > 0, 5_000);
    client.close();
    expect(await until(() => notify.mock.calls.length > 0, 10_000)).toBe(true);
    const [chat] = store.listConversations(user.id);
    expect(notify).toHaveBeenCalledExactlyOnceWith(user.id, { title: chat!.title, body: 'Your answer is ready.', conversationId: chat!.id });
  });

  it('gives a run whose tab is gone for good to the person\'s next one, but not to another tab of theirs', async () => {
    await start(20_000, { abandonedAfterMs: 300 });
    stub = await startStubOpenAIServer({ delayMs: 2_500 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'back', email: null, name: 'B', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;
    const open = async (tab: string) => {
      const c = connect(cookie, tab);
      const resumed = new Promise<{ active: number; active_runs: Array<{ runId: string }> }>((r) => c.on('run:resumed', r));
      await connected(c);
      return { c, resumed: await resumed };
    };
    const first = await open('tab-a');
    first.c.emit('chat:run', { runId: 'r1', prompt: 'Hello there', fastAnswer: true, providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'k', model: 'stub-model' }] });
    await until(() => stub!.bodies.length > 0, 5_000);
    first.c.close();
    // At once it may only be a lost connection: another tab gets nothing.
    const early = await open('tab-b');
    expect(early.resumed.active).toBe(0);
    await new Promise((r) => setTimeout(r, 400));
    // With that tab open, still nothing: tab A could come back for it.
    const beside = await open('tab-c');
    expect(beside.resumed.active).toBe(0);
    early.c.close();
    beside.c.close();
    await new Promise((r) => setTimeout(r, 100));
    const next = await open('tab-d');
    expect(next.resumed.active_runs).toMatchObject([{ runId: 'r1' }]);
    const done = new Promise<{ runId: string }>((r) => next.c.on('session:complete', r));
    expect(await done).toMatchObject({ runId: 'r1' });
  });

  it('takes what waits in a chat off the list in every tab of its owner, once it is taken back or sent', async () => {
    await start(5_000);
    stub = await startStubOpenAIServer();
    const [me, other] = ['me', 'other'].map((name) => store.upsertUser({ provider: 'dev', providerId: name, email: null, name, avatar: null }));
    const chat = store.createConversation(me!.id, 'Guide').id;
    const open = async (user: { id: string }, tab: string) => {
      const c = connect(`${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`, tab);
      const gone: Array<{ id: string; conversationId: string }> = [];
      c.on('chat:unsteered', (p) => gone.push(p));
      await connected(c);
      return { c, gone };
    };
    const [a, b, theirs] = [await open(me!, 'a'), await open(me!, 'b'), await open(other!, 'c')];
    const provider = { type: 'openai-compatible', baseUrl: stub.url, apiKey: 'k', model: 'stub-model' };
    const send = (waited: string) => a.c.timeout(10_000).emitWithAck('chat:run', { prompt: 'Then a tweet', fastAnswer: true, conversationId: chat, waited, providers: [provider] });
    theirs.c.emit('chat:unsteer', { conversationId: chat, id: 'm2' }); // not theirs to take back
    a.c.emit('chat:unsteer', { conversationId: chat, id: 'm1' });
    a.c.emit('chat:unsteer', { conversationId: chat, id: 7 });
    expect(await until(() => b.gone.length > 0, 3_000)).toBe(true);
    expect(await send('m1')).toMatchObject({ error: expect.stringMatching(/removed/) });
    expect(await send('m2')).toMatchObject({ output: expect.stringContaining('Hello') });
    expect(await until(() => b.gone.some((g) => g.id === 'm2'), 3_000)).toBe(true);
    expect(new Set(b.gone.map((g) => `${g.conversationId === chat} ${g.id}`))).toEqual(new Set(['true m1', 'true m2']));
    expect(theirs.gone).toEqual([]);
  }, 20_000);

  it('counts an answer as new until somebody looks, and lets their other tabs know, but not a run that never began', async () => {
    await start(5_000);
    stub = await startStubOpenAIServer();
    const broken = await startStubOpenAIServer({ failCompletion: true });
    const [me, other] = ['me', 'other'].map((name) => store.upsertUser({ provider: 'dev', providerId: name, email: null, name, avatar: null }));
    const chat = store.createConversation(me!.id, 'Guide').id;
    const open = async (user: { id: string }, tab: string) => {
      const c = connect(`${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`, tab);
      const heard = { changes: 0 };
      c.on('chats:changed', () => { heard.changes += 1; });
      await connected(c);
      return { c, heard };
    };
    const [a, b, theirs] = [await open(me!, 'a'), await open(me!, 'b'), await open(other!, 'c')];
    const run = (over: object) => a.c.timeout(10_000).emitWithAck('chat:run', { prompt: 'Hello there', fastAnswer: true, conversationId: chat, providers: [{ type: 'openai-compatible', baseUrl: stub!.url, apiKey: 'k', model: 'stub-model' }], ...over });
    const listed = () => store.listConversations(me!.id)[0]!;

    expect(await run({ prompt: '' })).toMatchObject({ error: expect.any(String) });
    expect(listed()).toMatchObject({ unseen: false });
    expect(await run({})).toMatchObject({ output: expect.stringContaining('Hello') });
    expect(listed()).toMatchObject({ unseen: true, said: expect.stringContaining('Hello') });
    expect(await until(() => b.heard.changes === 1, 3_000)).toBe(true);
    const { activeLeafId } = listed();
    // Not theirs, and one that somebody looked at before this answer came.
    expect([store.setSeen(other!.id, [{ id: chat, leaf: activeLeafId }]), store.setSeen(me!.id, [{ id: chat, leaf: store.getMessages(chat)[0]!.id }])]).toEqual([false, false]);
    expect(listed().unseen).toBe(true);
    expect([1, 2].map(() => store.setSeen(me!.id, [{ id: chat, leaf: activeLeafId }]))).toEqual([true, false]);
    expect(listed()).toMatchObject({ unseen: false });
    expect(listed().said).toBeUndefined();

    expect(await run({ providers: [{ type: 'openai-compatible', baseUrl: broken.url, apiKey: 'k', model: 'stub-model' }] })).toMatchObject({ error: expect.any(String) });
    expect(listed()).toMatchObject({ unseen: true, failed: true });
    expect([a.heard.changes, theirs.heard.changes]).toEqual([0, 0]);
    await broken.close();
  }, 30_000);

  it('does not tell of a quick answer, nor of a run the person stopped', async () => {
    const notify = vi.fn(async () => {});
    await start(5_000, { notifier: { notify }, worthTellingMs: 200 });
    stub = await startStubOpenAIServer({ delayMs: 1_000 });
    const quick = await startStubOpenAIServer();
    const user = store.upsertUser({ provider: 'dev', providerId: 'quiet', email: null, name: 'Q', avatar: null });
    const client = connect(`${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`);
    await connected(client);
    const run = (url: string) => client.timeout(10_000).emitWithAck('chat:run', { prompt: 'Hello there', fastAnswer: true, providers: [{ type: 'openai-compatible', baseUrl: url, apiKey: 'k', model: 'stub-model' }] });
    const stopped = run(stub.url);
    await until(() => stub!.bodies.length > 0, 5_000);
    await new Promise((r) => setTimeout(r, 250));
    client.emit('chat:stop', {});
    await stopped;
    // Model lists are remembered by now, so this one is as quick as an answer gets.
    const began = Date.now();
    await run(quick.url);
    if (Date.now() - began < 200) expect(notify).not.toHaveBeenCalled();
    else expect(notify.mock.calls.length).toBeLessThanOrEqual(1);
    await quick.close();
  });

  it('finishes and persists a run whose socket dropped and came back', async () => {
    await start(5_000);
    stub = await startStubOpenAIServer({ delayMs: 1_200 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-ok', email: null, name: 'Grace', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const first = connect(cookie);
    await connected(first);

    let conversationId = '';
    first.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      (ack: { conversationId?: string }) => { conversationId = ack?.conversationId ?? ''; },
    );

    // Drop the connection while the provider is still streaming — the blip.
    await new Promise((r) => setTimeout(r, 300));
    first.close();

    // The client comes back, as Socket.IO's own reconnection does: a new socket.
    await new Promise((r) => setTimeout(r, 100));
    await connected(connect(cookie));

    // The run must still land. Its events went to the dead socket, but the
    // assistant message is persisted before any of them are emitted, so the
    // answer is on the conversation — which is what the reconnected client
    // re-reads.
    const conversations = store.listConversations(user.id) as Array<{ id: string }>;
    expect(conversations.length).toBe(1);
    const cid = conversationId || conversations[0]!.id;

    const landed = await until(() => assistantReply(cid).includes('Hello from the stub model.'), 15_000);
    expect(landed).toBe(true);
  }, 30_000);

  it('still abandons the run when nobody comes back', async () => {
    // The budget guarantee the original abort existed to provide. Holding a run
    // for a client that is genuinely gone would spend tokens nobody reads.
    await start(150);
    stub = await startStubOpenAIServer({ delayMs: 3_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-gone', email: null, name: 'Gone', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const only = connect(cookie);
    await connected(only);
    only.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* the ack cannot arrive: this socket is about to go */ },
    );

    await new Promise((r) => setTimeout(r, 300));
    only.close();

    // Past the grace window with no reconnect, the run is aborted, so the
    // stub's full reply never makes it into the transcript.
    await new Promise((r) => setTimeout(r, 1_500));
    const conversations = store.listConversations(user.id) as Array<{ id: string }>;
    const reply = conversations.length ? assistantReply(conversations[0]!.id) : '';
    expect(reply).not.toContain('Hello from the stub model.');
  }, 30_000);

  it('lets the socket that replaced the original stop the run it inherited', async () => {
    // Holding the run across a blip is only half of it: the replacement socket
    // has to OWN it. Clearing the grace timer without moving the controllers
    // into the new connection's activeRuns left `chat:stop` with nothing to
    // abort, so the user's Stop button silently did nothing for the rest of
    // that run.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 3_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-stop', email: null, name: 'Stop', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const first = connect(cookie);
    await connected(first);
    first.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* bound to a socket that is about to go */ },
    );

    await new Promise((r) => setTimeout(r, 300));
    first.close();
    await new Promise((r) => setTimeout(r, 100));

    const second = connect(cookie);
    await connected(second);
    second.emit('chat:stop');

    // Past the stub's delay: a run that was genuinely stopped never gets the
    // reply written, and one the Stop missed does.
    await new Promise((r) => setTimeout(r, 3_500));
    const conversations = store.listConversations(user.id) as Array<{ id: string }>;
    const reply = conversations.length ? assistantReply(conversations[0]!.id) : '';
    expect(reply).not.toContain('Hello from the stub model.');
  }, 30_000);

  it('re-arms the grace window when the replacement socket drops too', async () => {
    // The worse half of the same defect. A second disconnect saw an empty
    // activeRuns, returned early, and started NO timer — so a run that
    // survived one blip could then spend without any remaining way to stop it,
    // which is the exact guarantee the grace window was bounded to preserve.
    await start(800);
    stub = await startStubOpenAIServer({ delayMs: 3_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-again', email: null, name: 'Again', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const first = connect(cookie);
    await connected(first);
    first.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* never arrives */ },
    );

    await new Promise((r) => setTimeout(r, 300));
    first.close();
    await new Promise((r) => setTimeout(r, 100));

    // Comes back — adopting the run — and then goes away for good.
    const second = connect(cookie);
    await connected(second);
    await new Promise((r) => setTimeout(r, 100));
    second.close();

    // Well past both the re-armed grace window and the stub's delay.
    await new Promise((r) => setTimeout(r, 3_800));
    const conversations = store.listConversations(user.id) as Array<{ id: string }>;
    const reply = conversations.length ? assistantReply(conversations[0]!.id) : '';
    expect(reply).not.toContain('Hello from the stub model.');
  }, 30_000);

  it('reports the inherited run and finishes it on the replacement socket', async () => {
    // The reconnect case that a one-shot transcript reload cannot cover: the
    // client comes back BEFORE the run ends. Every later emit — and the
    // terminal `session:complete` — was still addressed to the dead socket, so
    // the new page waited forever on a run that was talking to nobody. The ack
    // genuinely cannot be re-routed (it belongs to the original emit), which is
    // why `run:resumed` has to tell the client whether to keep waiting at all.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 2_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-resume', email: null, name: 'Resume', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const first = connect(cookie);
    await connected(first);
    first.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* bound to the socket that goes away */ },
    );

    await new Promise((r) => setTimeout(r, 300));
    first.close();
    await new Promise((r) => setTimeout(r, 100));

    const second = connect(cookie);
    const resumed: Array<{ active?: number }> = [];
    let completed = false;
    second.on('run:resumed', (e: { active?: number }) => { resumed.push(e); });
    second.on('session:complete', () => { completed = true; });
    await connected(second);

    const finished = await until(() => completed, 12_000);
    expect(finished).toBe(true);
    // And it was told to keep waiting rather than to give up.
    expect(resumed.at(-1)?.active).toBe(1);
  }, 30_000);

  it('tells the page that comes back what the run is doing, right after saying it is still going', async () => {
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 1_500 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-progress', email: null, name: 'Progress', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;
    const first = connect(cookie);
    const seen: Array<Record<string, unknown>> = [];
    first.on('tier:status', (e: Record<string, unknown>) => { seen.push(e); });
    await connected(first);
    first.emit('chat:run', { prompt: 'Write a novel', forceTier: 'T3', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] }, () => {});
    expect(await until(() => seen.length > 0, 5_000)).toBe(true);
    first.close();
    await new Promise((r) => setTimeout(r, 100));

    const second = connect(cookie);
    const heard: Array<{ event: string; e: Record<string, unknown> }> = [];
    second.onAny((event: string, e: Record<string, unknown>) => { heard.push({ event, e }); });
    await connected(second);
    expect(await until(() => heard.some((h) => h.event === 'run:progress'), 1_200)).toBe(true);
    expect(heard.slice(0, 2).map((h) => h.event)).toEqual(['run:resumed', 'run:progress']);
    const agents = heard[1]!.e['agents'] as Array<Record<string, unknown>>;
    expect(agents.map((a) => a['tierId'])).toEqual([...new Set(seen.map((e) => e['tierId']))]);
    expect(heard[1]!.e['conversationId']).toBe(seen[0]!['conversationId']);
  }, 20_000);

  it('names the conversation that finished while nobody was connected', async () => {
    // Ending the client's wait is not enough when the run was a NEW chat: the
    // conversation id was created server-side and delivered only by the ack,
    // which died with the socket. The terminal event went to nobody, so this
    // is the last place that id can come from — without it the page stops
    // spinning over an empty chat while the answer sits somewhere it cannot
    // name.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 700 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-id', email: null, name: 'Ident', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const first = connect(cookie);
    await connected(first);
    // No conversationId in the payload — a brand-new chat, the case where the
    // ack is the only thing that would ever have carried the id.
    first.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* dies with the socket */ },
    );

    // Leave while it is still running, and stay away until it has finished.
    await new Promise((r) => setTimeout(r, 200));
    first.close();

    const conversations = store.listConversations(user.id) as Array<{ id: string }>;
    const cid = conversations[0]!.id;
    const landed = await until(() => assistantReply(cid).includes('Hello from the stub model.'), 10_000);
    expect(landed).toBe(true);

    // Now come back. Nothing is running, and the id has to arrive anyway.
    const second = connect(cookie);
    const seen: Array<{ active?: number; finished?: Array<{ conversationId?: string; error?: string }> }> = [];
    second.on('run:resumed', (e: { active?: number; finished?: Array<{ conversationId?: string; error?: string }> }) => { seen.push(e); });
    await connected(second);

    const arrived = await until(() => seen.length > 0, 5_000);
    expect(arrived).toBe(true);
    expect(seen[0]?.active).toBe(0);
    expect(seen[0]?.finished).toEqual([{ runId: expect.any(String), conversationId: cid }]);
  }, 30_000);

  it.each(['while nobody is there', 'after the page is back'])('says that a run was refused, and why: %s', async (when) => {
    const no = async () => { await new Promise((r) => setTimeout(r, 500)); throw new Error('asleep'); };
    await start(8_000, { workspaceRelay: { hub: { deviceOnline: () => true, requestBrowser: no, endRun: () => {} }, ready: Promise.resolve(), agentUrl: () => '' } as never });
    stub = await startStubOpenAIServer();
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-refused', email: null, name: 'Refused', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;
    const laptop = store.createRelayDevice(user.id, { name: 'laptop', kind: 'desktop', publicKey: 'k' }, 10, Date.now())!;
    const providers = [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }];
    const { conversationId } = await runChatTurn(parseChatRunPayload({ prompt: 'hi', fastAnswer: true, providers }), { env, store, userId: user.id, socket: { emit: () => true, on: () => {}, off: () => {} } });
    const first = connect(cookie);
    await connected(first);
    first.emit('chat:run', { runId: 'refused', conversationId, prompt: 'x', waited: 'm1', workspaceDeviceId: laptop.id, providers }, () => {});
    await new Promise((r) => setTimeout(r, 100));
    first.close();
    await new Promise((r) => setTimeout(r, when === 'while nobody is there' ? 700 : 50));
    const second = connect(cookie);
    const resumed = new Promise<{ finished: unknown[] }>((r) => second.on('run:resumed', r));
    const failed = new Promise<unknown>((r) => second.on('session:error', r));
    await connected(second);
    if (when === 'after the page is back') {
      // Its own answer went to the page that is gone.
      expect((await resumed).finished).toEqual([]);
      expect(await failed).toEqual({ runId: 'refused', conversationId, error: expect.stringMatching(/"laptop" did not open/) });
      return;
    }
    // Its turn was never saved, so what waited for it still does: it is not among what to let go of.
    expect((await resumed).finished).toEqual([{ runId: 'refused', conversationId, error: expect.stringMatching(/"laptop" did not open/) }]);
  }, 20_000);

  it('does not hand one tab\u2019s run to another tab on the same account', async () => {
    // `orphanedRuns` used to be keyed by user alone, so the FIRST socket to
    // arrive after a drop adopted every held run on the account. Pro allows
    // three concurrent runs and any account can have two tabs open, so this is
    // ordinary use, not a corner: tab B would inherit tab A's transport, render
    // A's tokens in its own chat, and be able to Stop a run it never started —
    // while A, arriving second, was told there was nothing running.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 3_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-tabs', email: null, name: 'Tabs', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const tabA = connect(cookie, 'tab-a');
    await connected(tabA);
    tabA.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* dies with this socket */ },
    );

    await new Promise((r) => setTimeout(r, 300));
    tabA.close();
    await new Promise((r) => setTimeout(r, 100));

    // A DIFFERENT tab connects first. It must be told nothing is running for
    // it, must not receive the other tab's completion, and must not be able to
    // stop it.
    const tabB = connect(cookie, 'tab-b');
    const seenByB: Array<{ active?: number }> = [];
    let completedOnB = false;
    tabB.on('run:resumed', (e: { active?: number }) => { seenByB.push(e); });
    tabB.on('session:complete', () => { completedOnB = true; });
    await connected(tabB);

    await until(() => seenByB.length > 0, 5_000);
    expect(seenByB[0]?.active).toBe(0);

    tabB.emit('chat:stop');

    // The original tab comes back and inherits its own run, which the other
    // tab's Stop did not touch.
    const tabAAgain = connect(cookie, 'tab-a');
    const seenByA: Array<{ active?: number }> = [];
    tabAAgain.on('run:resumed', (e: { active?: number }) => { seenByA.push(e); });
    await connected(tabAAgain);

    await until(() => seenByA.length > 0, 5_000);
    expect(seenByA[0]?.active).toBe(1);
    expect(completedOnB).toBe(false);

    const conversations = store.listConversations(user.id) as Array<{ id: string }>;
    const landed = await until(
      () => conversations.length > 0 && assistantReply(conversations[0]!.id).includes('Hello from the stub model.'),
      10_000,
    );
    expect(landed).toBe(true);
  }, 40_000);

  it('abandons a run when the client cannot say which tab it is', async () => {
    // No tab identity means no connection can ever prove it is this client
    // coming back, so there is nobody to hold the run for. Falling back to the
    // account would reintroduce exactly the cross-tab adoption above.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 3_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-anon', email: null, name: 'Anon', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const only = connect(cookie, null);
    await connected(only);
    only.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* never arrives */ },
    );

    await new Promise((r) => setTimeout(r, 300));
    only.close();

    // Aborted on disconnect, not held: well before the grace window would have
    // expired, and before the stub would have answered.
    await new Promise((r) => setTimeout(r, 3_500));
    const conversations = store.listConversations(user.id) as Array<{ id: string }>;
    const reply = conversations.length ? assistantReply(conversations[0]!.id) : '';
    expect(reply).not.toContain('Hello from the stub model.');
  }, 30_000);

  it('reports the ERROR of a run that failed while nobody was connected', async () => {
    // Recording only the successful result left a failure indistinguishable
    // from a clean completion: `runChatTurn` can persist a conversation and
    // THEN fail, and with the transport unbound its `session:error` reached
    // nobody. The page came back, cleared its spinner, reloaded a transcript
    // with no reply in it, and explained nothing — the original "the response
    // just died", one disconnect later.
    await start(8_000);
    // A provider that accepts the model probe and then fails the completion.
    stub = await startStubOpenAIServer({ delayMs: 200, failCompletion: true });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-fail', email: null, name: 'Fail', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const first = connect(cookie, 'tab-fail');
    await connected(first);
    first.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* dies with the socket */ },
    );

    await new Promise((r) => setTimeout(r, 200));
    first.close();
    // Long enough for the failure to happen with nothing bound.
    await new Promise((r) => setTimeout(r, 6_000));

    const second = connect(cookie, 'tab-fail');
    const seen: Array<{ active?: number; finished?: Array<{ conversationId?: string; error?: string }> }> = [];
    second.on('run:resumed', (e: { active?: number; finished?: Array<{ conversationId?: string; error?: string }> }) => { seen.push(e); });
    await connected(second);

    const arrived = await until(() => seen.length > 0, 5_000);
    expect(arrived).toBe(true);
    expect(seen[0]?.active).toBe(0);
    // The outcome survived the disconnect, and says it failed.
    expect(seen[0]?.finished?.length).toBe(1);
    expect(seen[0]?.finished?.[0]?.error).toBeTruthy();
  }, 30_000);

  it('hands the run over when the replacement connects before the old socket drops', async () => {
    // Adoption is edge-triggered: it happens when a connection is created, and
    // never again. A client whose new socket is accepted BEFORE the old one's
    // disconnect is processed therefore found nothing held — there was nothing
    // to hold yet — and the old socket then parked its run under a key somebody
    // was already connected on. Nobody was left to rebind it, so it sat
    // transport-less until the grace timer aborted it: the run dying on a
    // reconnect that worked.
    //
    // The overlap is created deliberately here — B connects while A is still
    // connected, then A goes — which is the same ordering, made deterministic.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 2_500 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-race', email: null, name: 'Race', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const first = connect(cookie, 'tab-race');
    await connected(first);
    first.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* dies with this socket */ },
    );
    await new Promise((r) => setTimeout(r, 300));
    // The old connection goes, and the replacement arrives immediately — close
    // enough that the disconnect may still be queued behind it. That ordering
    // is the one the successor path exists for.
    first.close();

    const second = connect(cookie, 'tab-race');
    let completedOnSecond = false;
    const resumed: Array<{ active?: number }> = [];
    second.on('session:complete', () => { completedOnSecond = true; });
    second.on('run:resumed', (e: { active?: number }) => { resumed.push(e); });
    await connected(second);

    // The status must already account for the handover that has not happened
    // yet. `active: 0` here is not merely imprecise — the client treats it as
    // terminal, clears `busy` AND clears the flag saying its ack is lost, so
    // the `session:complete` that arrives after the handover is discarded as a
    // duplicate. The run would survive on the server and the page would still
    // report that it died.
    await until(() => resumed.length > 0, 5_000);

    // The run must end up on the socket that is actually here, not parked
    // under a key its owner already left.
    const finished = await until(() => completedOnSecond, 12_000);
    expect(finished).toBe(true);

    const conversations = store.listConversations(user.id) as Array<{ id: string }>;
    const landed = await until(
      () => conversations.length > 0 && assistantReply(conversations[0]!.id).includes('Hello from the stub model.'),
      10_000,
    );
    expect(landed).toBe(true);
  }, 40_000);

  it('delivers a completion that lands during the overlap, before the old socket drops', async () => {
    // The inverse of the under-report. Promising `active: 1` while the run is
    // still bound to the OLD transport is a promise the server cannot keep: if
    // the run finishes in that window its `session:complete` goes to the
    // connection this path already treats as lost, the old socket's eventual
    // disconnect finds nothing in flight and hands over nothing, and this
    // client waits forever for an event that can never arrive.
    //
    // Note the old socket is never closed here — the run finishes first, on
    // purpose.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 1_200 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-mid', email: null, name: 'Mid', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const first = connect(cookie, 'tab-mid');
    await connected(first);
    first.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* the ack this path assumes is lost */ },
    );
    await new Promise((r) => setTimeout(r, 200));
    first.close();

    // The replacement takes the key while the run is still going.
    const second = connect(cookie, 'tab-mid');
    const resumed: Array<{ active?: number }> = [];
    let completedOnSecond = false;
    second.on('run:resumed', (e: { active?: number }) => { resumed.push(e); });
    second.on('session:complete', () => { completedOnSecond = true; });
    await connected(second);

    await until(() => resumed.length > 0, 5_000);
    expect(resumed[0]?.active).toBe(1);

    // Whatever the resume status promised has to be honoured by the
    // connection it was promised to.
    const finished = await until(() => completedOnSecond, 12_000);
    expect(finished).toBe(true);
  }, 40_000);

  it('lets the replacement stop a run during the overlap', async () => {
    // Same ownership gap, seen from the user's side: a Stop pressed on the
    // page that was told it had a run in flight must actually abort it, not
    // wait on the old socket's disconnect to transfer ownership first.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 3_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-stopmid', email: null, name: 'StopMid', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const first = connect(cookie, 'tab-stopmid');
    await connected(first);
    first.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* gone with the old connection */ },
    );
    await new Promise((r) => setTimeout(r, 200));
    first.close();

    const second = connect(cookie, 'tab-stopmid');
    await connected(second);
    second.emit('chat:stop');

    await new Promise((r) => setTimeout(r, 3_500));
    const conversations = store.listConversations(user.id) as Array<{ id: string }>;
    const reply = conversations.length ? assistantReply(conversations[0]!.id) : '';
    expect(reply).not.toContain('Hello from the stub model.');
  }, 30_000);

  it('stops only the run the Stop button was pressed in', async () => {
    // One connection carries several runs — that is the premise of `activeRuns`
    // being a set — and `chat:stop` aborted all of them. A user watching one
    // chat pressed Stop and killed a run in another, which then acked with
    // whatever partial output it had as though that were its answer. Nothing
    // told them it had happened.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 3_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'stop-scope', email: null, name: 'Scope', avatar: null });
    // Two at once needs the plan that allows two at once.
    store.setUserSubscription(user.id, { subscriptionId: 'sub-1', status: 'active', currentEnd: null, plan: 'pro' });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    // Named up front, so the test does not have to wait for an ack to learn
    // the ids — which is the very thing a Stop has to work without.
    const watched = store.createConversation(user.id, 'the one being watched');
    const background = store.createConversation(user.id, 'the one in another tab');

    const socket = connect(cookie);
    await connected(socket);
    const providers = [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }];
    socket.emit('chat:run', { prompt: 'hello', conversationId: watched.id, providers }, () => { /* stopped */ });
    socket.emit('chat:run', { prompt: 'hello', conversationId: background.id, providers }, () => { /* finishes */ });

    await new Promise((r) => setTimeout(r, 300));
    socket.emit('chat:stop', { conversationId: watched.id });

    // Past the stub's delay: a run that was genuinely stopped never gets the
    // reply written, and one the Stop did not touch does.
    await new Promise((r) => setTimeout(r, 4_000));
    expect(assistantReply(watched.id), 'the run whose Stop was pressed').not.toContain('Hello from the stub model.');
    expect(assistantReply(background.id), 'the run in another chat was not touched').toContain('Hello from the stub model.');
  }, 30_000);

  it('stops one of two runs in the SAME conversation', async () => {
    // Conversation scoping was still ambiguous where it counts. Two runs can
    // share a chat — a duplicated tab inherits the incumbent's run while
    // holding its own — and both matched the keyed payload, so Stop aborted the
    // background one too and it acked with its partial output as though that
    // were its answer. A run id is the only address that separates them.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 3_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'stop-run', email: null, name: 'Run', avatar: null });
    store.setUserSubscription(user.id, { subscriptionId: 'sub-2', status: 'active', currentEnd: null, plan: 'pro' });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    // ONE conversation, two runs on it.
    const shared = store.createConversation(user.id, 'two runs, one chat');

    const socket = connect(cookie);
    await connected(socket);
    const providers = [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }];
    socket.emit('chat:run', { prompt: 'hello', conversationId: shared.id, runId: 'run-stopped', providers }, () => { /* stopped */ });
    socket.emit('chat:run', { prompt: 'hello', conversationId: shared.id, runId: 'run-survives', providers }, () => { /* finishes */ });

    await new Promise((r) => setTimeout(r, 300));
    socket.emit('chat:stop', { runIds: ['run-stopped'], conversationId: shared.id });

    // One reply on the conversation, not none and not two: the survivor wrote
    // its answer and the stopped run never got to.
    await new Promise((r) => setTimeout(r, 4_000));
    const replies = (store.getMessages(shared.id) as Array<{ role: string; content: string }>)
      .filter((m) => m.role === 'assistant' && m.content.includes('Hello from the stub model.'));
    expect(replies, 'the sibling on the same conversation was not touched').toHaveLength(1);
  }, 30_000);

  it('stops every run the client named and nothing else', async () => {
    // One Stop button in one chat can honestly mean several runs — two can
    // share the conversation on screen and the client has no way to offer a
    // choice — so it names them all rather than falling back to the
    // conversation, which is the loose address that started this.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 3_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'stop-many', email: null, name: 'Many', avatar: null });
    store.setUserSubscription(user.id, { subscriptionId: 'sub-3', status: 'active', currentEnd: null, plan: 'pro' });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const here = store.createConversation(user.id, 'the chat on screen');
    const elsewhere = store.createConversation(user.id, 'another chat entirely');

    const socket = connect(cookie);
    await connected(socket);
    const providers = [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }];
    socket.emit('chat:run', { prompt: 'hello', conversationId: here.id, runId: 'r1', providers }, () => { /* stopped */ });
    socket.emit('chat:run', { prompt: 'hello', conversationId: here.id, runId: 'r2', providers }, () => { /* stopped */ });
    socket.emit('chat:run', { prompt: 'hello', conversationId: elsewhere.id, runId: 'r3', providers }, () => { /* survives */ });

    await new Promise((r) => setTimeout(r, 300));
    socket.emit('chat:stop', { runIds: ['r1', 'r2'], conversationId: here.id });

    await new Promise((r) => setTimeout(r, 4_000));
    expect(assistantReply(here.id), 'both named runs stopped').not.toContain('Hello from the stub model.');
    expect(assistantReply(elsewhere.id), 'and the one nobody named did not').toContain('Hello from the stub model.');
  }, 30_000);

  it('still stops everything when the client names no conversation', async () => {
    // Older clients send no payload, and so does a page whose run has not yet
    // emitted the event carrying its id. Both have to keep working: a Stop that
    // did nothing at the very start of a turn would be a worse failure than the
    // over-abort the keyed form replaces.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 3_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'stop-unkeyed', email: null, name: 'Unkeyed', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const socket = connect(cookie);
    await connected(socket);
    socket.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* stopped */ },
    );

    await new Promise((r) => setTimeout(r, 300));
    socket.emit('chat:stop');

    await new Promise((r) => setTimeout(r, 4_000));
    const conversations = store.listConversations(user.id) as Array<{ id: string }>;
    const reply = conversations.length ? assistantReply(conversations[0]!.id) : '';
    expect(reply, 'an unkeyed Stop still reaches the run').not.toContain('Hello from the stub model.');
  }, 30_000);

  it('parks a run rather than handing it to a socket that has already gone', async () => {
    // The client's rotation path makes this ordinary: a duplicated tab
    // connects on the COPIED id, discovers the collision, rotates to a fresh
    // one and drops that first socket having run nothing at all. An idle
    // disconnect that did not release ownership left the dead duplicate named
    // as the owner of the original tab's key — so when the original later
    // dropped mid-run, its run was rebound onto a closed socket and no grace
    // timer was armed. It then spent with nothing attached and no way to stop.
    await start(1_500);
    stub = await startStubOpenAIServer({ delayMs: 4_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-stale', email: null, name: 'Stale', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    // The original tab, running something.
    const original = connect(cookie, 'tab-orig');
    await connected(original);
    original.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* dies with this socket */ },
    );
    await new Promise((r) => setTimeout(r, 200));

    // The duplicate briefly claims the same key, then rotates away and drops.
    const duplicate = connect(cookie, 'tab-orig');
    await connected(duplicate);
    duplicate.close();
    await new Promise((r) => setTimeout(r, 200));

    // Now the original drops mid-run. Its run must be PARKED under its own key
    // — not handed to the duplicate's dead socket — and therefore aborted by
    // the grace timer when nobody returns.
    original.close();
    await new Promise((r) => setTimeout(r, 4_500));

    const conversations = store.listConversations(user.id) as Array<{ id: string }>;
    const reply = conversations.length ? assistantReply(conversations[0]!.id) : '';
    expect(reply).not.toContain('Hello from the stub model.');
  }, 40_000);

  it('refuses to take a run from a tab that is still alive, and renames the duplicate', async () => {
    // The case no client-side scheme can settle. Session storage is COPIED into
    // a duplicated tab, so the duplicate connects holding the original's id —
    // and it can do so before any in-page collision detection has objected,
    // because BroadcastChannel delivery has no upper bound. If the server
    // treats a same-key socket as authoritative it hands over a live run, and
    // the duplicate then walks off with it.
    //
    // So the server asks. The original answers, and therefore keeps its run;
    // the duplicate is given an identity of its own instead.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 2_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-dup', email: null, name: 'Dup', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const original = connect(cookie, 'tab-shared');
    let completedOnOriginal = false;
    original.on('session:complete', () => { completedOnOriginal = true; });
    await connected(original);
    original.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* this socket is staying put */ },
    );
    await new Promise((r) => setTimeout(r, 200));

    // The duplicate arrives on the copied identity while the original is live.
    const duplicate = connect(cookie, 'tab-shared');
    const seenByDuplicate: Array<{ active?: number; clientId?: string }> = [];
    let completedOnDuplicate = false;
    duplicate.on('run:resumed', (e: { active?: number; clientId?: string }) => { seenByDuplicate.push(e); });
    duplicate.on('session:complete', () => { completedOnDuplicate = true; });
    await connected(duplicate);

    await until(() => seenByDuplicate.length > 0, 5_000);
    // It inherits nothing, and is told who it is instead.
    expect(seenByDuplicate[0]?.active).toBe(0);
    expect(seenByDuplicate[0]?.clientId).toEqual(expect.any(String));
    expect(seenByDuplicate[0]?.clientId).not.toBe('tab-shared');

    // The run stays where it belongs and finishes there.
    const finished = await until(() => completedOnOriginal, 12_000);
    expect(finished).toBe(true);
    expect(completedOnDuplicate).toBe(false);
  }, 40_000);

  it('keeps a live tab\u2019s run even when that tab never answers anything', async () => {
    // The case that killed two earlier designs. A tab can be alive and still
    // fail to respond in any bounded window — main thread blocked, or frozen
    // in a background tab — so "did not answer in time" is not evidence of
    // death. This client registers NO handlers at all beyond the run it
    // started: it answers nothing, ever, and must still keep its run.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 2_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-mute', email: null, name: 'Mute', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const original = connect(cookie, 'tab-mute');
    let completedOnOriginal = false;
    original.on('session:complete', () => { completedOnOriginal = true; });
    await connected(original);
    original.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* stays put and stays silent */ },
    );
    await new Promise((r) => setTimeout(r, 200));

    const duplicate = connect(cookie, 'tab-mute');
    const seen: Array<{ active?: number; clientId?: string }> = [];
    let completedOnDuplicate = false;
    duplicate.on('run:resumed', (e: { active?: number; clientId?: string }) => { seen.push(e); });
    duplicate.on('session:complete', () => { completedOnDuplicate = true; });
    await connected(duplicate);

    await until(() => seen.length > 0, 5_000);
    expect(seen[0]?.active).toBe(0);
    // Renamed, so its own future work can never be pooled with the incumbent's.
    expect(seen[0]?.clientId).toEqual(expect.any(String));

    const finished = await until(() => completedOnOriginal, 12_000);
    expect(finished).toBe(true);
    expect(completedOnDuplicate).toBe(false);
  }, 40_000);

  it('never hands a duplicate\u2019s OWN run to the tab it collided with', async () => {
    // The leak in the other direction. While identity was still being decided
    // asynchronously, a duplicate could start a run under the copied key and
    // then drop — and its disconnect handed that run to the incumbent, which
    // had never asked for it. Deciding synchronously removes the window; this
    // pins that it stays removed.
    await start(1_200);
    stub = await startStubOpenAIServer({ delayMs: 4_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-leak', email: null, name: 'Leak', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const original = connect(cookie, 'tab-leak');
    const seenByOriginal: string[] = [];
    original.on('stream:token', () => { seenByOriginal.push('token'); });
    original.on('session:complete', () => { seenByOriginal.push('complete'); });
    await connected(original);

    // The duplicate claims the same identity and immediately starts its OWN run.
    const duplicate = connect(cookie, 'tab-leak');
    await connected(duplicate);
    duplicate.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* about to go */ },
    );
    await new Promise((r) => setTimeout(r, 200));
    duplicate.close();

    // The duplicate's run is its own to lose, and must never surface on the
    // tab it collided with — not while that tab is connected...
    await new Promise((r) => setTimeout(r, 300));
    expect(seenByOriginal).toEqual([]);

    // ...and not when that tab reconnects either. This is what the rename is
    // for: without it the duplicate's work is parked under the SHARED key, and
    // the original picks it up on its next reconnect as if it were its own.
    original.close();
    await new Promise((r) => setTimeout(r, 100));
    const originalAgain = connect(cookie, 'tab-leak');
    const resumedOnOriginal: Array<{ active?: number }> = [];
    originalAgain.on('run:resumed', (e: { active?: number }) => { resumedOnOriginal.push(e); });
    originalAgain.on('stream:token', () => { seenByOriginal.push('token'); });
    originalAgain.on('session:complete', () => { seenByOriginal.push('complete'); });
    await connected(originalAgain);

    await until(() => resumedOnOriginal.length > 0, 5_000);
    expect(resumedOnOriginal[0]?.active).toBe(0);

    // Past the grace window and past the stub's delay.
    await new Promise((r) => setTimeout(r, 2_000));
    expect(seenByOriginal).toEqual([]);
  }, 40_000);

  it('tells a renamed tab when it inherits, rather than injecting the run silently', async () => {
    // A tab told `active: 0` has concluded — correctly — that nothing is
    // running for it, INCLUDING the flag that says its ack is lost. Handing it
    // a run afterwards without saying so streams into a page that will discard
    // that run's own completion as a stray duplicate: it finishes, invisibly,
    // in a tab that never knew it had it.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 2_500 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-succ', email: null, name: 'Succ', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const original = connect(cookie, 'tab-succ');
    await connected(original);
    original.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* about to go */ },
    );
    await new Promise((r) => setTimeout(r, 200));

    // A second live tab on the copied identity: renamed, inherits nothing yet.
    const duplicate = connect(cookie, 'tab-succ');
    const resumed: Array<{ active?: number; clientId?: string }> = [];
    let completedOnDuplicate = false;
    duplicate.on('run:resumed', (e: { active?: number; clientId?: string }) => { resumed.push(e); });
    duplicate.on('session:complete', () => { completedOnDuplicate = true; });
    await connected(duplicate);

    await until(() => resumed.length > 0, 5_000);
    expect(resumed[0]?.active).toBe(0);
    expect(resumed[0]?.clientId).toEqual(expect.any(String));

    // The original goes mid-run, and its run passes to the tab that was queued.
    original.close();

    // The inheritance must be ANNOUNCED — a second resume saying a run is now
    // active here — or the completion below would be thrown away.
    const told = await until(() => resumed.length > 1, 8_000);
    expect(told).toBe(true);
    expect(resumed[resumed.length - 1]?.active).toBe(1);

    const finished = await until(() => completedOnDuplicate, 12_000);
    expect(finished).toBe(true);
  }, 40_000);

  it('inherits only the run that existed at the collision, not one started after it', async () => {
    // The isolating case for scoping. The incumbent holds R1 when the
    // duplicate collides, then starts R2 while still connected, then drops.
    // R1 was what the duplicate was queued for; R2 belongs to whatever
    // connection is around for it, and must park rather than follow.
    await start(1_000);
    stub = await startStubOpenAIServer({ delayMs: 5_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-scope', email: null, name: 'Scope', avatar: null });
    // Two concurrent runs is a Pro allowance; on free the second is refused by
    // entitlements and the case under test cannot arise at all.
    store.setUserSubscription(user.id, { subscriptionId: 'sub-test', status: 'active', currentEnd: null, plan: 'pro' });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;
    const providers = [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }];

    const original = connect(cookie, 'tab-scope');
    await connected(original);
    original.emit('chat:run', { prompt: 'first', providers }, () => { /* R1 */ });
    await new Promise((r) => setTimeout(r, 200));

    const duplicate = connect(cookie, 'tab-scope');
    const resumed: Array<{ active?: number }> = [];
    duplicate.on('run:resumed', (e: { active?: number }) => { resumed.push(e); });
    await connected(duplicate);
    await until(() => resumed.length > 0, 5_000);

    // A SECOND run, started after the collision was recorded.
    original.emit('chat:run', { prompt: 'second', providers }, () => { /* R2 */ });
    await new Promise((r) => setTimeout(r, 200));
    original.close();

    // The duplicate is told about exactly one inherited run — not two. R2 was
    // never its business and parks under the key instead.
    const told = await until(() => resumed.length > 1, 8_000);
    expect(told).toBe(true);
    expect(resumed[resumed.length - 1]?.active).toBe(1);
  }, 40_000);

  it('does not let a stale collision inherit work started long afterwards', async () => {
    // Succession is scoped to the runs the incumbent held AT the collision. An
    // open-ended claim makes a renamed duplicate a generic future owner of the
    // key: the incumbent can disconnect idle, come back, start something
    // entirely new, drop again — and that work lands in a tab which has been
    // waiting since a collision that had nothing to do with it.
    await start(1_200);
    stub = await startStubOpenAIServer({ delayMs: 4_000 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-stale2', email: null, name: 'Stale2', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    // Collision while the original is IDLE — nothing to inherit, ever.
    const original = connect(cookie, 'tab-stale2');
    await connected(original);
    const duplicate = connect(cookie, 'tab-stale2');
    const seenByDuplicate: string[] = [];
    duplicate.on('run:resumed', () => { seenByDuplicate.push('resumed'); });
    duplicate.on('stream:token', () => { seenByDuplicate.push('token'); });
    duplicate.on('session:complete', () => { seenByDuplicate.push('complete'); });
    await connected(duplicate);
    await until(() => seenByDuplicate.length > 0, 5_000);
    const afterCollision = seenByDuplicate.length;

    // The original leaves and comes back on its own key, then starts new work.
    original.close();
    await new Promise((r) => setTimeout(r, 200));
    const originalAgain = connect(cookie, 'tab-stale2');
    await connected(originalAgain);
    originalAgain.emit(
      'chat:run',
      { prompt: 'hello', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }] },
      () => { /* about to go */ },
    );
    await new Promise((r) => setTimeout(r, 200));
    originalAgain.close();

    // Past the grace window: that run was never the duplicate's to receive.
    await new Promise((r) => setTimeout(r, 2_000));
    expect(seenByDuplicate.length).toBe(afterCollision);
  }, 40_000);

  it('does not stack an inherited run onto a successor that is already running one', async () => {
    // A successor is told `active: 0` when it is renamed, so its page is idle
    // and — on Pro — free to start work of its own. Handing it the incumbent's
    // run as well puts two on one socket, and the client cannot represent
    // that: one `busy` flag, one lost-ack flag, socket-wide stream and status
    // handlers, and a Stop that iterates everything the connection owns. The
    // first run to finish would settle the other's state, and Stop would abort
    // both. So the inherited run parks instead, where its own client can still
    // reclaim it.
    await start(8_000);
    stub = await startStubOpenAIServer({ delayMs: 2_500 });
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-two', email: null, name: 'Two', avatar: null });
    store.setUserSubscription(user.id, { subscriptionId: 'sub-test', status: 'active', currentEnd: null, plan: 'pro' });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;
    const providers = [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }];

    const original = connect(cookie, 'tab-two');
    await connected(original);
    original.emit('chat:run', { prompt: 'original work', providers }, () => { /* dies with this socket */ });
    await new Promise((r) => setTimeout(r, 200));

    // The duplicate is renamed, told nothing is running, and starts its own run.
    const duplicate = connect(cookie, 'tab-two');
    const resumedOnDuplicate: Array<{ active?: number }> = [];
    duplicate.on('run:resumed', (e: { active?: number }) => { resumedOnDuplicate.push(e); });
    await connected(duplicate);
    await until(() => resumedOnDuplicate.length > 0, 5_000);
    expect(resumedOnDuplicate[0]?.active).toBe(0);

    duplicate.emit('chat:run', { prompt: 'duplicate work', providers }, () => { /* its own */ });
    await new Promise((r) => setTimeout(r, 200));

    // The original goes. Its run must NOT land on the busy successor.
    original.close();
    await new Promise((r) => setTimeout(r, 500));
    expect(resumedOnDuplicate).toHaveLength(1);

    // And Stop on the duplicate reaches only its own run.
    duplicate.emit('chat:stop');

    // The original's client comes back and finds its run still waiting.
    const originalAgain = connect(cookie, 'tab-two');
    const resumedOnOriginal: Array<{ active?: number }> = [];
    originalAgain.on('run:resumed', (e: { active?: number }) => { resumedOnOriginal.push(e); });
    await connected(originalAgain);
    await until(() => resumedOnOriginal.length > 0, 5_000);
    expect(resumedOnOriginal[0]?.active).toBe(1);

    // Exactly one conversation carries a finished answer: the original's. The
    // duplicate's was stopped, and was never the original's to lose.
    const landed = await until(() => {
      const conversations = store.listConversations(user.id) as Array<{ id: string }>;
      return conversations.filter((c) => assistantReply(c.id).includes('Hello from the stub model.')).length === 1;
    }, 12_000);
    expect(landed).toBe(true);
  }, 40_000);

  it('tells a fresh connection there is nothing to wait for', async () => {
    // The other half of the same signal. A client that reconnects after its
    // run already finished must be able to stop showing a spinner, and this is
    // the only thing that says so — its ack died with the old socket.
    await start(8_000);
    const user = store.upsertUser({ provider: 'dev', providerId: 'grace-idle', email: null, name: 'Idle', avatar: null });
    const cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: user.id }, env.SESSION_SECRET)}`;

    const client = connect(cookie);
    const seen: Array<{ active?: number; finished?: Array<{ conversationId?: string; error?: string }> }> = [];
    client.on('run:resumed', (e: { active?: number; finished?: Array<{ conversationId?: string; error?: string }> }) => { seen.push(e); });
    await connected(client);

    const arrived = await until(() => seen.length > 0, 5_000);
    expect(arrived).toBe(true);
    expect(seen[0]?.active).toBe(0);
    expect(seen[0]?.finished).toEqual([]);
  }, 20_000);
});

describe('RebindableTransport', () => {
  /** The two methods of Socket the transport actually drives, recorded. */
  function fakeSocket() {
    const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const volatileEmitted: Array<{ event: string; payload: unknown }> = [];
    return {
      emitted,
      /** What went out on the lossy channel, kept apart from the reliable one. */
      volatileEmitted,
      handlerCount: (event: string) => handlers.get(event)?.size ?? 0,
      fire: (event: string, arg: unknown) => { for (const h of handlers.get(event) ?? []) h(arg); },
      socket: {
        emit: (event: string, payload: unknown) => { emitted.push({ event, payload }); return true; },
        volatile: {
          emit: (event: string, payload: unknown) => { volatileEmitted.push({ event, payload }); return true; },
        },
        on: (event: string, listener: (...args: unknown[]) => void) => {
          let set = handlers.get(event);
          if (!set) { set = new Set(); handlers.set(event, set); }
          set.add(listener);
          return undefined;
        },
        off: (event: string, listener: (...args: unknown[]) => void) => {
          handlers.get(event)?.delete(listener);
          return undefined;
        },
      },
    };
  }

  it('sends frames on the lossy channel, and keeps doing so after a rebind', () => {
    // The production path is a RebindableTransport, not a raw Socket, so a
    // `socket.volatile ?? socket` check in the run fell through to the
    // reliable channel every time — frames banked in Engine.IO behind a slow
    // viewer while a test of the callback wiring said the lossy path was
    // chosen. The transport is where that has to be true.
    const a = fakeSocket();
    const b = fakeSocket();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const transport = new RebindableTransport(a.socket as any);

    // Taken ONCE and held, which is the case that matters: a run outlives the
    // connection that started it, so an emitter frozen to whichever socket was
    // bound when it was obtained would write into a dead one after a
    // reconnect. Re-reading `.volatile` before each emit would hide that.
    const lossy = transport.volatile;

    lossy.emit('browser:frame', { data: 'ONE' });
    expect(a.volatileEmitted.map((e) => e.event)).toEqual(['browser:frame']);
    expect(a.emitted, 'and never on the reliable one').toEqual([]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    transport.rebind(b.socket as any);
    lossy.emit('browser:frame', { data: 'TWO' });
    expect(b.volatileEmitted.map((e) => (e.payload as { data: string }).data)).toEqual(['TWO']);
    expect(a.volatileEmitted, 'nothing more went to the old connection').toHaveLength(1);
    expect(b.emitted).toEqual([]);

    // And during a reconnect gap a frame is dropped rather than queued: by the
    // time anyone could see it, it would be a picture of a page that moved on.
    transport.rebind(null);
    expect(() => lossy.emit('browser:frame', { data: 'THREE' })).not.toThrow();
    expect(b.volatileEmitted).toHaveLength(1);
  });

  it('moves emits and listeners to the replacement connection', () => {
    // The interactive gates are the reason listeners have to move, not just
    // emits: `context:decision` and `escalation:decide` are answers only the
    // page the user is LOOKING AT can give, and the run parks until one
    // arrives. Left on the dead socket, that answer had nowhere to land.
    const a = fakeSocket();
    const b = fakeSocket();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const transport = new RebindableTransport(a.socket as any);

    const answers: unknown[] = [];
    const onDecision = (arg: unknown) => { answers.push(arg); };
    transport.on('escalation:decide', onDecision);
    transport.emit('tier:status', { tier: 'T2' });
    expect(a.emitted).toEqual([{ event: 'tier:status', payload: { tier: 'T2' } }]);
    expect(a.handlerCount('escalation:decide')).toBe(1);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    transport.rebind(b.socket as any);

    // The old connection is fully released — no stale listener, no more emits.
    expect(a.handlerCount('escalation:decide')).toBe(0);
    expect(b.handlerCount('escalation:decide')).toBe(1);
    transport.emit('session:complete', { ok: true });
    expect(a.emitted).toHaveLength(1);
    expect(b.emitted).toEqual([{ event: 'session:complete', payload: { ok: true } }]);

    // And the answer the run is waiting on now arrives from the live page.
    b.fire('escalation:decide', { approved: true });
    expect(answers).toEqual([{ approved: true }]);
  });

  it('drops emits while nothing is connected, and resumes on rebind', () => {
    const a = fakeSocket();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const transport = new RebindableTransport(a.socket as any);
    const onDecision = () => {};
    transport.on('context:decision', onDecision);

    transport.rebind(null);
    expect(a.handlerCount('context:decision')).toBe(0);
    // Safe because runChatTurn persists the assistant message before it emits
    // anything — a dropped event never costs the answer.
    expect(() => transport.emit('stream:token', { token: 'x' })).not.toThrow();
    expect(a.emitted).toHaveLength(0);

    const b = fakeSocket();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    transport.rebind(b.socket as any);
    expect(b.handlerCount('context:decision')).toBe(1);
    transport.emit('stream:token', { token: 'y' });
    expect(b.emitted).toEqual([{ event: 'stream:token', payload: { token: 'y' } }]);
  });

  it('stops forwarding a listener that was removed', () => {
    const a = fakeSocket();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const transport = new RebindableTransport(a.socket as any);
    const seen: unknown[] = [];
    const listener = (arg: unknown) => { seen.push(arg); };
    transport.on('context:decision', listener);
    transport.off('context:decision', listener);

    const b = fakeSocket();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    transport.rebind(b.socket as any);
    // runChatTurn removes its listeners in a finally; a rebind after that must
    // not resurrect them on the next connection.
    expect(b.handlerCount('context:decision')).toBe(0);
    b.fire('context:decision', { approved: true });
    expect(seen).toEqual([]);
  });
});

describe('RebindableTransport — every event says which run it is', () => {
  function recorder() {
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const volatileEmitted: Array<{ event: string; payload: unknown }> = [];
    return {
      emitted,
      volatileEmitted,
      socket: {
        emit: (event: string, payload: unknown) => { emitted.push({ event, payload }); return true; },
        volatile: { emit: (event: string, payload: unknown) => { volatileEmitted.push({ event, payload }); return true; } },
        on: () => undefined,
        off: () => undefined,
      },
    };
  }

  it('stamps the run on everything it sends, and on what the replay store keeps', () => {
    // Stamped at the TRANSPORT rather than at each emit site, because the
    // number of emit sites is the problem: `runs.ts` adds `conversationId` to
    // roughly thirty of them by hand, and a run identity added the same way
    // would be missing from whichever one was written next.
    //
    // Observed with the stamp on, not before it: a replayed gate has to be
    // answerable, and answering one now means naming its run.
    const { emitted, socket } = recorder();
    const observed: Array<{ event: string; payload: unknown }> = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const t = new RebindableTransport(socket as any, (event, payload) => { observed.push({ event, payload }); }, () => 'run-7');

    t.emit('stream:token', { conversationId: 'c1', text: 'hello' });

    expect((emitted[0]?.payload as { runId?: string }).runId, 'on the wire').toBe('run-7');
    expect((observed[0]?.payload as { runId?: string }).runId, 'and in what is remembered').toBe('run-7');
  });

  it('does not overwrite a run a caller named itself', () => {
    // Under the payload, not over it: a caller naming a run explicitly is
    // describing something the transport cannot know better.
    const { emitted, socket } = recorder();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const t = new RebindableTransport(socket as any, () => {}, () => 'run-7');
    t.emit('stream:token', { runId: 'run-elsewhere', text: 'hello' });
    expect((emitted[0]?.payload as { runId?: string }).runId).toBe('run-elsewhere');
  });

  it('leaves a payload that is not an object alone', () => {
    // Nothing in-tree emits one, but a stamp that threw on a string or an array
    // would take the run down over a message rather than lose a field on it.
    const { emitted, socket } = recorder();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const t = new RebindableTransport(socket as any, () => {}, () => 'run-7');
    t.emit('odd', 'just a string');
    t.emit('odder', [1, 2, 3]);
    expect(emitted.map((e) => e.payload)).toEqual(['just a string', [1, 2, 3]]);
  });
});

describe('rememberForReplay / replaySupervision — what a reload gets back', () => {
  // A held run survives a page reload, but two of the events that make the
  // hosted browser safe are one-shot: `browser:live-view` (the panel and its
  // Stop button) and `permission:user-required` (the consent prompt) are
  // emitted once, when the state changes, and the client only ever holds them
  // in React state — which a reload throws away. So a reloaded page could end
  // up attached to a run whose agent is actively driving a real browser, with
  // no way to see it and no way to stop it. Worse for the approval: the SDK
  // caches an "Allow for this run" decision task-wide, so nothing prompts
  // again either.
  //
  // These two functions are the whole fix — `rememberForReplay` is fed every
  // emit off the run's transport and keeps only what is still true;
  // `replaySupervision` hands that back to whatever socket just adopted the
  // run, from `adopt()` in `attachSocket`. They are tested directly here,
  // rather than only through `attachSocket`, because the only thing that ever
  // emits these two events for real is a genuine dangerous-tool call inside a
  // live SDK run (`runs.ts` / `remote-browser.ts`) — and nothing in this
  // file's harness can produce one: the stub OpenAI server below only ever
  // returns plain text, never a tool call, so `approvalCallback` and the
  // remote-browser controller are never reached by any `chat:run` this suite
  // can drive. Reaching them would mean teaching the stub to emit tool calls
  // or faking a browser provider — changes to test-support/production code
  // that are out of scope here.

  /** A socket stand-in that only records what was emitted to it. */
  function recorder() {
    const emitted: Array<{ event: string; payload: unknown }> = [];
    return {
      emitted,
      socket: { emit: (event: string, payload: unknown) => { emitted.push({ event, payload }); return true; } },
    };
  }

  /** A run in flight, with no supervision state yet — the ordinary case. */
  function freshRun(overrides: Partial<LiveRun> = {}): LiveRun {
    return {
      controller: new AbortController(),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      transport: new RebindableTransport({ emit: () => true, on: () => undefined, off: () => undefined } as any),
      done: false,
      ...overrides,
    };
  }

  it("replays a run's workspace events in order, so a reconnect loses no file change and no wait", () => {
    const run = freshRun();
    const events: Array<[string, object]> = [
      ['workspace:attached', { conversationId: 'c1', runId: 'r1', label: 'proj', device: { id: 'd', name: 'PC' } }],
      ['workspace:call', { conversationId: 'c1', runId: 'r1', id: 'k1', tool: 'file_write', change: { kind: 'write', path: 'a.txt', content: 'x' } }],
      ['workspace:waiting', { conversationId: 'c1', runId: 'r1', tool: 'shell', worker: 'T3-1' }],
      ['workspace:result', { conversationId: 'c1', runId: 'r1', id: 'k1', tool: 'file_write', ok: true }],
    ];
    for (const [e, p] of events) rememberForReplay(run, e, p);
    const { emitted, socket } = recorder();
    replayAdopted([run], socket);
    expect(emitted.filter((x) => x.event.startsWith('workspace:')).map((x) => [x.event, x.payload])).toEqual(events);
  });

  it('keeps a bounded workspace log, oldest out first, but never loses what the view is built on', () => {
    const run = freshRun();
    rememberForReplay(run, 'workspace:attached', { conversationId: 'c1', runId: 'r1', label: 'proj', device: { id: 'd', name: 'PC' } });
    for (let i = 0; i < 600; i++) rememberForReplay(run, 'workspace:result', { conversationId: 'c1', runId: 'r1', id: `k${i}`, tool: 'file_read', ok: true });
    const { emitted, socket } = recorder();
    replayAdopted([run], socket);
    // The attachment first, however long the run: the client drops everything before it.
    expect(emitted[0]!.event).toBe('workspace:attached');
    const ids = emitted.slice(1).map((x) => (x.payload as { id: string }).id);
    expect(ids).toHaveLength(500);
    expect(ids[0]).toBe('k100');
    expect(ids.at(-1)).toBe('k599');
  });

  it('gives back the question whether to turn a sandbox on, until it is answered', () => {
    const run = freshRun();
    const offer = { conversationId: 'c1', runId: 'r1', requestId: 'q1', runtime: 'python', why: 'to draw the chart' };
    rememberForReplay(run, 'sandbox:offer', offer);
    const first = recorder();
    replaySupervision(run, first.socket);
    expect(first.emitted).toEqual([{ event: 'sandbox:offer', payload: offer }]);
    // How it ended, too: a page that was gone just then still shows the question.
    const closed = { ...offer, outcome: 'on' };
    const failed = { conversationId: 'c1', runId: 'r1', runtime: 'python', why: 'to draw the chart', error: 'No room.' };
    rememberForReplay(run, 'sandbox:offer-closed', closed);
    rememberForReplay(run, 'sandbox:not-started', failed);
    const second = recorder();
    replaySupervision(run, second.socket);
    expect(second.emitted).toEqual([{ event: 'sandbox:offer-closed', payload: closed }, { event: 'sandbox:not-started', payload: failed }]);
  });

  it('takes the question back from a page that lost its connection while the time for an answer ran out', async () => {
    const run = freshRun();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const transport = new RebindableTransport({ emit: () => true, on: () => undefined, off: () => undefined } as any, (event, payload) => rememberForReplay(run, event, payload));
    const about = { conversationId: 'c1', runId: 'r1', runtime: 'python' as const, why: 'to draw the chart' };
    const waiting = offerSandbox(transport, about, { limitMs: 20 });
    transport.rebind(null);
    await expect(waiting).resolves.toBe('timeout');
    const { emitted, socket } = recorder();
    replaySupervision(run, socket);
    expect(emitted).toMatchObject([{ event: 'sandbox:offer-closed', payload: { ...about, outcome: 'timeout' } }]);
  });

  it('replays a browser refusal the reconnecting page missed', () => {
    // Said once per run — the bridge suppresses repeats — so a page that
    // reconnected across it never saw that the run was going on without one.
    const run = freshRun();
    rememberForReplay(run, 'browser:busy', { conversationId: 'c1', taskId: 't1', limit: 1 });
    rememberForReplay(run, 'browser:limit', { conversationId: 'c1', taskId: 't2', detail: 'used up' });
    const { emitted, socket } = recorder();
    replaySupervision(run, socket);
    expect(emitted).toEqual([
      { event: 'browser:busy', payload: { conversationId: 'c1', taskId: 't1', limit: 1 } },
      { event: 'browser:limit', payload: { conversationId: 'c1', taskId: 't2', detail: 'used up' } },
    ]);
  });

  it('keeps one refusal per task, the latest', () => {
    const run = freshRun();
    rememberForReplay(run, 'browser:busy', { taskId: 't1', limit: 1 });
    rememberForReplay(run, 'browser:limit', { taskId: 't1', detail: 'used up' });
    const { emitted, socket } = recorder();
    replaySupervision(run, socket);
    expect(emitted).toEqual([{ event: 'browser:limit', payload: { taskId: 't1', detail: 'used up' } }]);
  });

  it('replays refusals in the order they were said, across runs — the newest is the one shown', () => {
    // The client shows the last refusal it hears. Replayed run by run, an
    // older run's limit that changed AFTER a newer run went busy came out
    // first, and the stale busy notice hid it.
    const a = freshRun();
    const b = freshRun();
    rememberForReplay(a, 'browser:busy', { conversationId: 'c1', taskId: 'ta', limit: 1 });
    rememberForReplay(b, 'browser:busy', { conversationId: 'c1', taskId: 'tb', limit: 1 });
    rememberForReplay(a, 'browser:limit', { conversationId: 'c1', taskId: 'ta', detail: 'used up for today' });
    const { emitted, socket } = recorder();
    replayAdopted([a, b], socket);
    expect(emitted.map((e) => (e.payload as { taskId: string }).taskId)).toEqual(['tb', 'ta']);
    expect(emitted.at(-1)?.event, 'the newest, and the actionable one').toBe('browser:limit');
  });

  it('orders them the same way within one run', () => {
    const run = freshRun();
    rememberForReplay(run, 'browser:busy', { taskId: 't1', limit: 1 });
    rememberForReplay(run, 'browser:busy', { taskId: 't2', limit: 1 });
    rememberForReplay(run, 'browser:limit', { taskId: 't1', detail: 'used up' });
    const { emitted, socket } = recorder();
    replaySupervision(run, socket);
    expect(emitted.map((e) => e.event)).toEqual(['browser:busy', 'browser:limit']);
  });

  it('a resume replays across its runs in that order too', () => {
    const a = freshRun();
    const b = freshRun();
    rememberForReplay(a, 'browser:busy', { taskId: 'ta', limit: 1 });
    rememberForReplay(b, 'browser:busy', { taskId: 'tb', limit: 1 });
    rememberForReplay(a, 'browser:limit', { taskId: 'ta', detail: 'used up' });
    const { emitted, socket } = recorder();
    resumeAndReplay(socket, { active: 2 }, [a, b]);
    expect(emitted.map((e) => e.event)).toEqual(['run:resumed', 'browser:busy', 'browser:limit']);
  });

  it('knows how a run ended: well, stopped or failed, and what became of what was said to it', () => {
    const well = freshRun({ runId: 'r1', conversationId: 'c1' });
    rememberForReplay(well, 'chat:unsteered', { id: 'earlier' });
    rememberForReplay(well, 'session:complete', { conversationId: 'c1', cancelled: false, result: { steered: [{ id: 'm1', text: 'x', status: 'done' }] } });
    expect(endOf(well)).toEqual({ runId: 'r1', conversationId: 'c1', steered: [{ id: 'm1', text: 'x', status: 'done' }], unsteered: ['earlier'] });
    const stopped = freshRun({ runId: 'r2', conversationId: 'c1' });
    rememberForReplay(stopped, 'session:complete', { conversationId: 'c1', cancelled: true, result: {} });
    expect(endOf(stopped)).toEqual({ runId: 'r2', conversationId: 'c1', cancelled: true });
    const failed = freshRun({ runId: 'r3', conversationId: 'c1' });
    rememberForReplay(failed, 'session:error', { conversationId: 'c1', error: 'no credit' });
    expect(endOf(failed)).toEqual({ runId: 'r3', conversationId: 'c1', error: 'no credit' });
  });

  it('stops replaying a refusal once that task gets its browser, and only that task', () => {
    const run = freshRun();
    rememberForReplay(run, 'browser:busy', { taskId: 't1', limit: 1 });
    rememberForReplay(run, 'browser:busy', { taskId: 't2', limit: 1 });
    rememberForReplay(run, 'browser:live-view', { active: true, taskId: 't2' });
    const { emitted, socket } = recorder();
    replaySupervision(run, socket);
    expect(emitted.filter((e) => e.event === 'browser:busy')).toEqual([
      { event: 'browser:busy', payload: { taskId: 't1', limit: 1 } },
    ]);
  });

  it('retains a live view while the browser is active, and drops it the instant the run gives it up', () => {
    const run = freshRun();
    rememberForReplay(run, 'browser:live-view', {
      active: true, taskId: 't1', liveViewUrl: 'https://provider.example/watch/abc',
    });
    expect(run.liveView).toEqual({ active: true, taskId: 't1', liveViewUrl: 'https://provider.example/watch/abc' });

    // `active: false` is the run relinquishing the browser. The live-view URL
    // is a bearer capability — anyone holding it can watch the session — so
    // keeping it around after the run has given the browser up would replay a
    // link to a session that no longer exists, or to whatever the provider
    // hands the slot to next. Dropping the entry is what removes the URL too.
    rememberForReplay(run, 'browser:live-view', { active: false, taskId: 't1' });
    expect(run.liveView).toBeUndefined();
  });

  it('brings a takeover back after a reload, and drops it with the browser', () => {
    // A takeover is edge-triggered like everything else here. Without this, a
    // reload during one came back with the panel saying the agent had the page
    // while the server still had the person holding it — and Take control
    // could not repair it, because the controller treats a takeover by the
    // existing holder as a no-op.
    const run = freshRun();
    rememberForReplay(run, 'browser:live-view', { active: true, taskId: 't1' });
    rememberForReplay(run, 'browser:control', { taskId: 't1', human: true, capturing: false, confirmed: true });
    // `confirmed` is stripped, whatever it said. It is per-WATCH, and a replay
    // is by definition arriving at a new one — the page reloading is the reason
    // there is a replay. Carrying the old watch's answer over would hand the
    // fresh viewer a blind keyboard for a page it has not been shown.
    expect(run.control).toEqual({ taskId: 't1', human: true, capturing: false, confirmed: false });

    // A refusal is not a statement of ownership: it describes a moment that has
    // already passed, and replaying it into a fresh page is noise about
    // something the person did before they reloaded.
    rememberForReplay(run, 'browser:control', { taskId: 't1', detail: 'That key cannot be sent to the page.' });
    expect(run.control, 'still the last thing that said who holds it')
      .toEqual({ taskId: 't1', human: true, capturing: false, confirmed: false });

    const { emitted, socket } = recorder();
    replaySupervision(run, socket);
    // AFTER the live view, because the client files control state against the
    // browser entry for the run and drops a control message for a run it has
    // no entry for.
    expect(emitted.map((e) => e.event)).toEqual(['browser:live-view', 'browser:control']);
    expect(emitted[1]?.payload, 'the picture was left paused, and this view has not seen it')
      .toEqual({ taskId: 't1', human: true, capturing: false, confirmed: false });

    // Handing the browser back stops it being replayed at all.
    rememberForReplay(run, 'browser:control', { taskId: 't1', human: false, capturing: true });
    expect(run.control).toBeUndefined();
  });

  it('does not let a takeover outlive the browser it was a takeover of', () => {
    const run = freshRun();
    rememberForReplay(run, 'browser:live-view', { active: true, taskId: 't1' });
    rememberForReplay(run, 'browser:control', { taskId: 't1', human: true, capturing: true });

    // The run gives the browser up while the person still nominally holds it.
    rememberForReplay(run, 'browser:live-view', { active: false, taskId: 't1' });

    expect(run.liveView).toBeUndefined();
    expect(run.control, 'a live-looking panel on a dead run is its own kind of lie').toBeUndefined();
    const { emitted, socket } = recorder();
    replaySupervision(run, socket);
    expect(emitted).toEqual([]);
  });

  it('gives a reloaded page back a SECTION the run is still blocked on', () => {
    // The gate the clarification gate was copied from, and the one that never
    // got this. A reload while a section was parked left the run alive on the
    // server and the modal gone from the page — no way to answer, and the
    // section failed when its five-minute timer ran out.
    const run = freshRun();
    rememberForReplay(run, 'escalation:decision-required', {
      conversationId: 'c1', requestId: 'req-1', sectionId: 's1',
      sectionTitle: 'Section alpha', issues: [], timeoutMs: 300_000,
    });

    const { emitted, socket } = recorder();
    replaySupervision(run, socket);
    expect(emitted.map((e) => e.event)).toEqual(['escalation:decision-required']);
    expect((emitted[0]?.payload as { requestId?: string }).requestId).toBe('req-1');
  });

  it('replays what is LEFT of a section\'s five minutes, not the whole of it', () => {
    vi.useFakeTimers();
    try {
      const run = freshRun();
      rememberForReplay(run, 'escalation:decision-required', {
        conversationId: 'c1', requestId: 'req-1', sectionId: 's1', timeoutMs: 300_000,
      });
      vi.advanceTimersByTime(240_000);

      const { emitted, socket } = recorder();
      replaySupervision(run, socket);

      expect((emitted[0]?.payload as { timeoutMs?: number }).timeoutMs, 'one minute, not five').toBe(60_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a decided section down on a reconnect, which an open-only replay cannot', () => {
    // `escalation:closed` is what makes remembering these safe at all: the
    // ANSWER arrives on the socket rather than as an emit, so without a
    // reliable delete a reconnecting page could be handed back a decision that
    // had already been made.
    const run = freshRun();
    rememberForReplay(run, 'escalation:decision-required', {
      conversationId: 'c1', requestId: 'req-1', sectionId: 's1', timeoutMs: 300_000,
    });
    rememberForReplay(run, 'escalation:decision-required', {
      conversationId: 'c1', requestId: 'req-2', sectionId: 's2', timeoutMs: 300_000,
    });
    rememberForReplay(run, 'escalation:closed', { conversationId: 'c1', requestId: 'req-1' });

    const { emitted, socket } = recorder();
    replaySupervision(run, socket);

    expect(emitted.map((e) => e.event)).toEqual(['escalation:closed', 'escalation:decision-required']);
    expect((emitted[0]?.payload as { requestId?: string }).requestId).toBe('req-1');
    expect((emitted[1]?.payload as { requestId?: string }).requestId).toBe('req-2');
  });

  it('gives a reloaded page back a question the run is still blocked on', () => {
    // I argued against replaying these, because nothing could clear the record:
    // the ANSWER arrives on the socket rather than as an emit, so
    // `rememberForReplay` would never see it, and a question replayed after it
    // was answered is worse than one lost.
    //
    // `clarification:closed` removed that objection. It is emitted for every
    // ending, the answered one included, so the record now has a reliable
    // delete — and the reverse case is fixed with it: a close emitted while the
    // transport had no socket used to be dropped, leaving a dead form on screen
    // after reconnection, in front of every later question the run asked.
    const run = freshRun();
    rememberForReplay(run, 'clarification:required', {
      conversationId: 'c1', requestId: 'req-1', questions: [{ id: 'q1', prompt: 'Which account?', kind: 'text' }],
    });

    const { emitted, socket } = recorder();
    replaySupervision(run, socket);
    expect(emitted.map((e) => e.event)).toEqual(['clarification:required']);
    expect((emitted[0]?.payload as { requestId?: string }).requestId).toBe('req-1');
  });

  it('stops replaying a question the moment it is over, however it ended', () => {
    // Answered, timed out, stopped, released by teardown — `clarification:closed`
    // covers all four, which is what makes keeping the record safe at all.
    const run = freshRun();
    rememberForReplay(run, 'clarification:required', {
      conversationId: 'c1', requestId: 'req-1', questions: [{ id: 'q1', prompt: 'Which?', kind: 'text' }],
    });
    rememberForReplay(run, 'clarification:closed', { conversationId: 'c1', requestId: 'req-1' });

    const { emitted, socket } = recorder();
    replaySupervision(run, socket);

    // Never put back as OPEN — that was the whole worry about replaying these,
    // and it holds. What IS replayed is the closure, so a page that still has
    // the form on screen takes it down; a page that never had one ignores it.
    expect(emitted.map((e) => e.event), 'the ending, never the question')
      .toEqual(['clarification:closed']);
    expect((emitted[0]?.payload as { requestId?: string }).requestId).toBe('req-1');
  });

  it('replays what is LEFT of the gate, not the whole of it again', () => {
    // The payload states the gate flatly ("two minutes"), so replaying it
    // unchanged hands a reconnecting page a fresh two minutes while the
    // server's timer keeps running — the countdown would read 1:58 remaining
    // on a question about to be given up on, and somebody would start typing.
    //
    // Adjusted in SERVER time rather than by shipping an absolute deadline for
    // the client to subtract from its own clock: the two disagree, and a page
    // running fast would show a live question as already expired.
    vi.useFakeTimers();
    try {
      const run = freshRun();
      rememberForReplay(run, 'clarification:required', {
        conversationId: 'c1', requestId: 'req-1', timeoutMs: 120_000,
        questions: [{ id: 'q1', prompt: 'Which account?', kind: 'text' }],
      });
      vi.advanceTimersByTime(90_000);

      const { emitted, socket } = recorder();
      replaySupervision(run, socket);

      expect((emitted[0]?.payload as { timeoutMs?: number }).timeoutMs, 'thirty seconds, not two minutes')
        .toBe(30_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('replays a question that is out of time rather than withholding it', () => {
    // Clamped at zero, not dropped. Its own timer is about to close it and
    // `clarification:closed` is what takes the form down; withholding it here
    // would leave the page unable to show what the run is blocked on in the
    // seconds before that arrives.
    vi.useFakeTimers();
    try {
      const run = freshRun();
      rememberForReplay(run, 'clarification:required', {
        conversationId: 'c1', requestId: 'req-1', timeoutMs: 120_000,
        questions: [{ id: 'q1', prompt: 'Which?', kind: 'text' }],
      });
      vi.advanceTimersByTime(200_000);

      const { emitted, socket } = recorder();
      replaySupervision(run, socket);

      expect(emitted.map((e) => e.event)).toEqual(['clarification:required']);
      expect((emitted[0]?.payload as { timeoutMs?: number }).timeoutMs, 'never negative').toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a dead form down on a reconnect, which an open-only replay cannot', () => {
    // A full page RELOAD starts with no forms, so replaying the open set is
    // enough for it. A transient socket RECONNECT is different: the page keeps
    // what it had on screen, and absence from an open-only replay cannot remove
    // anything — so a question that closed while the transport was unbound left
    // a dead form standing, in front of every later question.
    const run = freshRun();
    rememberForReplay(run, 'clarification:required', {
      conversationId: 'c1', requestId: 'req-1', questions: [{ id: 'q1', prompt: 'Gone?', kind: 'text' }],
    });
    rememberForReplay(run, 'clarification:required', {
      conversationId: 'c1', requestId: 'req-2', questions: [{ id: 'q1', prompt: 'Still asking?', kind: 'text' }],
    });
    // The first ends while nobody is connected to hear it.
    rememberForReplay(run, 'clarification:closed', { conversationId: 'c1', requestId: 'req-1' });

    const { emitted, socket } = recorder();
    replaySupervision(run, socket);

    // Closures first, so the page settles on exactly what is still being asked.
    expect(emitted.map((e) => e.event)).toEqual(['clarification:closed', 'clarification:required']);
    expect((emitted[0]?.payload as { requestId?: string }).requestId).toBe('req-1');
    expect((emitted[1]?.payload as { requestId?: string }).requestId).toBe('req-2');
  });

  it('keeps an outstanding approval until permission:resolved names it, keyed by id or requestId', () => {
    const run = freshRun();
    rememberForReplay(run, 'permission:user-required', { id: 'req-1', conversationId: 'c1', tool: 'browser_control' });
    // The escalator's own expiry path (parkApproval's timeout in runs.ts)
    // emits with no `id` field, only `requestId` — the fallback exists so an
    // expired request is bookkept exactly like a fresh one, instead of being
    // silently dropped for want of the field this code checked first.
    rememberForReplay(run, 'permission:user-required', { requestId: 'req-2', conversationId: 'c1', tool: 'browser_control' });
    expect(run.approvals?.size).toBe(2);

    rememberForReplay(run, 'permission:resolved', { requestId: 'req-1', reason: 'decided' });
    // Answered once, it must not come back on the next reload — replaying it
    // would offer Allow/Deny for a question the SDK already resolved.
    expect(run.approvals?.has('req-1')).toBe(false);
    expect(run.approvals?.has('req-2')).toBe(true);
  });

  it('hands a reconnecting socket back the live view and every outstanding approval', () => {
    const run = freshRun();
    rememberForReplay(run, 'browser:live-view', {
      active: true, taskId: 't1', liveViewUrl: 'https://provider.example/watch/abc',
    });
    rememberForReplay(run, 'permission:user-required', { id: 'req-1', conversationId: 'c1' });
    rememberForReplay(run, 'permission:user-required', { id: 'req-2', conversationId: 'c1' });

    const { emitted, socket } = recorder();
    replaySupervision(run, socket);

    expect(emitted).toEqual([
      { event: 'browser:live-view', payload: { active: true, taskId: 't1', liveViewUrl: 'https://provider.example/watch/abc' } },
      { event: 'permission:user-required', payload: { id: 'req-1', conversationId: 'c1' } },
      { event: 'permission:user-required', payload: { id: 'req-2', conversationId: 'c1' } },
    ]);
  });

  it('replays nothing once the run is done, even with a live view or approval still sitting on it', () => {
    // `done` is checked first, unconditionally. A run can finish
    // (`session:complete`) with its last-known browser state still
    // `active: true`, or with an approval that was never answered — this
    // guard is what stops a reload from being handed a Stop button for a
    // browser session, or a prompt for a decision, that the run is no longer
    // there to act on either way.
    const run = freshRun({ done: true });
    rememberForReplay(run, 'browser:live-view', { active: true, taskId: 't1' });
    rememberForReplay(run, 'permission:user-required', { id: 'req-1', conversationId: 'c1' });

    const { emitted, socket } = recorder();
    replaySupervision(run, socket);

    expect(emitted).toEqual([]);
  });

  it('hands back the extended-context question a reload lost', () => {
    // The last gate with no replay, and the only one whose absence SPENDS
    // money. The SDK's gate resolves TRUE on its two-minute timeout — that is
    // deliberate, since the feature is opt-in and the budget cap is the real
    // guardrail — so a page that reloaded while the question was up could not
    // answer it, the timer ran out, and the run compacted anyway. The user was
    // asked before the money was spent and then it was spent without them.
    const run = freshRun();
    rememberForReplay(run, 'context:approval-required', {
      conversationId: 'c1', inputTokens: 400_000, windowTokens: 128_000, multiplier: 2, estChunks: 7,
    });

    const { emitted, socket } = recorder();
    replaySupervision(run, socket);

    expect(emitted.map((e) => e.event)).toEqual(['context:approval-required']);
    expect((emitted[0]?.payload as { estChunks?: number }).estChunks).toBe(7);
  });

  it('takes the context question down instead of putting an answered one back', () => {
    // The same rule the questionnaire gate is held to, and the reason the gate
    // now announces its own ending at all. The ANSWER arrives as an inbound
    // socket message that `rememberForReplay` never sees, so without a closure
    // event there was no reliable delete — and a reconnect would have handed
    // back a question that had already been decided, with buttons reaching a
    // gate that was gone.
    //
    // A single slot rather than a keyed map, because the gate is a single slot:
    // `Cascade.pendingContextApproval` holds one callback, so a run can only be
    // asking this once.
    const run = freshRun();
    rememberForReplay(run, 'context:approval-required', {
      conversationId: 'c1', inputTokens: 400_000, windowTokens: 128_000, multiplier: 2, estChunks: 7,
    });
    rememberForReplay(run, 'context:approval-closed', { conversationId: 'c1' });

    const { emitted, socket } = recorder();
    replaySupervision(run, socket);

    // The closure and not the question: a page that kept the dialog through a
    // transient reconnect has it taken down, and a page that reloaded is not
    // shown one it already answered.
    expect(emitted.map((e) => e.event), 'the ending, never the question').toEqual(['context:approval-closed']);
  });

  it('gives a page that comes back the work so far: each agent as it stands, what it thinks, and the words written', () => {
    const run = freshRun({ runId: 'r1', conversationId: 'c1' });
    const told = (event: string, payload: object) => rememberForReplay(run, event, { conversationId: 'c1', ...payload });
    told('tier:status', { tierId: 't1', role: 'T1', label: 'Administrator', model: 'openai:big', status: 'ACTIVE' });
    told('tier:status', { tierId: 't3-a', role: 'T3', label: 'Chapters', status: 'ACTIVE', currentAction: 'Drafting' });
    told('tier:thinking', { tierId: 't3-a', role: 'T3', call: 0, text: 'The harbour ', done: false });
    told('tier:thinking', { tierId: 't3-a', role: 'T3', call: 0, text: 'is empty', done: false });
    // What an event leaves out, or leaves blank, stays as it was said before.
    told('tier:status', { tierId: 't1', label: '', status: 'ACTIVE', currentAction: 'Reviewing' });
    const back = recorder();
    replaySupervision(run, back.socket);
    expect(back.emitted).toHaveLength(1);
    const [{ event, payload }] = back.emitted as [{ event: string; payload: Record<string, unknown> }];
    expect(event).toBe('run:progress');
    expect(payload).toMatchObject({ runId: 'r1', conversationId: 'c1', last: { tierId: 't1', currentAction: 'Reviewing' }, thinking: [{ tierId: 't3-a', role: 'T3', call: 0, text: 'The harbour is empty' }] });
    expect(payload['agents']).toEqual([
      { conversationId: 'c1', tierId: 't1', role: 'T1', label: 'Administrator', model: 'openai:big', status: 'ACTIVE', currentAction: 'Reviewing' },
      { conversationId: 'c1', tierId: 't3-a', role: 'T3', label: 'Chapters', status: 'ACTIVE', currentAction: 'Drafting' },
    ]);
    expect(payload['text']).toBeUndefined();

    // Only the answer's own words, and with them there is no "now doing" line any more.
    told('stream:token', { tierId: 't3-a', text: 'a worker thinking aloud', primary: false });
    told('stream:token', { tierId: 't1', text: 'Chapter one. ', primary: true });
    told('stream:token', { tierId: 't1', text: 'The rain', primary: true });
    const again = recorder();
    replaySupervision(run, again.socket);
    expect(again.emitted[0]!.payload).toMatchObject({ text: 'Chapter one. The rain' });
    expect(again.emitted[0]!.payload).not.toHaveProperty('last');
  });

  it('keeps the end of long thinking, not all of it', () => {
    const run = freshRun({ runId: 'r1' });
    const think = (call: number, text: string, done = false) => rememberForReplay(run, 'tier:thinking', { tierId: 't3-a', call, text, done });
    think(0, 'x'.repeat(3000), true);
    for (let i = 0; i < 500; i++) think(1, `piece ${i} `);
    const { emitted, socket } = recorder();
    replaySupervision(run, socket);
    const thinking = (emitted[0]!.payload as { thinking: Array<{ call: number; text: string }> }).thinking;
    expect(thinking.map((t) => t.call)).toEqual([1]);
    expect(thinking[0]!.text.length).toBeLessThanOrEqual(4000);
    expect(thinking[0]!.text).toMatch(/^….*piece 499 $/);
  });

  it('says again what was said once and is still true of the run, before what it asks', () => {
    const run = freshRun({ runId: 'r1', conversationId: 'c1' });
    rememberForReplay(run, 'context:compacted', { runId: 'r1', kind: 'input', chunks: 3 });
    rememberForReplay(run, 'provider:exhausted', { runId: 'r1', provider: 'openai', failedOverTo: 'gemini' });
    rememberForReplay(run, 'context:approval-required', { runId: 'r1', inputTokens: 9 });
    const { emitted, socket } = recorder();
    replaySupervision(run, socket);
    expect(emitted.map((e) => e.event)).toEqual(['context:compacted', 'provider:exhausted', 'context:approval-required']);
  });

  it('replays nothing for a run that never touched the browser or a dangerous tool', () => {
    // The common case, and it has to stay silent: most runs never open a
    // browser or hit an approval gate, so adopting one of them on reconnect
    // must not manufacture events that never happened.
    const run = freshRun();
    const { emitted, socket } = recorder();
    replaySupervision(run, socket);
    expect(emitted).toEqual([]);
  });
});

// The ORDER is the property, and it was wrong: `replaySupervision` ran inside
// `adopt()`, long before `run:resumed` went out. A first-turn reload has no
// conversation id of its own — the ack that would have carried it is exactly
// what the reload lost — so the replayed live view and approval prompt arrived
// unattributable, were filtered out as belonging to some other chat, and never
// came again, because they are one-shot. The page then sat attached to a run
// still driving a browser with neither the view nor the Stop button; worst
// after "Allow for this run", where the escalator will never prompt again.
describe('a reconnecting page is told what it owns before it is handed the state', () => {
  function recorder() {
    const emitted: Array<{ event: string; payload: unknown }> = [];
    return {
      emitted,
      socket: { emit: (event: string, payload: unknown) => { emitted.push({ event, payload }); return true; } },
    };
  }
  function runWithBrowser(conversationId: string): LiveRun {
    const run = {
      controller: new AbortController(),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      transport: new RebindableTransport({ emit: () => true, on: () => undefined, off: () => undefined } as any),
      done: false,
      conversationId,
    } as LiveRun;
    rememberForReplay(run, 'browser:live-view', { conversationId, taskId: 't1', liveViewUrl: 'https://v.example/a', active: true });
    rememberForReplay(run, 'permission:user-required', { conversationId, id: 'req-1' });
    return run;
  }

  it('emits run:resumed first, then everything replayed for it', () => {
    const { emitted, socket } = recorder();
    const run = runWithBrowser('conv-held');

    resumeAndReplay(socket, { active: 1, active_conversations: ['conv-held'] }, [run]);

    // Order, asserted as a sequence rather than as membership: every replayed
    // event after this one is unattributable if `run:resumed` has not landed.
    expect(emitted.map((e) => e.event)).toEqual([
      'run:resumed',
      'browser:live-view',
      'permission:user-required',
    ]);
  });

  it('names the conversations still running, so a first-turn reload can claim them', () => {
    // Without this the page has to infer its own id from whichever event
    // arrives next — which is precisely the inference the ordering bug broke.
    const { emitted, socket } = recorder();
    resumeAndReplay(socket, { active: 1, active_conversations: ['conv-held'] }, [runWithBrowser('conv-held')]);

    const resumed = emitted[0]!.payload as { active_conversations?: string[] };
    expect(resumed.active_conversations).toEqual(['conv-held']);
  });

  it('replays nothing when there is nothing owed', () => {
    const { emitted, socket } = recorder();
    resumeAndReplay(socket, { active: 0, finished: [] }, []);
    expect(emitted.map((e) => e.event)).toEqual(['run:resumed']);
  });
});
