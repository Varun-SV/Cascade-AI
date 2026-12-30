// The relay's setup, before there's a browser to test against.

import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { makeConsent } from './egress-rules.js';
import { createDeviceRelay } from './relay.js';
import type { PageEndMode, RequestEnforcer } from './request-enforcer.js';
import { acquireLease, createTabLease } from './tab-lease.js';

const enforcer = {
  decisions: [], closedPages: [], children: [], dismissedDialogs: [],
  checkTabBeforeLease: async () => ({ ok: true as const }),
  clearForeignHistory: async () => true,
  onForeignDocument: () => {},
  onPolicyLost: () => {},
  endPageActivity: async () => true,
  close: () => {},
} satisfies RequestEnforcer;

function fakeAgent() {
  const agent = new EventEmitter() as EventEmitter & { closed?: number; close(code: number): void; readyState: number; OPEN: number };
  agent.readyState = 1;
  agent.OPEN = 1;
  agent.close = (code) => { agent.closed = code; };
  return agent;
}

function setup(tabWs: string, over: Partial<RequestEnforcer> = {}, more: Partial<Parameters<typeof createDeviceRelay>[0]> = {}) {
  const lease = createTabLease();
  lease.promote(lease.reserve()!, { expiresAt: Date.now() + 60_000 });
  const relay = createDeviceRelay({ tabWs, consent: makeConsent(['https://a.test']), lease, enforcer: { ...enforcer, ...over }, pageEnd: 'close', ...more });
  return { lease, relay, agent: fakeAgent() };
}

async function tabServer(): Promise<{ url: string; close(): void }> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  return { url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/`, close: () => wss.close() };
}

describe('the relay while it connects to the tab', () => {
  for (const event of ['close', 'error']) {
    it(`an agent ${event} during connecting ends the lease, and doesn't go unheard`, async () => {
      const tab = await tabServer();
      try {
        const { lease, relay, agent } = setup(tab.url);
        const served = relay.serve(agent as unknown as WebSocket);
        // Emitting 'error' with no listener would throw here.
        agent.emit(event, new Error('gone'));
        await served;
        expect(lease.state()).toBe('idle');
      } finally { tab.close(); }
    });
  }

  it('a tab that cannot be reached ends the lease and closes the agent', async () => {
    const tab = await tabServer();
    tab.close();
    const { lease, relay, agent } = setup(tab.url);
    await relay.serve(agent as unknown as WebSocket);
    expect(lease.state()).toBe('idle');
    expect(agent.closed).toBe(1011);
  });
});

describe('the relay before it serves any command', () => {
  const cases: [string, Partial<RequestEnforcer>, string][] = [
    ['history it could not clear', { clearForeignHistory: async () => false }, 'could not be cleared'],
    ['a check that fails', { checkTabBeforeLease: async () => { throw new Error('no'); } }, 'could not be checked'],
    ['a tab that never answers', { clearForeignHistory: () => new Promise(() => {}) }, 'did not answer'],
  ];
  for (const [name, over, why] of cases) {
    it(`${name} ends the lease`, async () => {
      const tab = await tabServer();
      try {
        const { lease, relay, agent } = setup(tab.url, over);
        await relay.serve(agent as unknown as WebSocket);
        expect(lease.state()).toBe('idle');
        expect(relay.refusals.join()).toContain(why);
      } finally { tab.close(); }
    });
  }
});

/** A tab that holds each handshake until let go, logs every frame and answers each command. */
async function heldTab(): Promise<{ url: string; frames: string[]; arrived: Promise<void>; letGo(accept?: boolean): void; close(): void }> {
  const frames: string[] = [];
  const holds: (() => void)[] = [];
  let arrivedOnce!: () => void;
  const arrived = new Promise<void>((r) => { arrivedOnce = r; });
  let held = true;
  let accepting = true;
  const wss = new WebSocketServer({
    port: 0, host: '127.0.0.1',
    verifyClient: (_info, cb) => { if (!held) { cb(true); return; } holds.push(() => cb(accepting, 503)); arrivedOnce(); },
  });
  wss.on('connection', (ws) => ws.on('message', (raw) => {
    frames.push(String(raw));
    const { id } = JSON.parse(String(raw)) as { id: number };
    ws.send(JSON.stringify({ id, result: { result: { type: 'number', value: 1 } } }));
  }));
  await new Promise((r) => wss.once('listening', r));
  return {
    url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/`, frames, arrived,
    letGo: (accept = true) => { held = false; accepting = accept; for (const h of holds.splice(0)) h(); },
    close: () => wss.close(),
  };
}

const evaluate = (id: number) => JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: '1' }, sessionId: 'cascade-tab-1' });
const sent = (agent: ReturnType<typeof fakeAgent>) => {
  const out: string[] = [];
  (agent as unknown as { send(s: string): void }).send = (s) => { out.push(s); };
  return out;
};
const settle = () => new Promise((r) => setTimeout(r, 50));

describe('a connection is pinned to the lease it started under', () => {
  it('a connection that starts with no lease held is refused at once', async () => {
    const lease = createTabLease();
    const relay = createDeviceRelay({ tabWs: 'ws://127.0.0.1:1/', consent: makeConsent(['https://a.test']), lease, enforcer, pageEnd: 'close' });
    const agent = fakeAgent();
    await relay.serve(agent as unknown as WebSocket);
    expect(agent.closed).toBe(1011);
    expect(lease.state()).toBe('idle');
  });

  it('a revoke while the tab is being reached: no new lease until the old page step is done, and nothing reaches the tab', async () => {
    const tab = await heldTab();
    try {
      const ends: string[] = [];
      const { lease, relay, agent } = setup(tab.url, { endPageActivity: async (mode) => { ends.push(mode); return true; } });
      const served = relay.serve(agent as unknown as WebSocket);
      await tab.arrived;
      lease.revoke('user revoked');
      expect(lease.state()).toBe('ending');
      expect(lease.reserve()).toBeNull();
      agent.emit('message', evaluate(1));
      tab.letGo();
      await served;
      agent.emit('message', evaluate(2));
      await settle();
      expect(tab.frames).toEqual([]);
      expect(agent.closed).toBe(1011);
      expect(ends).toEqual(['close']);
      expect(lease.state()).toBe('idle');
    } finally { tab.close(); }
  });

  it('a revoke while the tab is being checked: the lease stays ending until the page step is done', async () => {
    const tab = await heldTab();
    tab.letGo();
    try {
      let check!: () => void;
      const checking = new Promise<void>((r) => { check = r; });
      let checked!: () => void;
      const started = new Promise<void>((r) => { checked = r; });
      const { lease, relay, agent } = setup(tab.url, {
        checkTabBeforeLease: async () => { checked(); await checking; return { ok: true as const }; },
      });
      const served = relay.serve(agent as unknown as WebSocket);
      agent.emit('message', evaluate(1));
      await started;
      lease.revoke('user revoked');
      expect(lease.reserve()).toBeNull();
      check();
      await served;
      await settle();
      expect(tab.frames).toEqual([]);
      expect(agent.closed).toBe(1011);
      expect(lease.state()).toBe('idle');
    } finally { tab.close(); }
  });

  it('a command sent while the tab is being checked waits for the check, and a refused tab never gets it', async () => {
    const tab = await heldTab();
    tab.letGo();
    try {
      let answer!: (r: { ok: true } | { ok: false; reason: string }) => void;
      const verdict = new Promise<{ ok: true } | { ok: false; reason: string }>((r) => { answer = r; });
      let checked!: () => void;
      const started = new Promise<void>((r) => { checked = r; });
      const { lease, relay, agent } = setup(tab.url, { checkTabBeforeLease: async () => { checked(); return verdict; } });
      const served = relay.serve(agent as unknown as WebSocket);
      await started;
      // Arrives after the live handler used to be installed, but before the check answers.
      agent.emit('message', evaluate(1));
      await settle();
      expect(tab.frames).toEqual([]);
      answer({ ok: false, reason: 'the tab is on a site without consent' });
      await served;
      await settle();
      expect(tab.frames).toEqual([]);
      expect(lease.state()).toBe('idle');
      expect(relay.refusals.join()).toContain('site without consent');
    } finally { tab.close(); }
  });

  it('a command sent while the tab is being checked runs once the check passes', async () => {
    const tab = await heldTab();
    tab.letGo();
    try {
      let pass!: () => void;
      const passed = new Promise<void>((r) => { pass = r; });
      let checked!: () => void;
      const started = new Promise<void>((r) => { checked = r; });
      const { relay, agent } = setup(tab.url, { checkTabBeforeLease: async () => { checked(); await passed; return { ok: true as const }; } });
      void relay.serve(agent as unknown as WebSocket);
      await started;
      agent.emit('message', evaluate(1));
      await settle();
      expect(tab.frames).toEqual([]);
      pass();
      await vi.waitFor(() => expect(tab.frames.some((f) => f.includes('Runtime.evaluate'))).toBe(true));
    } finally { tab.close(); }
  });

  for (const [what, frames] of [
    ['more commands', () => Array.from({ length: 1001 }, (_, i) => evaluate(i + 1))],
    ['more bytes', () => [JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'x'.repeat(4 * 1024 * 1024 + 1) } })]],
  ] as const) {
    it(`${what} than may wait during the check end the connection, and none reach the tab`, async () => {
      const tab = await heldTab();
      tab.letGo();
      try {
        let pass!: () => void;
        const passed = new Promise<void>((r) => { pass = r; });
        let checked!: () => void;
        const started = new Promise<void>((r) => { checked = r; });
        const { lease, relay, agent } = setup(tab.url, { checkTabBeforeLease: async () => { checked(); await passed; return { ok: true as const }; } });
        const served = relay.serve(agent as unknown as WebSocket);
        await started;
        for (const f of frames()) agent.emit('message', f);
        pass();
        await served;
        await settle();
        expect(tab.frames).toEqual([]);
        expect(agent.closed).toBe(1011);
        expect(lease.state()).toBe('idle');
        expect(relay.refusals.join()).toContain('too many commands before the tab was ready');
      } finally { tab.close(); }
    });
  }

  it("a tab that can't be reached still runs the page step before the tab is free", async () => {
    const tab = await heldTab();
    try {
      const ends: string[] = [];
      const { lease, relay, agent } = setup(tab.url, { endPageActivity: async (mode) => { ends.push(mode); return true; } });
      const served = relay.serve(agent as unknown as WebSocket);
      await tab.arrived;
      tab.letGo(false);
      await served;
      expect(relay.refusals.join()).toContain('could not reach the tab');
      expect(ends).toEqual(['close']);
      expect(lease.state()).toBe('idle');
    } finally { tab.close(); }
  });
});

/** A tab that answers every command, except the methods it's told to hold until let go. */
async function answeringTab(held: Set<string>, results: Record<string, object> = {}): Promise<{
  url: string; methods: string[]; frames: { method: string; sessionId?: string }[]; emit(event: object): void; release(): void; close(): void;
}> {
  const methods: string[] = [];
  const frames: { method: string; sessionId?: string }[] = [];
  const sockets: WebSocket[] = [];
  const waiting: (() => void)[] = [];
  let releasing = false;
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  wss.on('connection', (ws) => { sockets.push(ws); ws.on('message', (raw) => {
    const { id, method, sessionId } = JSON.parse(String(raw)) as { id: number; method: string; sessionId?: string };
    methods.push(method);
    frames.push({ method, ...(sessionId ? { sessionId } : {}) });
    const reply = (): void => {
      const result = Object.hasOwn(results, method) ? results[method]
        : method === 'Page.addScriptToEvaluateOnNewDocument' ? { identifier: `s${id}` }
        : method === 'Target.getTargetInfo' ? { targetInfo: { targetId: 't1', type: 'page', title: 't', url: 'https://a.test/inbox?q=WHERETHEUSERIS' } }
        : { result: { type: 'number', value: 1 } };
      ws.send(JSON.stringify({ id, result }));
    };
    if (held.has(method) && !releasing) waiting.push(reply); else reply();
  }); });
  await new Promise((r) => wss.once('listening', r));
  return {
    url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/`, methods, frames,
    emit: (event) => { for (const s of sockets) s.send(JSON.stringify(event)); },
    release: () => { releasing = true; for (const w of waiting.splice(0)) w(); },
    close: () => wss.close(),
  };
}

