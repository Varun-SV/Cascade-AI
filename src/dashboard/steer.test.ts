// What the user says to a run going on in the desktop app: to that session's run, its state back to
// the app, and kept with the chat between the request and the answer.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import parser from 'socket.io-msgpack-parser';
import { io as client } from 'socket.io-client';
import { describe, expect, it, vi } from 'vitest';
import type { CascadeConfig, StoredMessage } from '../types.js';
import { RunProgress } from '../core/run-progress.js';
import { DashboardServer } from './server.js';
import { DashboardSocket } from './websocket.js';

const config = {
  version: '1.0', defaultIdentityId: 'default', providers: [], models: {}, tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false },
  hooks: {}, dashboard: { port: 4899, auth: false, teamMode: 'single' }, telemetry: { enabled: false }, memory: { maxSessionMessages: 10, autoSummarizeAt: 1000, retentionDays: 1 }, theme: 'cascade',
  workspace: { cascadeMdPath: 'CASCADE.md', configPath: '.cascade/config.json', keystorePath: '.cascade/keystore.enc', auditLogPath: '.cascade/audit.log' },
} as unknown as CascadeConfig;

function desktop() {
  const saved: StoredMessage[] = [];
  const store = { addMessage: (m: StoredMessage) => { saved.push(m); }, getSession: () => undefined, updateSession: () => {}, upsertRuntimeSession: () => {} } as never;
  const server = new DashboardServer(config, store, '/tmp') as unknown as {
    activeSessions: Map<string, unknown>; saidEarly: Map<string, unknown[]>; hearOut(sessionId: string): void; socket: { broadcast: (e: string, p: unknown) => void };
    steerSessions(said: Record<string, unknown>): number; unsteer(d: { sessionId: string; id: string }): void;
    persistRunEnd(...args: unknown[]): void;
    progress: Map<string, RunProgress>; showRun(sessionId: string, socketId: string): void; noteEnd(sessionId: string, ended: string, steered?: unknown): void; admit(sessionId: string, waited: string | undefined, socketId: string): boolean; activeControllers: Map<string, AbortController>;
  };
  const told: Array<[string, unknown]> = [];
  server.socket.broadcast = (e, p) => { told.push([e, p]); };
  (server.socket as unknown as { emitToSocket: (id: string, e: string, p: unknown) => void }).emitToSocket = (id, e, p) => { told.push([`${id} ${e}`, p]); };
  const run = () => ({ steer: vi.fn(() => ({ status: 'sorting' })), unsteer: vi.fn(() => true), injectGuidance: vi.fn(), steered: () => [{ id: 'm1', text: 'x', status: 'passed' }] });
  return { server, saved, told, run };
}

