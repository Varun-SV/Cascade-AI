// Projects, shared chats, scheduled tasks and notifications: real routes, a real database
// file, and runs against a stand-in model server.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createApp, inlineScriptHashes } from './app.js';
import { CloudStore } from './db.js';
import { SESSION_COOKIE_NAME, createSessionToken } from './auth/session.js';
import type { CloudEnv } from './env.js';
import { _resetActiveRunsForTests, beginRun } from './entitlements.js';
import { Notifier, isPushService, type PushSubscription } from './push.js';
import { FAILURES_BEFORE_PAUSE, ScheduleRunner, type ScheduleOutcome } from './schedules.js';
import { HttpRunSink } from './openai-compat.js';
import { parseChatRunPayload, runChatTurn } from './runs.js';
import { startStubOpenAIServer, type StubOpenAIServer } from './test-support/stub-openai-server.js';

const SECRET = 'x'.repeat(20);
let dir: string;
let store: CloudStore;
let server: http.Server;
let base: string;
let model: StubOpenAIServer;
let runner: ScheduleRunner;
let outcomes: ScheduleOutcome[];
/** Whose pages were told that their list of chats is another. */
let told: string[];
const env = (): CloudEnv => ({
  PORT: 0, SESSION_SECRET: SECRET, DATA_DIR: dir, WEB_ORIGIN: 'http://localhost:5173',
  OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787', CLOUD_DEV_BYPASS: false, MAX_COST_PER_RUN_USD: 1, RAZORPAY_PRICE_LABEL: 'n/a',
  APP_PROVIDER_KEYS_SECRET: 'k'.repeat(40),
} as CloudEnv);