const addScript = (id: number) => JSON.stringify({ id, method: 'Page.addScriptToEvaluateOnNewDocument', params: { source: '1' }, sessionId: 'cascade-tab-1' });
const replied = (out: string[], id: number) => out.some((s) => (JSON.parse(s) as { id?: number }).id === id);

/** A held lease served by its own relay, with a barrier on its page step. */
function barrierSetup(tabWs: string, lease = createTabLease(), pageEnd: PageEndMode = 'close') {
  const ends: PageEndMode[] = [];
  let openBarrier!: (ok: boolean | Error) => void;
  const barrier = new Promise<boolean | Error>((r) => { openBarrier = r; });
  const relay = createDeviceRelay({
    tabWs, consent: makeConsent(['https://a.test']), lease, pageEnd,
    enforcer: { ...enforcer, endPageActivity: async (mode) => { ends.push(mode); const v = await barrier; if (v instanceof Error) throw v; return v; } },
  });
  return { lease, relay, ends, openBarrier };
}

describe('a revoked lease is torn down before the tab can be leased again', () => {
  for (const pageEnd of ['blank', 'close'] as const) {
    it(`no grant while the page step is held, then a fresh relay serves the next lease (pageEnd=${pageEnd})`, async () => {
      const tab = await answeringTab(new Set());
      try {
        const lease = createTabLease();
        lease.promote(lease.reserve()!, { expiresAt: Date.now() + 60_000 });
        const a = barrierSetup(tab.url, lease, pageEnd);
        const agentA = fakeAgent();
        const outA = sent(agentA);
        const servedA = a.relay.serve(agentA as unknown as WebSocket);
        agentA.emit('message', evaluate(1));
        await vi.waitFor(() => expect(replied(outA, 1)).toBe(true));

        lease.revoke('user revoked');
        await vi.waitFor(() => expect(a.ends).toEqual([pageEnd]));
        // The page step is held: the tab is still A's, and no one can take it.
        expect(lease.state()).toBe('ending');
        expect(lease.reserve()).toBeNull();
        const claim = await acquireLease({ lease, admit: () => ({ ok: true, exp: Date.now() + 60_000 }), claim: async () => ({ outcome: 'claimed' }), burn: () => { throw new Error('burned while ending'); } });
        expect(claim.outcome).toBe('tab-leased');

        a.openBarrier(true);
        await servedA;
        expect(lease.state()).toBe('idle');
        const before = tab.methods.length;

        // B, with a fresh relay and enforcer (in production, a fresh launch).
        const fenceB = lease.promote(lease.reserve()!, { expiresAt: Date.now() + 60_000 })!;
        const b = barrierSetup(tab.url, lease, pageEnd);
        const agentB = fakeAgent();
        const outB = sent(agentB);
        void b.relay.serve(agentB as unknown as WebSocket);
        agentB.emit('message', evaluate(1));
        await vi.waitFor(() => expect(replied(outB, 1)).toBe(true));
        await settle();
        // Nothing of A's ran after B was granted, and B is current and usable.
        expect(tab.methods.slice(before)).toEqual(['Runtime.evaluate']);
        expect(a.ends).toEqual([pageEnd]);
        expect(b.ends).toEqual([]);
        expect(lease.isCurrent(fenceB)).toBe(true);
        expect(agentB.closed).toBeUndefined();
        b.openBarrier(true);
        lease.revoke('done');
      } finally { tab.close(); }
    });
  }

  it('a script removal that never answers is bounded: the tab is closed, then freed', async () => {
    const tab = await answeringTab(new Set(['Page.removeScriptToEvaluateOnNewDocument']));
    try {
      const lease = createTabLease();
      lease.promote(lease.reserve()!, { expiresAt: Date.now() + 60_000 });
      const a = barrierSetup(tab.url, lease, 'blank');
      const agent = fakeAgent();
      const out = sent(agent);
      const served = a.relay.serve(agent as unknown as WebSocket);
      agent.emit('message', addScript(1));
      await vi.waitFor(() => expect(replied(out, 1)).toBe(true));
      lease.revoke('user revoked');
      await settle();
      expect(lease.state()).toBe('ending');
      expect(lease.reserve()).toBeNull();
      // The removal times out, so the page step closes the tab rather than blanking it.
      await vi.waitFor(() => expect(a.ends).toEqual(['close']), { timeout: 3000 });
      expect(lease.state()).toBe('ending');
      a.openBarrier(true);
      await served;
      expect(lease.state()).toBe('idle');
      tab.release();
    } finally { tab.close(); }
  });

  for (const [name, outcome] of [['fails', new Error('browser gone')], ['is not confirmed', false]] as const) {
    it(`a page step that ${name} still frees the tab, once it's over`, async () => {
      const tab = await answeringTab(new Set());
      try {
        const lease = createTabLease();
        lease.promote(lease.reserve()!, { expiresAt: Date.now() + 60_000 });
        const a = barrierSetup(tab.url, lease);
        const agent = fakeAgent();
        const served = a.relay.serve(agent as unknown as WebSocket);
        await settle();
        lease.revoke('user revoked');
        await vi.waitFor(() => expect(a.ends).toEqual(['close']));
        expect(lease.reserve()).toBeNull();
        a.openBarrier(outcome);
        await served;
        expect(a.relay.refusals.join()).toContain('did not confirm the page ended');
        expect(lease.state()).toBe('idle');
      } finally { tab.close(); }
    });
  }

  it('a relay serves one lease: a later grant on it is refused and ended, its page untouched', async () => {
    const tab = await answeringTab(new Set());
    try {
      const lease = createTabLease();
      lease.promote(lease.reserve()!, { expiresAt: Date.now() + 60_000 });
      const a = barrierSetup(tab.url, lease);
      a.openBarrier(true);
      const agentA = fakeAgent();
      const servedA = a.relay.serve(agentA as unknown as WebSocket);
      await settle();
      lease.revoke('done');
      await servedA;
      lease.promote(lease.reserve()!, { expiresAt: Date.now() + 60_000 });
      const before = tab.methods.length;
      const agentB = fakeAgent();
      await a.relay.serve(agentB as unknown as WebSocket);
      expect(agentB.closed).toBe(1011);
      expect(a.relay.refusals.join()).toContain('fresh launch is needed');
      expect(lease.state()).toBe('idle');
      expect(a.ends).toEqual(['close']);
      expect(tab.methods.length).toBe(before);
    } finally { tab.close(); }
  });
});