describe('something said to a run on the desktop', () => {
  it('goes to that session\'s run, under the name and on the course the app gave it', () => {
    const { server, run } = desktop();
    const [a, b] = [run(), run()];
    server.activeSessions.set('a', a); server.activeSessions.set('b', b);
    expect(server.steerSessions({ message: 'Use Rust', sessionId: 'a', id: 'm1', as: 'next' })).toBe(1);
    expect(a.steer).toHaveBeenCalledWith('Use Rust', { id: 'm1', as: 'next' });
    expect(b.steer).not.toHaveBeenCalled();
    // For one node of the graph, it is that worker's alone, as it always was.
    server.steerSessions({ message: 'Use tabs', sessionId: 'a', nodeId: 'T3_1' });
    expect(a.injectGuidance).toHaveBeenCalledWith('Use tabs', 'T3_1');
    expect(a.steer).toHaveBeenCalledTimes(1);
    expect(server.steerSessions({ message: 'Use Rust', sessionId: 'gone' })).toBe(0);
  });

  it('can be taken back while nobody has started on it', () => {
    const { server, told, run } = desktop();
    const a = run();
    server.activeSessions.set('a', a);
    server.unsteer({ sessionId: 'a', id: 'm1' });
    expect(told).toEqual([['session:unsteered', { sessionId: 'a', id: 'm1' }]]);
    a.unsteer.mockReturnValue(false);
    server.unsteer({ sessionId: 'a', id: 'm1' });
    expect(told).toHaveLength(1);
  });

  it('can be taken back when it waits from an earlier run, which this one does not know of', () => {
    const { server, told, run } = desktop();
    const a = { ...run(), steered: () => [{ id: 'm1', text: 'x', status: 'working' }], unsteer: vi.fn(() => false) };
    server.activeSessions.set('a', a);
    server.unsteer({ sessionId: 'a', id: 'waits' });
    expect(told).toEqual([['session:unsteered', { sessionId: 'a', id: 'waits' }]]);
    server.unsteer({ sessionId: 'a', id: 'm1' }); // someone has started on that one
    expect(told).toHaveLength(1);
  });

  it('is sent once, and off every window\'s list, though two windows send it when the run is over', () => {
    const { server, told } = desktop();
    server.activeControllers.set('a', new AbortController()); // the first one's run is getting ready
    expect([server.admit('a', 'm1', 'w1'), server.admit('a', 'm1', 'w2'), server.admit('a', 'm2', 'w1'), server.admit('a', undefined, 'w1'), server.admit('a', undefined, 'w2')]).toEqual([true, false, true, true, true]);
    const off = (id: string) => ['session:unsteered', { sessionId: 'a', id }];
    expect(told).toEqual([off('m1'), [`w2 ${off('m1')[0]}`, off('m1')[1]], off('m2')]); // the second window again, as it cannot have heard
  });

  it('tells a window that sends it again how things stand: with the run it became, or after it', () => {
    const { server, told, run } = desktop();
    expect(server.admit('a', 'm1', 'w1')).toBe(true);
    told.length = 0;
    server.activeSessions.set('a', { ...run(), steered: () => [] });
    server.progress.set('a', new RunProgress());
    expect(server.admit('a', 'm1', 'w2')).toBe(false); // while that goes on, to join it
    server.activeSessions.clear(); server.progress.clear();
    server.noteEnd('a', 'well');
    expect(server.admit('a', 'm1', 'w3')).toBe(false); // long after: it shows a run of its own, which there is not
    expect(told.filter(([e]) => !e.includes('unsteered'))).toEqual([['w2 run:progress', expect.objectContaining({ sessionId: 'a', steered: [] })], ['w3 run:over', { sessionId: 'a', ended: 'well' }]]);
  });

  it('is off the list of a window that comes back, when it was taken back or sent while that was away', () => {
    const { server, told, run } = desktop();
    server.activeSessions.set('a', { ...run(), steered: () => [] });
    server.unsteer({ sessionId: 'a', id: 'removed' });
    server.admit('b', 'elsewhere', 'w1');
    told.length = 0;
    server.showRun('a', 'w2');
    expect(told).toEqual([['w2 session:unsteered', { sessionId: 'a', id: 'removed' }]]);
    // Nor can that window send it, if it does so all the same.
    expect(server.admit('a', 'removed', 'w2')).toBe(false);
  });

  it('waits for a run that is still getting ready, and can be taken back or put off meanwhile', () => {
    const { server, told, run } = desktop();
    const a = run();
    server.activeSessions.set('a', a); server.saidEarly.set('a', []);
    for (const id of ['m1', 'm2', 'm3']) expect(server.steerSessions({ message: `Say ${id}`, sessionId: 'a', id })).toBe(1);
    server.unsteer({ sessionId: 'a', id: 'm2' });
    server.steerSessions({ message: 'Say m3', sessionId: 'a', id: 'm3', as: 'next' });
    expect(a.steer).not.toHaveBeenCalled();
    expect(told).toEqual([['session:unsteered', { sessionId: 'a', id: 'm2' }]]);
    server.hearOut('a');
    expect(a.steer.mock.calls).toEqual([['Say m1', { id: 'm1', as: undefined }], ['Say m3', { id: 'm3', as: undefined }], ['Say m3', { id: 'm3', as: 'next' }]]);
    server.steerSessions({ message: 'Say m4', sessionId: 'a', id: 'm4' });
    expect(a.steer).toHaveBeenCalledTimes(4);
  });

  it('is kept between the request and the answer it went into; what goes next is not', () => {
    const { server, saved } = desktop();
    // Nor is a thank-you: later turns read these as what was asked for.
    const steered = [{ id: '1', text: 'Use Rust', status: 'done' }, { id: '2', text: 'Then a tweet', status: 'next' }, { id: '4', text: 'thanks', status: 'noted' }, { id: '3', text: 'With tests', status: 'working' }];
    server.persistRunEnd('s', 'title', 'Build it', 'Here it is', 'COMPLETED', { taskId: 't', steered, usage: { totalTokens: 1, estimatedCostUsd: 0 } });
    expect(saved.map((m) => [m.role, m.content, m.added])).toEqual([['user', 'Use Rust', true], ['user', 'With tests', true], ['assistant', 'Here it is', undefined]]);
    const times = saved.map((m) => m.timestamp);
    expect([...times].sort()).toEqual(times);
    expect(new Set(times).size).toBe(3); // the store orders by them
  });
});