const user = (name: string) => {
  const u = store.upsertUser({ provider: 'dev', providerId: name, email: null, name, avatar: null });
  return { id: u.id, cookie: `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: u.id }, SECRET)}` };
};
type User = ReturnType<typeof user>;
const call = async (who: User | null, method: string, pathname: string, body?: unknown) => {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: { ...(who ? { Cookie: who.cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, headers: res.headers, body: (res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text()) as any };
};
const saveKeys = (who: User) => call(who, 'PUT', '/api/apps/provider-keys', { providers: [{ type: 'openai-compatible', baseUrl: model.url, apiKey: 'k', model: 'stub-model' }] });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-chat-features-'));
  store = new CloudStore(path.join(dir, 'cloud.db'));
  model = await startStubOpenAIServer();
  outcomes = [];
  told = [];
  runner = new ScheduleRunner(env(), store, (o) => outcomes.push(o));
  server = http.createServer(createApp(env(), store, { scheduleRunner: runner, chatsChanged: (userId) => { told.push(userId); } }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  runner.stop();
  await runner.settled();
  await new Promise<void>((r) => server.close(() => r()));
  await model.close();
  store.close();
  _resetActiveRunsForTests();
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('projects', () => {
  it('do not push the chats outside them off the list', async () => {
    const ann = user('ann');
    const outside = store.createConversation(ann.id, 'Outside');
    const { project } = (await call(ann, 'POST', '/api/projects', { name: 'P', instructions: '' })).body;
    for (let i = 0; i < 55; i++) {
      store.projects.assign(store.createConversation(ann.id, `In ${i}`).id, ann.id, project.id);
    }
    const ids = (await call(ann, 'GET', '/api/conversations')).body.conversations.map((c: { id: string }) => c.id);
    expect(ids.at(-1)).toBe(outside.id);
    expect(new Set(ids).size).toBe(51);
  });

  it('group a person\'s own chats, and let go of them when deleted', async () => {
    const [ann, bob] = [user('ann'), user('bob')];
    const { project } = (await call(ann, 'POST', '/api/projects', { name: ' Thesis ', instructions: 'Answer in German.' })).body;
    expect(project).toMatchObject({ name: 'Thesis', chats: 0 });
    const [inside, outside] = [store.createConversation(ann.id, 'a'), store.createConversation(ann.id, 'b')];
    expect((await call(ann, 'PUT', `/api/conversations/${inside.id}/project`, { projectId: project.id })).status).toBe(200);
    expect((await call(ann, 'GET', `/api/projects/${project.id}/conversations`)).body.conversations.map((c: { id: string }) => c.id)).toEqual([inside.id]);
    expect((await call(ann, 'GET', '/api/conversations')).body.projects[0].chats).toBe(1);

    // Another account can neither see it, change it, nor put a chat in it.
    const bobs = store.createConversation(bob.id, 'c');
    expect((await call(bob, 'GET', '/api/conversations')).body.projects).toEqual([]);
    expect((await call(bob, 'GET', `/api/projects/${project.id}/conversations`)).status).toBe(404);
    expect((await call(bob, 'PUT', `/api/projects/${project.id}`, { name: 'x' })).status).toBe(404);
    expect((await call(bob, 'DELETE', `/api/projects/${project.id}`)).status).toBe(404);
    expect((await call(bob, 'PUT', `/api/conversations/${bobs.id}/project`, { projectId: project.id })).status).toBe(404);
    expect((await call(bob, 'PUT', `/api/conversations/${outside.id}/project`, { projectId: null })).status).toBe(404);

    expect((await call(ann, 'DELETE', `/api/projects/${project.id}`)).status).toBe(200);
    expect(store.getConversation(inside.id, ann.id)).toMatchObject({ projectId: null });
  });

  it('need a name, and keep instructions to a length a run can carry', async () => {
    const ann = user('ann');
    for (const bad of [{ name: ' ' }, { name: 'x'.repeat(81) }, { name: 'x', instructions: 'y'.repeat(8001) }, { name: 'x', instructions: 3 }]) {
      expect((await call(ann, 'POST', '/api/projects', bad)).status).toBe(400);
    }
  });
});

describe('a project\'s instructions', () => {
  it('reach every run in its chats, and no run elsewhere', async () => {
    const ann = user('ann');
    await saveKeys(ann);
    const { project } = (await call(ann, 'POST', '/api/projects', { name: 'Thesis', instructions: 'Always answer in German.' })).body;
    const run = (over: object) => runChatTurn(parseChatRunPayload({
      prompt: 'Compare the economic consequences of the two treaties in detail', providers: [{ type: 'openai-compatible', baseUrl: model.url, apiKey: 'k', model: 'stub-model' }], ...over,
    }), { env: env(), store, userId: ann.id, socket: new HttpRunSink(() => {}), interactive: false });
    const inProject = await run({ projectId: project.id });
    expect(store.getConversation(inProject.conversationId, ann.id)!.projectId).toBe(project.id);
    expect(model.bodies.some((b) => b.includes('Always answer in German.') && b.includes('Thesis'))).toBe(true);
    model.bodies.length = 0;
    const elsewhere = await run({ projectId: 'someone-elses' });
    expect(store.getConversation(elsewhere.conversationId, ann.id)!.projectId).toBeNull();
    expect(model.bodies.length).toBeGreaterThan(0);
    expect(model.bodies.join()).not.toContain('German');
  });
});

describe('a shared chat', () => {
  const PICTURE = '11111111-2222-4333-8444-555555555555';
  const chat = (who: User) => store.importConversation(who.id, 'Trip plan', null, [
    { role: 'user', content: `Plan a trip. My file is /api/files/${PICTURE}` },
    { role: 'assistant', content: 'Go to Goa.' },
  ]);

  it('can be read by anyone with the link, as it was then, until its owner ends it', async () => {
    const [ann, bob] = [user('ann'), user('bob')];
    const c = chat(ann);
    expect((await call(ann, 'GET', `/api/conversations/${c.id}/share`)).body.share).toBeNull();
    expect((await call(bob, 'PUT', `/api/conversations/${c.id}/share`, {})).status).toBe(404);
    const { share } = (await call(ann, 'PUT', `/api/conversations/${c.id}/share`, {})).body;
    expect(share.token).toMatch(/^[\w-]{24}$/);

    const read = await call(null, 'GET', `/api/shared/${share.token}`);
    expect(read.body).toMatchObject({ title: 'Trip plan', messages: [{ role: 'user' }, { role: 'assistant', content: 'Go to Goa.' }] });
    // Nothing of whose it is, or what it cost.
    expect(JSON.stringify(read.body)).not.toMatch(new RegExp(`${ann.id}|ann|receipt|${c.id}`));
    expect(read.headers.get('cache-control')).toBe('no-store');
    expect(read.headers.get('x-robots-tag')).toContain('noindex');

    // A later message is not in it until the owner updates it, behind the same link.
    store.addMessage({ conversationId: c.id, role: 'assistant', content: 'Later.', parentId: store.getConversation(c.id, ann.id)!.activeLeafId });
    expect((await call(null, 'GET', `/api/shared/${share.token}`)).body.messages).toHaveLength(2);
    expect((await call(ann, 'PUT', `/api/conversations/${c.id}/share`, {})).body.share.token).toBe(share.token);
    expect((await call(null, 'GET', `/api/shared/${share.token}`)).body.messages).toHaveLength(3);

    await call(bob, 'DELETE', `/api/conversations/${c.id}/share`);
    expect((await call(null, 'GET', `/api/shared/${share.token}`)).status).toBe(200);
    await call(ann, 'DELETE', `/api/conversations/${c.id}/share`);
    expect((await call(null, 'GET', `/api/shared/${share.token}`)).status).toBe(404);
  });

  it('ends with the chat', async () => {
    const ann = user('ann');
    const c = chat(ann);
    const { share } = (await call(ann, 'PUT', `/api/conversations/${c.id}/share`, {})).body;
    await call(ann, 'DELETE', `/api/conversations/${c.id}`);
    expect((await call(null, 'GET', `/api/shared/${share.token}`)).status).toBe(404);
  });

  it('shows which models answered and for how much only when asked to', async () => {
    const ann = user('ann');
    const c = store.createConversation(ann.id, 'x');
    const q = store.addMessage({ conversationId: c.id, role: 'user', content: 'q' });
    store.addMessage({ conversationId: c.id, role: 'assistant', content: '<think>they seem unsure</think>\na', parentId: q.id, model: 'openai:small', costUsd: 0.002, why: JSON.stringify({ savedUsd: 0.01, decisions: ['private'] }) });
    const { share } = (await call(ann, 'PUT', `/api/conversations/${c.id}/share`, { receipts: true })).body;
    expect((await call(null, 'GET', `/api/shared/${share.token}`)).body.messages[1]).toEqual({ role: 'assistant', content: 'a', receipt: { model: 'openai:small', costUsd: 0.002, savedUsd: 0.01 } });
  });

  it('shows or hides them later without sharing what was written since', async () => {
    const [ann, bob] = [user('ann'), user('bob')];
    const c = store.createConversation(ann.id, 'x');
    const q = store.addMessage({ conversationId: c.id, role: 'user', content: 'q' });
    const a = store.addMessage({ conversationId: c.id, role: 'assistant', content: 'a', parentId: q.id, model: 'openai:small', costUsd: 0.002 });
    expect((await call(ann, 'PATCH', `/api/conversations/${c.id}/share`, { receipts: true })).status).toBe(404); // makes no link
    const { share } = (await call(ann, 'PUT', `/api/conversations/${c.id}/share`, {})).body;
    store.addMessage({ conversationId: c.id, role: 'assistant', content: 'Private, later.', parentId: a.id });
    const read = async () => (await call(null, 'GET', `/api/shared/${share.token}`)).body.messages;

    expect((await call(bob, 'PATCH', `/api/conversations/${c.id}/share`, { receipts: true })).status).toBe(404);
    expect(await read()).toEqual([{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }]);
    expect((await call(ann, 'PATCH', `/api/conversations/${c.id}/share`, { receipts: true })).body.share).toMatchObject({ token: share.token, receipts: true, messages: 2 });
    expect(await read()).toEqual([{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a', receipt: { model: 'openai:small', costUsd: 0.002, savedUsd: 0 } }]);
    await call(ann, 'PATCH', `/api/conversations/${c.id}/share`, { receipts: false });
    expect(await read()).toEqual([{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }]);
  });

  it('gives out the pictures its answers show, and no other file', async () => {
    const ann = user('ann');
    const filesDir = path.join(dir, 'tenants', ann.id, 'files');
    await fs.mkdir(filesDir, { recursive: true });
    const add = async (name: string, mime: string) => {
      const f = store.addFile({ userId: ann.id, name, mime, size: 3 });
      await fs.writeFile(path.join(filesDir, f.id), 'abc');
      return f.id;
    };
    const [shown, typed, sheet] = [await add('a.png', 'image/png'), await add('b.png', 'image/png'), await add('c.csv', 'text/csv')];
    const c = store.importConversation(ann.id, 'x', null, [
      { role: 'user', content: `look at /api/files/${typed}` },
      { role: 'assistant', content: `![a](/api/files/${shown}) and /api/files/${sheet}` },
    ]);
    const { share } = (await call(ann, 'PUT', `/api/conversations/${c.id}/share`, {})).body;
    const { messages } = (await call(null, 'GET', `/api/shared/${share.token}`)).body;
    expect(messages[1].content).toContain(`![a](/api/shared/${share.token}/files/${shown})`);
    const file = await call(null, 'GET', `/api/shared/${share.token}/files/${shown}`);
    expect([file.status, file.body, file.headers.get('x-content-type-options')]).toEqual([200, 'abc', 'nosniff']);
    expect(file.headers.get('content-security-policy')).toContain('sandbox');
    for (const id of [typed, sheet, '..%2f..%2fcloud.db']) expect((await call(null, 'GET', `/api/shared/${share.token}/files/${id}`)).status).toBe(404);
  });

  it('can be gone on with in the reader\'s own account', async () => {
    const [ann, bob] = [user('ann'), user('bob')];
    const c = store.importConversation(ann.id, 'x', null, [{ role: 'user', content: 'draw' }, { role: 'assistant', content: `Here: ![a cat](/api/files/${PICTURE})` }]);
    const { share } = (await call(ann, 'PUT', `/api/conversations/${c.id}/share`, {})).body;
    expect((await call(null, 'POST', `/api/shared/${share.token}/continue`)).status).toBe(401);
    const { conversationId } = (await call(bob, 'POST', `/api/shared/${share.token}/continue`)).body;
    expect(store.getMessages(conversationId).map((m) => m.content)).toEqual(['draw', 'Here: *[Picture: a cat]*']);
    expect(store.getConversation(conversationId, bob.id)).not.toBeNull();
  });
});

it('names a page\'s own inline scripts for its policy, and no other', () => {
  const hash = (s: string) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;
  expect(inlineScriptHashes('<script>\n a()\n</script><script type="module" src="/x.js"></script><SCRIPT defer>b()</SCRIPT >')).toBe(`${hash('\n a()\n')} ${hash('b()')}`);
  expect(inlineScriptHashes('')).toBe('');
});

it('lists a chat with something new, however many are newer', async () => {
  const ann = user('ann');
  const old = store.createConversation(ann.id, 'Old, and unread');
  store.addMessage({ conversationId: old.id, role: 'assistant', content: 'Here it is.', parentId: null });
  store.setUnseen(old.id, true);
  const read = store.createConversation(ann.id, 'Old, and read');
  for (let i = 0; i < 60; i++) store.createConversation(ann.id, `Newer ${i}`);
  const listed = async () => (await call(ann, 'GET', '/api/conversations')).body.conversations as Array<{ id: string; title: string; said?: string; updatedAt: number }>;
  const chats = await listed();
  expect(chats.filter((c) => c.id === old.id)).toMatchObject([{ said: 'Here it is.' }]);
  expect(chats.some((c) => c.id === read.id)).toBe(false);
  expect(chats.map((c) => c.updatedAt)).toEqual(chats.map((c) => c.updatedAt).sort((a, b) => b - a));
  await call(ann, 'GET', `/api/conversations/${old.id}/messages`);
  expect((await listed()).some((c) => c.id === old.id)).toBe(false);
});

describe('scheduled tasks', () => {
  const daily = { name: 'Morning news', prompt: 'What happened overnight in space travel, with sources?', rule: { every: 'day', hour: 8, minute: 0 }, timeZone: 'Asia/Kolkata' };
  const make = async (who: User, over = {}) => (await call(who, 'POST', '/api/schedules', { ...daily, ...over })).body.schedule as { id: string; nextAt: number };

  it('run when due, each answer in the same chat, which shows as unseen until opened', async () => {
    const ann = user('ann');
    await saveKeys(ann);
    expect((await call(ann, 'GET', '/api/schedules')).body.keys).toBe('saved');
    const s = await make(ann);
    runner.look(s.nextAt - 1);
    await runner.settled();
    expect(outcomes).toEqual([]);

    runner.look(s.nextAt);
    await runner.settled();
    expect(outcomes).toMatchObject([{ error: null, paused: false }]);
    const { conversationId } = outcomes[0]!;
    expect(store.getConversation(conversationId!, ann.id)).toMatchObject({ title: 'Morning news', unseen: true });
    const after = store.schedules.get(s.id, ann.id)!;
    expect(after).toMatchObject({ lastStatus: 'done', conversationId, nextAt: s.nextAt + 86_400_000 });

    // The website reads it also while nobody looks, and says when somebody does.
    await call(ann, 'GET', `/api/conversations/${conversationId}/messages?seen=0`);
    expect(store.getConversation(conversationId!, ann.id)!.unseen).toBe(true);
    await call(ann, 'GET', `/api/conversations/${conversationId}/messages`);
    expect(store.getConversation(conversationId!, ann.id)!.unseen).toBe(false);
    runner.look(after.nextAt);
    await runner.settled();
    // The list has how it begins, and it can be marked as seen from there, one or all; not by somebody else.
    const listed = async () => ((await call(ann, 'GET', '/api/conversations')).body.conversations as Array<{ unseen: boolean; said?: string; activeLeafId: string }>)[0]!;
    const { activeLeafId: leaf } = await listed();
    expect(await listed()).toMatchObject({ unseen: true, said: expect.any(String) });
    const [question] = store.getMessages(conversationId!);
    told = [];
    for (const [who, chat, unseen] of [[user('bob'), { id: conversationId, leaf }, true], [ann, { id: 'another', leaf }, true], [ann, { id: conversationId, leaf: question!.id }, true], [ann, { id: conversationId, leaf }, false], [ann, { id: conversationId, leaf }, false]] as const) {
      expect((await call(who, 'POST', '/api/conversations/seen', { chats: [chat] })).status).toBe(200);
      expect((await listed()).unseen).toBe(unseen);
    }
    // Their other pages hear of it once, when it changed something.
    expect(told).toEqual([ann.id]);
    store.setUnseen(conversationId!, 'failed');
    expect(await listed()).toMatchObject({ unseen: true, failed: true });
    for (const body of [{}, { chats: [{ id: 7, leaf }] }, { chats: [{ id: conversationId }] }]) expect((await call(ann, 'POST', '/api/conversations/seen', body)).status).toBe(400);
    await call(ann, 'GET', `/api/conversations/${conversationId}/messages`);
    expect((await listed()).unseen).toBe(false);
    expect(told).toEqual([ann.id, ann.id]);
    expect(outcomes[1]!.conversationId).toBe(conversationId);
    expect(store.getMessages(conversationId!).map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('are told the time there, and use the person\'s connectors only when allowed to', async () => {
    const ann = user('ann');
    await saveKeys(ann);
    const connectors = vi.spyOn(store, 'listEnabledMcpServerRows');
    const s = await make(ann);
    runner.look(s.nextAt);
    await runner.settled();
    expect(model.bodies.join()).toMatch(/scheduled task .{0,3}"Morning news.{0,40}It is now [A-Z][a-z]+day.{5,30}08:00 \(Asia\/Kolkata\)/);
    expect(connectors).not.toHaveBeenCalled();
    await call(ann, 'PUT', `/api/schedules/${s.id}`, { ...daily, connectors: true });
    runner.look(store.schedules.get(s.id, ann.id)!.nextAt);
    await runner.settled();
    expect(connectors).toHaveBeenCalled();
  });

  it('are run once after the server was off, not once for every time missed', async () => {
    const ann = user('ann');
    await saveKeys(ann);
    const s = await make(ann, { rule: { every: 'hour', minute: 0 } });
    const late = s.nextAt + 10 * 3_600_000 + 1;
    runner.look(late);
    await runner.settled();
    runner.look(late + 1);
    await runner.settled();
    expect(outcomes).toHaveLength(1);
  });

  it('are started again by the next server when a restart cut them short, but not for ever', async () => {
    const ann = user('ann');
    await saveKeys(ann);
    const s = store.schedules.get((await make(ann)).id, ann.id)!;
    expect(store.schedules.begin(s, 1)).toBe(true);
    expect(store.schedules.begin(s, 1)).toBe(false); // never twice at once
    store.schedules.recover(5);
    expect(store.schedules.due(5, 9).map((d) => d.id)).toEqual([s.id]);
    store.schedules.begin(s, 6);
    store.schedules.recover(7);
    expect(store.schedules.due(7, 9)).toEqual([]);
    expect(store.schedules.get(s.id, ann.id)).toMatchObject({ lastStatus: 'failed', lastError: 'The server restarted while this ran.' });
  });

  it('without keys on the server say so, and are paused after failing a few times', async () => {
    const ann = user('ann');
    user('bob'); // two accounts: this server's own keys, if any, are not for them
    const s = await make(ann);
    expect((await call(ann, 'GET', '/api/schedules')).body.keys).toBe('none');
    expect((await call(ann, 'POST', `/api/schedules/${s.id}/run`)).status).toBe(409);
    for (let i = 0; i < FAILURES_BEFORE_PAUSE; i++) {
      runner.look(store.schedules.get(s.id, ann.id)!.nextAt);
      await runner.settled();
    }
    expect(outcomes.map((o) => o.paused)).toEqual([false, false, true]);
    expect(outcomes[2]!.error).toContain('No model keys are kept on the server');
    expect(store.schedules.get(s.id, ann.id)).toMatchObject({ enabled: false, lastStatus: 'failed' });
    // Turned on again, it starts from zero.
    await call(ann, 'PUT', `/api/schedules/${s.id}`, { ...daily, enabled: true });
    runner.look(store.schedules.get(s.id, ann.id)!.nextAt);
    await runner.settled();
    expect(outcomes[3]!.paused).toBe(false);
  });

  it('wait their turn when all of the person\'s runs are going', async () => {
    const ann = user('ann');
    await saveKeys(ann);
    const s = await make(ann);
    const release: Array<() => void> = [];
    try { for (;;) release.push(beginRun(ann.id, 'free')); } catch { /* full */ }
    runner.look(s.nextAt);
    await runner.settled();
    expect(outcomes).toEqual([]);
    expect(store.schedules.get(s.id, ann.id)).toMatchObject({ lastStatus: null, nextAt: s.nextAt + 120_000 });
    release.forEach((r) => r());
    runner.look(s.nextAt + 120_000);
    await runner.settled();
    expect(outcomes).toMatchObject([{ error: null }]);
  });

  it('belong to one person, and are checked before they are kept', async () => {
    const [ann, bob] = [user('ann'), user('bob')];
    const s = await make(ann);
    expect((await call(bob, 'GET', '/api/schedules')).body.schedules).toEqual([]);
    expect((await call(bob, 'PUT', `/api/schedules/${s.id}`, daily)).status).toBe(404);
    expect((await call(bob, 'POST', `/api/schedules/${s.id}/run`)).status).toBe(404);
    expect((await call(bob, 'DELETE', `/api/schedules/${s.id}`)).status).toBe(404);
    for (const bad of [{ name: '' }, { prompt: ' ' }, { timeZone: 'Mars/Olympus' }, { rule: { every: 'minute' } }, { rule: { every: 'day', hour: 24, minute: 0 } }]) {
      expect((await call(ann, 'POST', '/api/schedules', { ...daily, ...bad })).status).toBe(400);
    }
    // Only a clear yes lets one use the person's connectors.
    expect(store.schedules.get(s.id, ann.id)!.connectors).toBe(false);
  });
});

describe('notifications', () => {
  const browser = (n: number): PushSubscription => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } });

  it('are only ever sent to a browser maker\'s push service', () => {
    for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/x', 'https://wns2-by3p.notify.windows.com/w/?token=x']) expect(isPushService(ok)).toBe(true);
    for (const no of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8080/x', 'https://fcm.googleapis.com.evil.example/x', 'https://evilpush.apple.com.example/x', 'https://user@fcm.googleapis.com/x', 'https://169.254.169.254/', 'nonsense']) expect(isPushService(no)).toBe(false);
  });

  it('go to every browser the person turned them on in, and forget one that is gone', async () => {
    const [ann, bob] = [user('ann'), user('bob')];
    for (const n of [1, 2]) expect((await call(ann, 'POST', '/api/push/subscriptions', browser(n))).status).toBe(201);
    expect((await call(ann, 'POST', '/api/push/subscriptions', { ...browser(1), endpoint: 'https://localhost/x' })).status).toBe(400);
    await call(bob, 'DELETE', '/api/push/subscriptions', { endpoint: browser(1).endpoint });
    const sent: Array<[string, string]> = [];
    const notifier = new Notifier(env(), store, async (s, payload) => {
      sent.push([s.endpoint, payload]);
      if (s.endpoint.endsWith('2')) throw Object.assign(new Error('gone'), { statusCode: 410 });
    });
    await notifier.notify(ann.id, { title: 'Trip', body: 'Your answer is ready.', conversationId: 'c1' });
    expect(sent.map(([to]) => to).sort()).toEqual([browser(1).endpoint, browser(2).endpoint]);
    expect(JSON.parse(sent[0]![1])).toEqual({ title: 'Trip', body: 'Your answer is ready.', conversationId: 'c1' });
    expect(store.push.list(ann.id).map((s) => s.endpoint)).toEqual([browser(1).endpoint]);

    // The same browser, signed in to another account: that account's from now on.
    await call(bob, 'POST', '/api/push/subscriptions', browser(1));
    expect([store.push.has(ann.id), store.push.has(bob.id)]).toEqual([false, true]);
  });

  it('keep the server\'s identity across restarts, readable by it alone', async () => {
    const key = (await call(user('ann'), 'GET', '/api/push/key')).body.publicKey;
    expect(new Notifier(env(), store).publicKey).toBe(key);
    if (process.platform !== 'win32') expect((await fs.stat(path.join(dir, 'push-keys.json'))).mode & 0o777).toBe(0o600);
  });
});