describe('findings from Codex on 37e54b3', () => {
  it('a second connection for the same lease is refused, and the first keeps it', async () => {
    const tab = await answeringTab(new Set());
    try {
      const { lease, relay, agent } = setup(tab.url);
      const first = relay.serve(agent as unknown as WebSocket);
      const second = fakeAgent();
      await relay.serve(second as unknown as WebSocket);
      expect(second.closed).toBe(1011);
      expect(relay.refusals.join()).toContain('already has a connection');
      expect(lease.state()).toBe('held');
      agent.emit('message', evaluate(1));
      await vi.waitFor(() => expect(tab.methods).toContain('Runtime.evaluate'));
      lease.revoke('done');
      await first;
    } finally { tab.close(); }
  });

  it('a script registration still unanswered at a revoke makes the page step close the tab', async () => {
    const tab = await answeringTab(new Set(['Page.addScriptToEvaluateOnNewDocument']));
    try {
      const lease = createTabLease();
      lease.promote(lease.reserve()!, { expiresAt: Date.now() + 60_000 });
      const ends: PageEndMode[] = [];
      const relay = createDeviceRelay({
        tabWs: tab.url, consent: makeConsent(['https://a.test']), lease, pageEnd: 'blank',
        enforcer: { ...enforcer, endPageActivity: async (mode) => { ends.push(mode); return true; } },
      });
      const agent = fakeAgent();
      const served = relay.serve(agent as unknown as WebSocket);
      agent.emit('message', addScript(1));
      await vi.waitFor(() => expect(tab.methods).toContain('Page.addScriptToEvaluateOnNewDocument'));
      lease.revoke('user revoked');
      await served;
      expect(ends).toEqual(['close']);
    } finally { tab.release(); tab.close(); }
  });

  it('control: with every registration answered, the page step keeps blank', async () => {
    const tab = await answeringTab(new Set());
    try {
      const lease = createTabLease();
      lease.promote(lease.reserve()!, { expiresAt: Date.now() + 60_000 });
      const ends: PageEndMode[] = [];
      const relay = createDeviceRelay({
        tabWs: tab.url, consent: makeConsent(['https://a.test']), lease, pageEnd: 'blank',
        enforcer: { ...enforcer, endPageActivity: async (mode) => { ends.push(mode); return true; } },
      });
      const agent = fakeAgent();
      const out: string[] = [];
      (agent as unknown as { send(d: string): void }).send = (d: string) => { out.push(d); };
      const served = relay.serve(agent as unknown as WebSocket);
      agent.emit('message', addScript(1));
      await vi.waitFor(() => expect(replied(out, 1)).toBe(true));
      lease.revoke('user revoked');
      await served;
      expect(ends).toEqual(['blank']);
    } finally { tab.close(); }
  });

  it('the policy losing its connection ends the lease', async () => {
    const tab = await answeringTab(new Set());
    try {
      let lose!: () => void;
      const { lease, relay, agent } = setup(tab.url, { onPolicyLost: (l) => { lose = l; } });
      const served = relay.serve(agent as unknown as WebSocket);
      await vi.waitFor(() => expect(lose).toBeDefined());
      lose();
      await served;
      expect(lease.state()).toBe('idle');
      expect(relay.refusals.join()).toContain('request policy lost its connection');
    } finally { tab.close(); }
  });
});

const autoAttach = (id: number) => JSON.stringify({ id, method: 'Target.setAutoAttach', params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } });
const attachments = (out: string[]) => out.filter((s) => (JSON.parse(s) as { method?: string }).method === 'Target.attachedToTarget');
const errored = (out: string[], id: number) => out.some((s) => { const m = JSON.parse(s) as { id?: number; error?: unknown }; return m.id === id && m.error !== undefined; });

describe('asking where the tab is, while the user has it (Codex on e1bf934)', () => {
  it('control: under a held lease, the query is answered and names the current URL', async () => {
    const tab = await answeringTab(new Set());
    try {
      const { lease, relay, agent } = setup(tab.url);
      const out = sent(agent);
      const served = relay.serve(agent as unknown as WebSocket);
      agent.emit('message', autoAttach(1));
      await vi.waitFor(() => expect(attachments(out)).toHaveLength(1));
      expect(attachments(out)[0]).toContain('WHERETHEUSERIS');
      lease.revoke('done');
      await served;
    } finally { tab.close(); }
  });

  it('suspended: the query is refused, the tab is not asked, and nothing names the URL', async () => {
    const tab = await answeringTab(new Set());
    try {
      const { lease, relay, agent } = setup(tab.url);
      const out = sent(agent);
      const served = relay.serve(agent as unknown as WebSocket);
      agent.emit('message', evaluate(1));
      await vi.waitFor(() => expect(replied(out, 1)).toBe(true));
      lease.suspend();
      const before = tab.methods.length;
      for (const id of [2, 3, 4]) agent.emit('message', autoAttach(id));
      await settle();
      expect(lease.state()).toBe('suspended');
      for (const id of [2, 3, 4]) expect(errored(out, id)).toBe(true);
      expect(tab.methods.slice(before)).toEqual([]);
      expect(out.join()).not.toContain('WHERETHEUSERIS');
      lease.revoke('done');
      await served;
    } finally { tab.close(); }
  });

  for (const [name, change] of [['a suspend', (l: ReturnType<typeof createTabLease>) => l.suspend()], ['a revoke', (l: ReturnType<typeof createTabLease>) => l.revoke('user revoked')]] as const) {
    it(`an answer still on its way at ${name} never reaches the agent`, async () => {
      const tab = await answeringTab(new Set(['Target.getTargetInfo']));
      try {
        const { lease, relay, agent } = setup(tab.url);
        const out = sent(agent);
        const served = relay.serve(agent as unknown as WebSocket);
        agent.emit('message', autoAttach(1));
        await vi.waitFor(() => expect(tab.methods).toContain('Target.getTargetInfo'));
        change(lease);
        tab.release();
        await settle();
        expect(attachments(out)).toEqual([]);
        expect(out.join()).not.toContain('WHERETHEUSERIS');
        lease.revoke('done');
        await served;
      } finally { tab.close(); }
    });
  }

  for (const [name, change] of [['a takeover', (l: ReturnType<typeof createTabLease>) => l.suspend()], ['a revoke', (l: ReturnType<typeof createTabLease>) => l.revoke('user revoked')]] as const) {
    it(`a reply already delivered when ${name} lands, before it's sent on, never reaches the agent (Codex on e589a38)`, async () => {
      const tab = await answeringTab(new Set(['Runtime.evaluate']), { 'Runtime.evaluate': { result: { type: 'string', value: 'WHERETHEUSERIS' } } });
      try {
        const { lease, relay, agent } = setup(tab.url);
        const out = sent(agent);
        const served = relay.serve(agent as unknown as WebSocket);
        agent.emit('message', evaluate(7));
        await vi.waitFor(() => expect(tab.methods).toContain('Runtime.evaluate'));
        // The change lands after the forwarder has delivered the reply under a current
        // fence, and before the relay's continuation sends it on: exactly that gap.
        const current = lease.isCurrent.bind(lease);
        let armed = true;
        lease.isCurrent = (f) => {
          const ok = current(f);
          if (ok && armed) { armed = false; queueMicrotask(() => change(lease)); }
          return ok;
        };
        tab.release();
        await settle();
        expect(armed).toBe(false);
        expect(out.join()).not.toContain('WHERETHEUSERIS');
        expect(errored(out, 7)).toBe(true);
        if (lease.state() !== 'ending' && lease.state() !== 'idle') lease.revoke('done');
        await served;
      } finally { tab.close(); }
    });
  }

  it('after a hand-back the query works again', async () => {
    const tab = await answeringTab(new Set());
    try {
      const { lease, relay, agent } = setup(tab.url);
      const out = sent(agent);
      const served = relay.serve(agent as unknown as WebSocket);
      await settle();
      lease.suspend();
      agent.emit('message', autoAttach(1));
      await settle();
      expect(attachments(out)).toEqual([]);
      lease.handBack();
      agent.emit('message', autoAttach(2));
      await vi.waitFor(() => expect(attachments(out)).toHaveLength(1));
      lease.revoke('done');
      await served;
    } finally { tab.close(); }
  });
});