describe('a session opened while its run is going on', () => {
  it('is told what the run has done so far, and what was said to it', () => {
    const { server, told, run } = desktop();
    const progress = new RunProgress();
    server.activeSessions.set('a', { ...run(), steered: () => [{ id: 'm1', text: 'Use Rust', status: 'working' }] });
    server.progress.set('a', progress);
    progress.take('tier:status', { tierId: 't1', role: 'T1', status: 'ACTIVE' });
    progress.take('stream:token', { text: 'Chapter one.', primary: true });
    server.showRun('a', 'window-2');
    expect(told).toEqual([['window-2 run:progress', { sessionId: 'a', agents: [{ tierId: 't1', role: 'T1', status: 'ACTIVE' }], thinking: [], text: 'Chapter one.', steered: [{ id: 'm1', text: 'Use Rust', status: 'working' }] }]]);
  });

  it('is told that none is, and how the last one ended: its window may have been cut off then', () => {
    const { server, told, run } = desktop();
    server.showRun('a', 'window-2');
    const steered = [{ id: 'm1', text: 'Use Rust', status: 'done' }];
    server.noteEnd('a', 'well', steered);
    server.showRun('a', 'window-2');
    expect(told).toEqual([['window-2 run:over', { sessionId: 'a' }], ['window-2 run:over', { sessionId: 'a', ended: 'well', steered }]]);
    // One that has no progress to show, such as a scheduled one, is going on all the same.
    server.activeSessions.set('a', run());
    server.showRun('a', 'window-2');
    expect(told).toHaveLength(2);
  });
});

describe('what a run does', () => {
  it('is told once to the window that began it, and to every other that has its session open', async () => {
    const http = createServer();
    const socket = new DashboardSocket(http, { authRequired: false, secret: 'x' } as never);
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    const heard: string[] = [];
    const open = async (name: string, joins: boolean) => {
      const c = client(`http://127.0.0.1:${(http.address() as AddressInfo).port}`, { transports: ['websocket'], forceNew: true, parser });
      await new Promise<void>((r) => { c.on('connect', () => r()); });
      c.on('session:complete', (d: { sessionId: string }) => { heard.push(`${name} ${d.sessionId}`); });
      if (joins) c.emit('join:session', { sessionId: 'a' });
      return c;
    };
    const windows = [await open('began it', true), await open('opened it', true), await open('elsewhere', false)];
    try {
      const { server } = desktop();
      const tell = (server as unknown as { emitToSessionClients(id: string | undefined, sessionId: string, event: string, d: unknown): void });
      (server as unknown as { socket: DashboardSocket }).socket = socket;
      await vi.waitFor(() => expect(socket.roomSize('session:a')).toBe(2));
      tell.emitToSessionClients(windows[0]!.id, 'a', 'session:complete', { sessionId: 'a' });
      await vi.waitFor(() => expect(heard).toHaveLength(2));
      windows[0]!.close(); // and to the others when that one has gone
      tell.emitToSessionClients(windows[0]!.id, 'a', 'session:complete', { sessionId: 'a again' });
      await vi.waitFor(() => expect(heard.at(-1)).toBe('opened it a again'));
      expect(heard.slice(0, 2).sort()).toEqual(['began it a', 'opened it a']);
    } finally {
      for (const w of windows) w.close();
      socket.close();
      http.close();
    }
  });
});