describe('child sessions while the user has the tab (Codex on 9b35690)', () => {
  const attached = (sessionId: string, url: string, waitingForDebugger = true) => ({
    method: 'Target.attachedToTarget',
    params: { sessionId, waitingForDebugger, targetInfo: { targetId: `t-${sessionId}`, type: 'iframe', title: '', url, attached: true } },
  });
  const detached = (sessionId: string) => ({ method: 'Target.detachedFromTarget', params: { sessionId, targetId: `t-${sessionId}` } });
  const onSession = (id: number, sessionId: string) => JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: '1' }, sessionId });
  const events = (out: string[], method: string) => out.map((s) => JSON.parse(s) as { method?: string; params?: { sessionId?: string; waitingForDebugger?: boolean } }).filter((m) => m.method === method);
  const errorFor = (out: string[], id: number) => (out.map((s) => JSON.parse(s) as { id?: number; error?: { message: string } }).find((m) => m.id === id)?.error?.message);

  async function serving() {
    const tab = await answeringTab(new Set());
    const { lease, relay, agent } = setup(tab.url);
    const out = sent(agent);
    const served = relay.serve(agent as unknown as WebSocket);
    agent.emit('message', evaluate(1));
    await vi.waitFor(() => expect(replied(out, 1)).toBe(true));
    return { tab, lease, agent, out, served, done: async () => { lease.revoke('done'); await served; tab.close(); } };
  }

  it('a consented frame that attaches during the takeover runs, is not disclosed, and is usable after the hand-back', async () => {
    const s = await serving();
    s.lease.suspend();
    s.tab.emit(attached('child-1', 'https://a.test/frame?where=USERWASHERE'));
    await settle();
    // The page needs it running, and the agent can't resume it now.
    expect(s.tab.frames).toContainEqual({ method: 'Runtime.runIfWaitingForDebugger', sessionId: 'child-1' });
    expect(events(s.out, 'Target.attachedToTarget')).toEqual([]);
    expect(s.out.join()).not.toContain('USERWASHERE');
    s.lease.handBack();
    await vi.waitFor(() => expect(events(s.out, 'Target.attachedToTarget')).toHaveLength(1));
    const told = events(s.out, 'Target.attachedToTarget')[0]!;
    expect(told.params).toMatchObject({ sessionId: 'child-1', waitingForDebugger: false });
    // And it's a session the agent can use: the bug was an unknown-session error here.
    s.agent.emit('message', onSession(2, 'child-1'));
    await vi.waitFor(() => expect(replied(s.out, 2)).toBe(true));
    expect(errorFor(s.out, 2)).toBeUndefined();
    expect(s.tab.frames).toContainEqual({ method: 'Runtime.evaluate', sessionId: 'child-1' });
    await s.done();
  });

  it('a frame that came and went during the takeover is never mentioned', async () => {
    const s = await serving();
    s.lease.suspend();
    s.tab.emit(attached('child-1', 'https://a.test/frame'));
    s.tab.emit(detached('child-1'));
    await settle();
    s.lease.handBack();
    await settle();
    expect(events(s.out, 'Target.attachedToTarget')).toEqual([]);
    expect(events(s.out, 'Target.detachedFromTarget')).toEqual([]);
    s.agent.emit('message', onSession(2, 'child-1'));
    await vi.waitFor(() => expect(errorFor(s.out, 2)).toContain('unknown session'));
    await s.done();
  });

  it('a frame the agent knew that goes during the takeover is reported gone at the hand-back, before anything new', async () => {
    const s = await serving();
    s.tab.emit(attached('child-1', 'https://a.test/one', false));
    await vi.waitFor(() => expect(events(s.out, 'Target.attachedToTarget')).toHaveLength(1));
    s.lease.suspend();
    s.tab.emit(detached('child-1'));
    s.tab.emit(attached('child-2', 'https://a.test/two'));
    await settle();
    expect(events(s.out, 'Target.detachedFromTarget')).toEqual([]);
    const before = s.out.length;
    s.lease.handBack();
    await vi.waitFor(() => expect(s.out.length).toBe(before + 2));
    const order = s.out.slice(before).map((x) => (JSON.parse(x) as { method: string; params: { sessionId: string } })).map((m) => `${m.method}:${m.params.sessionId}`);
    expect(order).toEqual(['Target.detachedFromTarget:child-1', 'Target.attachedToTarget:child-2']);
    s.agent.emit('message', onSession(2, 'child-1'));
    await vi.waitFor(() => expect(errorFor(s.out, 2)).toContain('unknown session'));
    await s.done();
  });

  it('a frame on a site without consent stays hidden through a takeover and after it', async () => {
    const s = await serving();
    s.lease.suspend();
    s.tab.emit(attached('child-x', 'https://elsewhere.test/frame'));
    await settle();
    expect(s.tab.frames).toContainEqual({ method: 'Runtime.runIfWaitingForDebugger', sessionId: 'child-x' });
    s.lease.handBack();
    await settle();
    expect(events(s.out, 'Target.attachedToTarget')).toEqual([]);
    s.agent.emit('message', onSession(2, 'child-x'));
    await vi.waitFor(() => expect(errorFor(s.out, 2)).toContain('unknown session'));
    await s.done();
  });

  it('a lease that ends during the takeover announces nothing', async () => {
    const s = await serving();
    s.lease.suspend();
    s.tab.emit(attached('child-1', 'https://a.test/frame'));
    await settle();
    s.lease.revoke('user revoked');
    await s.served;
    expect(events(s.out, 'Target.attachedToTarget')).toEqual([]);
    s.tab.close();
  });
});

describe('the tab is announced before the reply to setAutoAttach, as Chrome does (CI on 8e5817a)', () => {
  it('a client reading its pages on the reply finds the tab', async () => {
    const tab = await answeringTab(new Set());
    try {
      const { lease, relay, agent } = setup(tab.url);
      const out = sent(agent);
      const served = relay.serve(agent as unknown as WebSocket);
      agent.emit('message', autoAttach(1));
      await vi.waitFor(() => expect(replied(out, 1)).toBe(true));
      const order = out.map((s) => JSON.parse(s) as { id?: number; method?: string })
        .map((m) => (m.method === 'Target.attachedToTarget' ? 'attached' : m.id === 1 ? 'reply' : 'other'));
      expect(order.indexOf('attached')).toBeGreaterThanOrEqual(0);
      expect(order.indexOf('attached')).toBeLessThan(order.indexOf('reply'));
      lease.revoke('done');
      await served;
    } finally { tab.close(); }
  });

  it('an answer that comes back after the lease changed still gets a refusal, not silence', async () => {
    const tab = await answeringTab(new Set(['Target.getTargetInfo']));
    try {
      const { lease, relay, agent } = setup(tab.url);
      const out = sent(agent);
      const served = relay.serve(agent as unknown as WebSocket);
      agent.emit('message', autoAttach(1));
      await vi.waitFor(() => expect(tab.methods).toContain('Target.getTargetInfo'));
      lease.suspend();
      tab.release();
      await vi.waitFor(() => expect(errored(out, 1)).toBe(true));
      expect(attachments(out)).toEqual([]);
      lease.revoke('done');
      await served;
    } finally { tab.close(); }
  });
});

describe('the page the user moved to during a takeover is the page the agent has after it (Codex on 3d07398)', () => {
  const navigated = (url: string) => ({ method: 'Page.frameNavigated', params: { frame: { id: 'main', loaderId: 'l2', url }, type: 'Navigation' } });
  const methodsOut = (out: string[]) => out.map((s) => (JSON.parse(s) as { method?: string }).method).filter(Boolean);

  async function serving(results: Record<string, object> = {}) {
    const tab = await answeringTab(new Set(), results);
    const { lease, relay, agent } = setup(tab.url);
    const out = sent(agent);
    const served = relay.serve(agent as unknown as WebSocket);
    agent.emit('message', evaluate(1));
    await vi.waitFor(() => expect(replied(out, 1)).toBe(true));
    return { tab, lease, out, done: async () => { lease.revoke('done'); await served; tab.close(); } };
  }

  it('a navigation during the takeover: nothing is said then, and at the hand-back the contexts are reset and Runtime restarted', async () => {
    const s = await serving();
    s.lease.suspend();
    s.tab.emit(navigated('https://a.test/elsewhere?where=USERWASHERE'));
    s.tab.emit({ method: 'Runtime.executionContextsCleared', params: {} });
    await settle();
    expect(methodsOut(s.out)).toEqual([]);
    expect(s.out.join()).not.toContain('USERWASHERE');
    const before = s.tab.methods.length;
    s.lease.handBack();
    await vi.waitFor(() => expect(s.tab.methods.slice(before)).toEqual(['Page.getFrameTree', 'Runtime.disable', 'Runtime.enable']));
    expect(methodsOut(s.out)).toContain('Runtime.executionContextsCleared');
    await s.done();
  });

  it('control: a takeover in which the page did not move changes nothing at the hand-back', async () => {
    const s = await serving();
    s.lease.suspend();
    await settle();
    const before = s.tab.methods.length;
    s.lease.handBack();
    await settle();
    expect(s.tab.methods.slice(before)).toEqual([]);
    expect(methodsOut(s.out)).toEqual([]);
    await s.done();
  });

  it('a navigation in a child frame alone still brings the frames up to date (Codex on ca21b23)', async () => {
    const s = await serving();
    s.lease.suspend();
    s.tab.emit({ method: 'Page.frameNavigated', params: { frame: { id: 'child', parentId: 'main', url: 'https://a.test/frame' } } });
    await settle();
    expect(methodsOut(s.out)).toEqual([]);
    const before = s.tab.methods.length;
    s.lease.handBack();
    // Three exchanges over real sockets: waited for, not given a fixed 50 ms.
    await vi.waitFor(() => expect(s.tab.methods.slice(before)).toEqual(['Page.getFrameTree', 'Runtime.disable', 'Runtime.enable']));
    await s.done();
  });

  it('a same-document navigation during the takeover (a fragment, an SPA route) brings the page up to date (Codex on 6c4ae2b)', async () => {
    const s = await serving();
    s.lease.suspend();
    s.tab.emit({ method: 'Page.navigatedWithinDocument', params: { frameId: 'main', url: 'https://a.test/app#/settings', navigationType: 'historyApi' } });
    await settle();
    expect(methodsOut(s.out)).toEqual([]);
    const before = s.tab.methods.length;
    s.lease.handBack();
    // Three exchanges over real sockets: waited for, not given a fixed 50 ms.
    await vi.waitFor(() => expect(s.tab.methods.slice(before)).toEqual(['Page.getFrameTree', 'Runtime.disable', 'Runtime.enable']));
    await s.done();
  });

  it('a child session the agent already had, moving on during the takeover, is brought up to date on its own session (Codex on 6c4ae2b)', async () => {
    const s = await serving();
    const child = { method: 'Target.attachedToTarget', params: { sessionId: 'child-1', waitingForDebugger: false, targetInfo: { targetId: 't-child-1', type: 'iframe', title: '', url: 'https://a.test/frame', attached: true } } };
    s.tab.emit(child);
    await vi.waitFor(() => expect(methodsOut(s.out)).toContain('Target.attachedToTarget'));
    s.lease.suspend();
    s.tab.emit({ method: 'Page.frameNavigated', params: { frame: { id: 't-child-1', parentId: 'main', loaderId: 'l9', url: 'https://a.test/frame2' }, type: 'Navigation' }, sessionId: 'child-1' });
    await settle();
    const before = s.tab.frames.length;
    s.lease.handBack();
    await settle();
    expect(s.tab.frames.slice(before)).toEqual([
      { method: 'Page.getFrameTree', sessionId: 'child-1' },
      { method: 'Runtime.disable', sessionId: 'child-1' },
      { method: 'Runtime.enable', sessionId: 'child-1' },
    ]);
    // Told on the child's own session: its contexts are gone.
    const cleared = s.out.map((m) => JSON.parse(m) as { method?: string; sessionId?: string }).filter((m) => m.method === 'Runtime.executionContextsCleared');
    expect(cleared).toEqual([{ method: 'Runtime.executionContextsCleared', params: {}, sessionId: 'child-1' }]);
    await s.done();
  });

  it('a child that attached during the takeover is announced, not reconciled: its client starts it afresh', async () => {
    const s = await serving();
    s.lease.suspend();
    s.tab.emit({ method: 'Target.attachedToTarget', params: { sessionId: 'child-2', waitingForDebugger: false, targetInfo: { targetId: 't-child-2', type: 'iframe', title: '', url: 'https://a.test/frame', attached: true } } });
    s.tab.emit({ method: 'Runtime.executionContextCreated', params: { context: { id: 4 } }, sessionId: 'child-2' });
    await settle();
    const before = s.tab.frames.length;
    s.lease.handBack();
    await settle();
    expect(s.tab.frames.slice(before).filter((f) => f.method !== 'Runtime.runIfWaitingForDebugger')).toEqual([]);
    expect(methodsOut(s.out)).toContain('Target.attachedToTarget');
    await s.done();
  });

  it('the frames are announced parents first; one without consent is left out with everything under it (Codex on ca21b23)', async () => {
    const frame = (id: string, url: string, parentId?: string) => ({ id, url, loaderId: `l-${id}`, securityOrigin: new URL(url).origin, mimeType: 'text/html', ...(parentId ? { parentId } : {}), name: 'MARKNAME' });
    const s = await serving({ 'Page.getFrameTree': { frameTree: {
      frame: frame('main', 'https://a.test/now'),
      childFrames: [
        { frame: frame('c1', 'https://a.test/c1', 'main'), childFrames: [{ frame: frame('c1a', 'https://a.test/c1a', 'c1') }] },
        { frame: frame('off', 'https://elsewhere.test/MARKPATH', 'main'), childFrames: [{ frame: frame('under-off', 'https://a.test/under', 'off') }] },
        { frame: frame('c2', 'https://a.test/c2', 'main') },
      ],
    } } });
    s.lease.suspend();
    s.tab.emit(navigated('https://a.test/now'));
    await settle();
    s.lease.handBack();
    await vi.waitFor(() => expect(methodsOut(s.out)).toContain('Page.frameNavigated'));
    await settle();
    const told = s.out.map((m) => JSON.parse(m) as { method?: string; params?: { frameId?: string; parentFrameId?: string; frame?: { id: string } } })
      .filter((m) => m.method === 'Page.frameAttached' || m.method === 'Page.frameNavigated')
      .map((m) => m.method === 'Page.frameAttached' ? `attach ${m.params!.frameId} to ${m.params!.parentFrameId}` : `navigated ${m.params!.frame!.id}`);
    expect(told).toEqual(['navigated main', 'attach c1 to main', 'navigated c1', 'attach c1a to c1', 'navigated c1a', 'attach c2 to main', 'navigated c2']);
    const all = s.out.join('');
    expect(all).not.toContain('MARKPATH');
    expect(all).not.toContain('MARKNAME');
    expect(all).not.toContain('under');
    await s.done();
  });
});

describe('the screenshot guard, as the page receives it', () => {
  it('parses, and splits a list of label ids on whitespace (Codex on 7dca271)', async () => {
    const { SHOT_GUARD_ON, SHOT_GUARD_OFF } = await import('./relay.js');
    expect(() => new Function(SHOT_GUARD_ON)).not.toThrow();
    expect(() => new Function(SHOT_GUARD_OFF)).not.toThrow();
    // A backslash a template literal ate would leave split(/s+/), which splits on the letter s.
    expect(SHOT_GUARD_ON).toContain(String.raw`split(/\s+/)`);
    expect(SHOT_GUARD_ON).not.toContain('split(/s+/)');
  });
});

describe('screenshots, one at a time (Codex on 7dca271)', () => {
  it('a second picture asked for during the first is never taken after the first one took the blur off', async () => {
    const { SHOT_GUARD_ON, SHOT_GUARD_OFF } = await import('./relay.js');
    // A tab that says whether the blur was on when each picture was taken. It
    // answers the second guard late, as a busy page can: without turns, the
    // first picture's clean-up then lands before the second picture.
    let blurred = false;
    let guards = 0;
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => wss.once('listening', r));
    wss.on('connection', (ws) => ws.on('message', (raw) => {
      const { id, method, params } = JSON.parse(String(raw)) as { id: number; method: string; params?: { expression?: string } };
      const reply = (result: object, after = 0) => setTimeout(() => ws.send(JSON.stringify({ id, result })), after);
      if (method === 'Runtime.evaluate' && params?.expression === SHOT_GUARD_ON) { blurred = true; guards += 1; reply({ result: { type: 'boolean', value: true } }, guards === 2 ? 300 : 0); return; }
      if (method === 'Runtime.evaluate' && params?.expression === SHOT_GUARD_OFF) { blurred = false; reply({ result: { type: 'boolean', value: true } }); return; }
      if (method === 'DOM.getDocument') { reply({ root: { nodeId: 1, nodeType: 9, children: [] } }); return; }
      if (method === 'Page.getFrameTree') { reply({ frameTree: { frame: { id: 'main' } } }); return; }
      if (method === 'Page.createIsolatedWorld') { reply({ executionContextId: 7 }); return; }
      if (method === 'Page.captureScreenshot') { reply({ data: blurred ? 'BLURRED' : 'CLEAR' }); return; }
      reply({ result: { type: 'number', value: 1 } });
    }));
    try {
      const lease = createTabLease();
      lease.promote(lease.reserve()!, { expiresAt: Date.now() + 60_000 });
      const relay = createDeviceRelay({
        tabWs: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/`, consent: makeConsent(['https://a.test'], [], { screenshots: true }),
        lease, enforcer, pageEnd: 'close',
      });
      const agent = fakeAgent();
      const out = sent(agent);
      void relay.serve(agent as unknown as WebSocket);
      const shot = (id: number) => JSON.stringify({ id, method: 'Page.captureScreenshot', params: { format: 'png' }, sessionId: 'cascade-tab-1' });
      agent.emit('message', shot(1));
      agent.emit('message', shot(2));
      await vi.waitFor(() => expect(out.filter((f) => /"id":[12],/.test(f))).toHaveLength(2), { timeout: 5000 });
      const data = out.map((f) => JSON.parse(f) as { id?: number; result?: { data?: string } }).filter((f) => f.id === 1 || f.id === 2).map((f) => f.result?.data);
      expect(data).toEqual(['BLURRED', 'BLURRED']);
    } finally { wss.close(); }
  });
});

describe('closedRootHolds: what a closed shadow root may not hide from a screenshot', () => {
  const closed = (...children: object[]) => ({ nodeType: 9, children: [{ nodeType: 1, nodeName: 'X-WIDGET', shadowRoots: [{ nodeType: 11, shadowRootType: 'closed', children }] }] });
  it('a typed field, a frame, or a custom widget by its role (Codex on d3d8764)', async () => {
    const { closedRootHolds } = await import('./relay.js');
    expect(closedRootHolds(closed({ nodeType: 1, nodeName: 'INPUT', attributes: ['type', 'password'] }))).toBe(true);
    expect(closedRootHolds(closed({ nodeType: 1, nodeName: 'IFRAME' }))).toBe(true);
    for (const role of ['textbox', 'spinbutton', 'searchbox', 'combobox', 'listbox', 'presentation textbox']) {
      expect(closedRootHolds(closed({ nodeType: 1, nodeName: 'DIV', attributes: ['role', role] })), role).toBe(true);
    }
  });
  it('but not text, a button, or anything in an open root', async () => {
    const { closedRootHolds } = await import('./relay.js');
    expect(closedRootHolds(closed({ nodeType: 1, nodeName: 'P' }, { nodeType: 1, nodeName: 'INPUT', attributes: ['type', 'checkbox'] }, { nodeType: 1, nodeName: 'DIV', attributes: ['role', 'button'] }))).toBe(false);
    const open = { nodeType: 9, children: [{ nodeType: 1, nodeName: 'X', shadowRoots: [{ nodeType: 11, shadowRootType: 'open', children: [{ nodeType: 1, nodeName: 'DIV', attributes: ['role', 'textbox'] }] }] }] };
    expect(closedRootHolds(open)).toBe(false);
  });
});

describe('what the tab says reaches the agent in the order the tab said it', () => {
  it('a reply, then an event in the same read: the agent gets the reply first', async () => {
    // A cross-site frame's snapshot (Page.getFrameTree, address still empty) and then
    // its navigation, written by the tab together. The relay used to forward the event
    // at once and the reply only after reading it, so the agent applied the empty
    // snapshot last and kept the frame at no address for good.
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => wss.once('listening', r));
    wss.on('connection', (ws) => ws.on('message', (raw) => {
      const { id, method } = JSON.parse(String(raw)) as { id: number; method: string };
      if (method !== 'Page.getFrameTree') { ws.send(JSON.stringify({ id, result: {} })); return; }
      const socket = (ws as unknown as { _socket: { cork(): void; uncork(): void } })._socket;
      socket.cork();
      ws.send(JSON.stringify({ id, result: { frameTree: { frame: { id: 'F', loaderId: 'L1', url: '', securityOrigin: '://', mimeType: 'text/html' } } } }));
      ws.send(JSON.stringify({ method: 'Page.frameNavigated', params: { type: 'Navigation', frame: { id: 'F', loaderId: 'L2', url: 'https://a.test/one', securityOrigin: 'https://a.test', mimeType: 'text/html' } } }));
      process.nextTick(() => socket.uncork());
    }));
    const url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/`;
    try {
      const { lease, relay, agent } = setup(url);
      const out = sent(agent);
      const served = relay.serve(agent as unknown as WebSocket);
      agent.emit('message', JSON.stringify({ id: 1, method: 'Page.getFrameTree', params: {}, sessionId: 'cascade-tab-1' }));
      await vi.waitFor(() => expect(out.some((m) => m.includes('Page.frameNavigated'))).toBe(true));
      const reply = out.findIndex((m) => m.includes('"id":1') && m.includes('frameTree'));
      const navigated = out.findIndex((m) => m.includes('Page.frameNavigated'));
      expect(reply).toBeGreaterThan(-1);
      expect(navigated).toBeGreaterThan(reply);
      lease.revoke('done');
      await served;
    } finally { wss.close(); }
  });
});

describe('a reply that arrives after its command was refused (Codex on a1819ec)', () => {
  it('holds no place in line: events after the hand-back still reach the agent', async () => {
    // The user takes over while a command waits for its reply: the command is
    // refused and answered. Its late reply must not take a place in line that
    // nothing would ever free, or every event after the hand-back waits for good.
    const tab = await answeringTab(new Set(['Page.getFrameTree']));
    try {
      const { lease, relay, agent } = setup(tab.url);
      const out = sent(agent);
      const served = relay.serve(agent as unknown as WebSocket);
      await settle();
      agent.emit('message', JSON.stringify({ id: 1, method: 'Page.getFrameTree', params: {}, sessionId: 'cascade-tab-1' }));
      await vi.waitFor(() => expect(tab.methods).toContain('Page.getFrameTree'));
      lease.suspend();
      await vi.waitFor(() => expect(replied(out, 1)).toBe(true));
      tab.release();
      await settle();
      lease.handBack();
      tab.emit({ method: 'Page.frameNavigated', params: { type: 'Navigation', frame: { id: 'F', loaderId: 'L', url: 'https://a.test/after', securityOrigin: 'https://a.test', mimeType: 'text/html' } } });
      const navigatedTo = (m: string) => (JSON.parse(m) as { method?: string; params?: { frame?: { url?: string } } });
      await vi.waitFor(() => expect(out.map(navigatedTo).some((m) => m.method === 'Page.frameNavigated' && m.params?.frame?.url === 'https://a.test/after')).toBe(true));
      lease.revoke('done');
      await served;
    } finally { tab.close(); }
  });
});

describe('an agent that lets go of a child', () => {
  const attached = (sessionId: string, on?: string, type = 'service_worker') => ({
    method: 'Target.attachedToTarget', ...(on ? { sessionId: on } : {}),
    params: { sessionId, waitingForDebugger: true, targetInfo: { targetId: `t-${sessionId}`, type, title: '', url: 'https://a.test/sw.js', attached: true } },
  });
  type Out = { id?: number; method?: string; sessionId?: string; params?: Record<string, unknown>; error?: { message: string } };
  const all = (out: string[]) => out.map((s) => JSON.parse(s) as Out);
  const answer = (out: string[], id: number) => vi.waitFor(() => { const m = all(out).find((x) => x.id === id); expect(m).toBeDefined(); return m!; });
  const letGo = (id: number, params: object, sessionId = 'cascade-tab-1') => JSON.stringify({ id, method: 'Target.detachFromTarget', params, sessionId });

  const serving = (...children: ReturnType<typeof attached>[]) => servingWith(new Set(), {}, ...children);
  const servingWith = (held: Set<string>, results: Record<string, object>, ...children: ReturnType<typeof attached>[]) => servingOn({}, held, results, ...children);
  async function servingOn(opts: { over?: Partial<RequestEnforcer>; more?: Parameters<typeof setup>[2] }, held: Set<string>, results: Record<string, object>, ...children: ReturnType<typeof attached>[]) {
    const tab = await answeringTab(held, results);
    const { lease, relay, agent } = setup(tab.url, opts.over, opts.more);
    const out = sent(agent);
    const served = relay.serve(agent as unknown as WebSocket);
    agent.emit('message', evaluate(1));
    await answer(out, 1);
    for (const c of children) tab.emit(c);
    await vi.waitFor(() => expect(attachments(out)).toHaveLength(children.length));
    return { tab, lease, relay, agent, out, done: async () => { lease.revoke('done'); await served; tab.close(); } };
  }
  const resumed = (frames: object[]) => frames.filter((f) => (f as { method: string }).method === 'Runtime.runIfWaitingForDebugger').map((f) => (f as { sessionId?: string }).sessionId);

  it('sets it going, and sends the browser no such command', async () => {
    const s = await serving(attached('worker-1'));
    s.agent.emit('message', letGo(2, { sessionId: 'worker-1' }));
    expect((await answer(s.out, 2)).error).toBeUndefined();
    await vi.waitFor(() => expect(resumed(s.tab.frames)).toEqual(['worker-1']));
    expect(s.tab.frames.map((f) => (f as { method: string }).method)).not.toContain('Target.detachFromTarget');
    expect([...s.relay.refusedMethods]).toEqual([]);
    // The notice comes before the answer, as from a browser.
    const last = all(s.out).slice(-2);
    expect(last).toEqual([{ method: 'Target.detachedFromTarget', params: { sessionId: 'worker-1' }, sessionId: 'cascade-tab-1' }, { id: 2, sessionId: 'cascade-tab-1', result: {} }]);
    await s.done();
  });

  it('never gets it back: no command reaches it, no event leaves it, and its real end is not told again', async () => {
    const s = await serving(attached('worker-1'));
    s.agent.emit('message', letGo(2, { sessionId: 'worker-1' }));
    await answer(s.out, 2);
    s.agent.emit('message', JSON.stringify({ id: 3, method: 'Runtime.evaluate', params: { expression: '1' }, sessionId: 'worker-1' }));
    expect((await answer(s.out, 3)).error?.message).toContain('unknown session');
    s.agent.emit('message', letGo(4, { sessionId: 'worker-1' }));
    expect((await answer(s.out, 4)).error).toBeDefined();
    const told = s.out.length;
    s.tab.emit({ method: 'Runtime.executionContextCreated', sessionId: 'worker-1', params: { context: { id: 9, origin: 'https://a.test', name: 'LEAK' } } });
    s.tab.emit({ method: 'Target.detachedFromTarget', params: { sessionId: 'worker-1', targetId: 't-worker-1' } });
    await settle();
    expect(s.out.slice(told)).toEqual([]);
    expect(s.tab.frames).not.toContainEqual({ method: 'Runtime.evaluate', sessionId: 'worker-1' });
    await s.done();
  });

  it('lets go of what hangs below it too, all of it running', async () => {
    const s = await serving(attached('frame-1', undefined, 'iframe'), attached('worker-1', 'frame-1', 'worker'), attached('worker-2', 'worker-1', 'worker'), attached('other-1'));
    s.agent.emit('message', letGo(2, { sessionId: 'frame-1' }));
    await answer(s.out, 2);
    await vi.waitFor(() => expect(resumed(s.tab.frames)).toEqual(['frame-1', 'worker-1', 'worker-2']));
    for (const [id, child] of [[3, 'worker-1'], [4, 'worker-2']] as const) {
      s.agent.emit('message', JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: '1' }, sessionId: child }));
      expect((await answer(s.out, id)).error?.message).toContain('unknown session');
    }
    // One that is not below it stays.
    s.agent.emit('message', JSON.stringify({ id: 5, method: 'Runtime.evaluate', params: { expression: '1' }, sessionId: 'other-1' }));
    expect((await answer(s.out, 5)).error).toBeUndefined();
    await s.done();
  });

  it('is refused for the tab, a stranger, a target by its id, and a child of another session', async () => {
    const s = await serving(attached('frame-1', undefined, 'iframe'), attached('worker-1', 'frame-1', 'worker'));
    const tries: [object, string?][] = [
      [{ sessionId: 'cascade-tab-1' }], [{ sessionId: 'nobody' }], [{}], [{ targetId: 't-worker-1' }],
      [{ sessionId: 'worker-1', targetId: 't-frame-1' }], [{ sessionId: 'worker-1' }], [{ sessionId: 'frame-1' }, 'frame-1'], [{ sessionId: 'frame-1' }, 'nobody'],
    ];
    for (const [i, [params, on]] of tries.entries()) {
      s.agent.emit('message', letGo(10 + i, params, on));
      expect((await answer(s.out, 10 + i)).error, JSON.stringify([params, on])).toBeDefined();
    }
    expect(resumed(s.tab.frames)).toEqual([]);
    s.agent.emit('message', letGo(30, { sessionId: 'worker-1' }, 'frame-1'));
    expect((await answer(s.out, 30)).error, 'the one it was announced on').toBeUndefined();
    await s.done();
  });

  it('leaves nothing paused that attached below it at that very moment', async () => {
    const s = await serving(attached('frame-1', undefined, 'iframe'));
    s.agent.emit('message', letGo(2, { sessionId: 'frame-1' }));
    await answer(s.out, 2);
    const told = s.out.length;
    s.tab.emit(attached('late-1', 'frame-1', 'worker'));
    await vi.waitFor(() => expect(resumed(s.tab.frames)).toEqual(['frame-1', 'late-1']));
    expect(s.out.slice(told)).toEqual([]);
    await s.done();
  });

  it('hears nothing at the hand-back of what came and went below it during the takeover (Codex on ec18e6e)', async () => {
    const s = await serving(attached('frame-1', undefined, 'iframe'), attached('worker-1', 'frame-1', 'worker'));
    s.lease.suspend();
    s.tab.emit(attached('worker-2', 'frame-1', 'worker'));
    s.tab.emit({ method: 'Target.detachedFromTarget', sessionId: 'frame-1', params: { sessionId: 'worker-1', targetId: 't-worker-1' } });
    s.tab.emit(attached('other-1'));
    await settle();
    s.agent.emit('message', letGo(2, { sessionId: 'frame-1' }));
    expect((await answer(s.out, 2)).error).toBeUndefined();
    const told = s.out.length;
    s.lease.handBack();
    // Only the one that is not below it.
    await vi.waitFor(() => expect(attachments(s.out.slice(told))).toHaveLength(1));
    await settle();
    expect(all(s.out.slice(told)).map((m) => [m.method, m.params?.['sessionId']])).toEqual([['Target.attachedToTarget', 'other-1']]);
    await s.done();
  });

  it('gives up what was still asked there: an error at once, and never the value that comes later (review of #562)', async () => {
    const held = new Set(['Runtime.callFunctionOn']);
    const s = await servingWith(held, { 'Runtime.callFunctionOn': { result: { type: 'string', value: 'LATE' } } },
      attached('frame-1', undefined, 'iframe'), attached('worker-1', 'frame-1', 'worker'), attached('other-1'));
    const call = (id: number, sessionId: string) => JSON.stringify({ id, method: 'Runtime.callFunctionOn', params: { functionDeclaration: 'function(){}', executionContextId: 1 }, sessionId });
    for (const [id, on] of [[2, 'frame-1'], [3, 'worker-1'], [4, 'other-1']] as const) s.agent.emit('message', call(id, on));
    await vi.waitFor(() => expect(s.tab.methods.filter((m) => m === 'Runtime.callFunctionOn')).toHaveLength(3));
    const told = s.out.length;
    s.agent.emit('message', letGo(5, { sessionId: 'frame-1' }));
    await answer(s.out, 5);
    // Before the browser has said a word, and before the notice, as for any command of a session that ends.
    expect(all(s.out.slice(told)).map((m) => [m.id, m.method, m.error?.message.includes('let go')])).toEqual([
      [2, undefined, true], [3, undefined, true], [undefined, 'Target.detachedFromTarget', undefined], [5, undefined, undefined],
    ]);
    s.tab.release();
    // The one that is not below it gets its answer, and nothing stands in its way.
    expect((await answer(s.out, 4)) as object).toMatchObject({ result: { result: { value: 'LATE' } } });
    await settle();
    expect(all(s.out).filter((m) => m.id === 2 || m.id === 3)).toHaveLength(2);
    expect(JSON.stringify(all(s.out).filter((m) => m.id !== 4))).not.toContain('LATE');
    await s.done();
  });

  it('takes no further step of a command it has given up', async () => {
    const s = await servingWith(new Set(['Page.getNavigationHistory']), { 'Page.getNavigationHistory': { currentIndex: 1, entries: [{ id: 7, url: 'https://a.test/before' }] } }, attached('frame-1', undefined, 'iframe'));
    s.agent.emit('message', JSON.stringify({ id: 2, method: 'Page.navigateToHistoryEntry', params: { entryId: 7 }, sessionId: 'frame-1' }));
    await vi.waitFor(() => expect(s.tab.methods).toContain('Page.getNavigationHistory'));
    s.agent.emit('message', letGo(3, { sessionId: 'frame-1' }));
    expect((await answer(s.out, 2)).error?.message).toContain('let go');
    s.tab.release();
    await settle();
    expect(s.tab.methods).not.toContain('Page.navigateToHistoryEntry');
    expect(all(s.out).filter((m) => m.id === 2)).toHaveLength(1);
    await s.done();
  });

  const evaluateOn = (id: number, sessionId: string) => JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: '1' }, sessionId });
  const register = (id: number, sessionId: string) => JSON.stringify({ id, method: 'Page.addScriptToEvaluateOnNewDocument', params: { source: '1' }, sessionId });

  it('sends nothing for a command it gives up before the browser had it (review of #569)', async () => {
    let atBarrier = 0;
    let open!: () => void;
    const barrier = new Promise<void>((r) => { open = r; });
    const beforeForward = async (c: unknown) => { if ((c as { sessionId?: string }).sessionId) { atBarrier++; await barrier; } };
    const ends: string[] = [];
    const s = await servingOn({ more: { beforeForward, pageEnd: 'blank' }, over: { endPageActivity: async (mode) => { ends.push(mode); return true; } } },
      new Set(), {}, attached('frame-1', undefined, 'iframe'), attached('other-1'));
    s.agent.emit('message', evaluateOn(2, 'frame-1'));
    s.agent.emit('message', register(3, 'frame-1'));
    s.agent.emit('message', evaluateOn(4, 'other-1'));
    await vi.waitFor(() => expect(atBarrier).toBe(3));
    s.agent.emit('message', letGo(5, { sessionId: 'frame-1' }));
    for (const id of [2, 3]) expect((await answer(s.out, id)).error?.message).toContain('let go');
    open();
    expect((await answer(s.out, 4)).error).toBeUndefined();
    await settle();
    expect(s.tab.frames.filter((f) => f.sessionId === 'frame-1').map((f) => f.method).filter((m) => m === 'Runtime.evaluate' || m.startsWith('Page.'))).toEqual([]);
    expect(all(s.out).filter((m) => m.id === 2 || m.id === 3)).toHaveLength(2);
    await s.done();
    // It never had the script either. One that it may have keeps the page from being used again.
    expect(ends).toEqual(['blank']);
  });

  it('nor for one that is let go in the same breath, with nothing held up', async () => {
    const s = await serving(attached('frame-1', undefined, 'iframe'), attached('other-1'));
    s.agent.emit('message', evaluateOn(2, 'frame-1'));
    s.agent.emit('message', evaluateOn(3, 'other-1'));
    s.agent.emit('message', letGo(4, { sessionId: 'frame-1' }));
    expect((await answer(s.out, 2)).error?.message).toContain('let go');
    expect((await answer(s.out, 3)).error).toBeUndefined();
    await settle();
    expect(s.tab.frames).not.toContainEqual({ method: 'Runtime.evaluate', sessionId: 'frame-1' });
    expect(s.tab.frames).toContainEqual({ method: 'Runtime.evaluate', sessionId: 'other-1' });
    await s.done();
  });

  it('still knows of a script that was being registered there, whose name only the late reply tells', async () => {
    const s = await servingWith(new Set(['Page.addScriptToEvaluateOnNewDocument']), {}, attached('frame-1', undefined, 'iframe'));
    s.agent.emit('message', JSON.stringify({ id: 2, method: 'Page.addScriptToEvaluateOnNewDocument', params: { source: '1' }, sessionId: 'frame-1' }));
    await vi.waitFor(() => expect(s.tab.methods).toContain('Page.addScriptToEvaluateOnNewDocument'));
    s.agent.emit('message', letGo(3, { sessionId: 'frame-1' }));
    expect((await answer(s.out, 2)).error?.message).toContain('let go');
    s.tab.release();
    await settle();
    await s.done();
    expect(s.tab.frames).toContainEqual({ method: 'Page.removeScriptToEvaluateOnNewDocument', sessionId: 'frame-1' });
  });

  it('works while the user has the tab, whose page waits for it, but not for one that came meanwhile', async () => {
    const s = await serving(attached('worker-1'));
    s.lease.suspend();
    s.agent.emit('message', letGo(2, { sessionId: 'worker-1' }));
    expect((await answer(s.out, 2)).error).toBeUndefined();
    await vi.waitFor(() => expect(resumed(s.tab.frames)).toEqual(['worker-1']));
    s.tab.emit(attached('worker-2'));
    await settle();
    s.agent.emit('message', letGo(3, { sessionId: 'worker-2' }));
    expect((await answer(s.out, 3)).error).toBeDefined();
    // Handed back: the one it let go stays gone, the other is announced.
    s.lease.handBack();
    await vi.waitFor(() => expect(attachments(s.out).map((x) => (JSON.parse(x) as Out).params!['sessionId'])).toEqual(['worker-1', 'worker-2']));
    s.agent.emit('message', JSON.stringify({ id: 4, method: 'Runtime.evaluate', params: { expression: '1' }, sessionId: 'worker-1' }));
    expect((await answer(s.out, 4)).error?.message).toContain('unknown session');
    await s.done();
  });
});
