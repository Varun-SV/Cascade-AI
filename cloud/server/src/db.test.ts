import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import Database from 'better-sqlite3';
import fsSync from 'node:fs';
import { CloudStore, complimentaryProAccounts } from './db.js';
import { mcpServerPrefix } from '#cascade-ai';

describe('complimentary Pro (COMPLIMENTARY_PRO)', () => {
  it('reads github:, google: and Cascade user ids, ignoring anything else', () => {
    expect([...complimentaryProAccounts(' github:99396752, GOOGLE:1234567890  user_abcdefgh12;bad github:, x ')]).toEqual([
      'github:99396752', 'google:1234567890',
    ]);
    expect([...complimentaryProAccounts('github:1,user_abcdefgh12')]).toEqual(['github:1', 'user_abcdefgh12']);
    expect(complimentaryProAccounts(undefined).size).toBe(0);
    expect(complimentaryProAccounts('email@example.com').size).toBe(0);
  });

  it('gives the named account Pro without touching the stored plan, and leaves a paying account as it is', () => {
    const dir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'cascade-comp-'));
    const store = new CloudStore(path.join(dir, 'cloud.db'));
    try {
      const gh = store.upsertUser({ provider: 'github', providerId: '99396752', email: null, name: 'Owner', avatar: null });
      const other = store.upsertUser({ provider: 'github', providerId: '1', email: null, name: 'Other', avatar: null });
      store.setComplimentaryPro(complimentaryProAccounts('github:99396752'));
      expect(store.getUserById(gh.id)).toMatchObject({ plan: 'pro', billedPlan: 'free' });
      expect(store.getUserById(other.id)?.plan).toBe('free');
      expect(store.getUserById(other.id)?.billedPlan).toBeUndefined();
      // By Cascade user id too.
      store.setComplimentaryPro(new Set([other.id]));
      expect(store.getUserById(other.id)?.plan).toBe('pro');
      // A paying account reads its own plan, with no billedPlan.
      store.setUserSubscription(gh.id, { subscriptionId: 'sub_1', status: 'active', currentEnd: null, plan: 'pro' });
      store.setComplimentaryPro(complimentaryProAccounts('github:99396752'));
      expect(store.getUserById(gh.id)).toMatchObject({ plan: 'pro' });
      expect(store.getUserById(gh.id)?.billedPlan).toBeUndefined();
      // Removing the entry ends it at once; nothing was written.
      store.setUserSubscription(gh.id, { subscriptionId: null, status: null, currentEnd: null, plan: 'free' });
      store.setComplimentaryPro(new Set());
      expect(store.getUserById(gh.id)?.plan).toBe('free');
    } finally {
      store.close();
      fsSync.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('CloudStore', () => {
  let dir: string;
  let store: CloudStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-db-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
  });

  afterEach(async () => {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('creates a new user on first upsert and reuses it on subsequent logins', () => {
    const first = store.upsertUser({ provider: 'github', providerId: '123', email: 'a@b.com', name: 'A', avatar: null });
    const second = store.upsertUser({ provider: 'github', providerId: '123', email: 'a@b.com', name: 'A Updated', avatar: 'x.png' });
    expect(second.id).toBe(first.id);
    expect(second.name).toBe('A Updated');
    expect(second.avatar).toBe('x.png');
  });

  it('keeps github and google users with the same providerId separate', () => {
    const gh = store.upsertUser({ provider: 'github', providerId: 'same-id', email: null, name: null, avatar: null });
    const gg = store.upsertUser({ provider: 'google', providerId: 'same-id', email: null, name: null, avatar: null });
    expect(gh.id).not.toBe(gg.id);
  });

  it('searches every chat by title, not just the recent page', () => {
    const u = store.upsertUser({ provider: 'github', providerId: 'search', email: null, name: null, avatar: null });
    const other = store.upsertUser({ provider: 'github', providerId: 'someone-else', email: null, name: null, avatar: null });
    const old = store.createConversation(u.id, 'Postgres vs SQLite');
    // Push the old chat off the first page of the recent list.
    for (let i = 0; i < 55; i++) store.createConversation(u.id, `Chat ${i}`);
    store.createConversation(other.id, 'Postgres tuning');
    expect(store.listConversations(u.id).map((c) => c.id)).not.toContain(old.id);
    // Case-insensitive, and only this user's chats.
    expect(store.searchConversations(u.id, 'postgres').map((c) => c.id)).toEqual([old.id]);
  });

  it('searches titles in any case, in every script', () => {
    const u = store.upsertUser({ provider: 'github', providerId: 'unicode', email: null, name: null, avatar: null });
    const de = store.createConversation(u.id, 'Überblick 2026');
    const ru = store.createConversation(u.id, 'Обзор рынка');
    const gr = store.createConversation(u.id, 'ΣΧΕΔΙΟ ταξιδιού');
    expect(store.searchConversations(u.id, 'über').map((c) => c.id)).toEqual([de.id]);
    expect(store.searchConversations(u.id, 'ÜBERBLICK').map((c) => c.id)).toEqual([de.id]);
    expect(store.searchConversations(u.id, 'обзор').map((c) => c.id)).toEqual([ru.id]);
    expect(store.searchConversations(u.id, 'σχεδιο').map((c) => c.id)).toEqual([gr.id]);
  });

  it('pages through search results from the last chat of each page, newest first', () => {
    const u = store.upsertUser({ provider: 'github', providerId: 'paging', email: null, name: null, avatar: null });
    const ids = [0, 1, 2, 3, 4].map((i) => store.createConversation(u.id, `Offsite ${i}`).id);
    const page = (before?: { updatedAt: number; id: string }) => store.searchConversations(u.id, 'offsite', 2, before);
    const first = page();
    const second = page(first.at(-1));
    // A chat on the first page is touched before the next is asked for: it
    // moves to the top, and the rest neither repeat nor shift.
    store.touchConversation(first[0]!.id);
    const third = page(second.at(-1));
    const seen = [...first, ...second, ...third].map((c) => c.id);
    expect(new Set(seen).size).toBe(5);
    expect(seen.sort()).toEqual([...ids].sort());
    expect(page(third.at(-1))).toEqual([]);
  });

  it('matches %, _ and \\ in a search literally', () => {
    const u = store.upsertUser({ provider: 'github', providerId: 'literal', email: null, name: null, avatar: null });
    const pct = store.createConversation(u.id, 'Growth 50% plan');
    store.createConversation(u.id, 'Growth 500 plan');
    const under = store.createConversation(u.id, 'snake_case names');
    store.createConversation(u.id, 'snakeXcase names');
    const slash = store.createConversation(u.id, 'C:\\temp paths');
    expect(store.searchConversations(u.id, '50%').map((c) => c.id)).toEqual([pct.id]);
    expect(store.searchConversations(u.id, 'snake_case').map((c) => c.id)).toEqual([under.id]);
    expect(store.searchConversations(u.id, ':\\t').map((c) => c.id)).toEqual([slash.id]);
  });

  it('defaults new users to the free plan', () => {
    const user = store.upsertUser({ provider: 'github', providerId: '1', email: null, name: null, avatar: null });
    expect(user.plan).toBe('free');
  });

  it('creates conversations scoped to a user and lists them newest-first', () => {
    const user = store.upsertUser({ provider: 'github', providerId: '1', email: null, name: null, avatar: null });
    const c1 = store.createConversation(user.id, 'First');
    const c2 = store.createConversation(user.id, 'Second');
    const list = store.listConversations(user.id);
    expect(list.map((c) => c.id)).toEqual([c2.id, c1.id]);
  });

  it('does not return another user\'s conversation via getConversation', () => {
    const alice = store.upsertUser({ provider: 'github', providerId: 'alice', email: null, name: null, avatar: null });
    const bob = store.upsertUser({ provider: 'github', providerId: 'bob', email: null, name: null, avatar: null });
    const conv = store.createConversation(alice.id, 'Alice convo');
    expect(store.getConversation(conv.id, bob.id)).toBeNull();
    expect(store.getConversation(conv.id, alice.id)?.id).toBe(conv.id);
  });

  it('adds messages and touches the parent conversation updated_at', async () => {
    const user = store.upsertUser({ provider: 'github', providerId: '1', email: null, name: null, avatar: null });
    const conv = store.createConversation(user.id);
    const before = store.getConversation(conv.id, user.id)!.updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'hi' });
    const msg = store.addMessage({ conversationId: conv.id, role: 'assistant', content: 'hello', model: 'gpt-5', costUsd: 0.01 });
    const after = store.getConversation(conv.id, user.id)!.updatedAt;

    expect(store.getMessages(conv.id).map((m) => m.content)).toEqual(['hi', 'hello']);
    expect(msg.model).toBe('gpt-5');
    expect(msg.costUsd).toBe(0.01);
    expect(after).toBeGreaterThanOrEqual(before);
  });

  it('stores, versions, and scopes the E2E key-sync envelope per user', () => {
    const alice = store.upsertUser({ provider: 'github', providerId: 'alice', email: null, name: null, avatar: null });
    const bob = store.upsertUser({ provider: 'github', providerId: 'bob', email: null, name: null, avatar: null });

    expect(store.getUserSecrets(alice.id)).toBeNull();

    const first = store.putUserSecrets(alice.id, '{"ciphertext":"a","salt":"s","iv":"i"}');
    expect(first.version).toBe(1);
    const second = store.putUserSecrets(alice.id, '{"ciphertext":"b","salt":"s","iv":"i"}');
    expect(second.version).toBe(2); // replacing bumps the version

    const rec = store.getUserSecrets(alice.id)!;
    expect(rec.version).toBe(2);
    expect(JSON.parse(rec.blob).ciphertext).toBe('b');

    // Scoped per user; deleting one leaves the other.
    expect(store.getUserSecrets(bob.id)).toBeNull();
    expect(store.deleteUserSecrets(alice.id)).toBe(true);
    expect(store.getUserSecrets(alice.id)).toBeNull();
  });

  it('tracks Cascade Files per user with correct storage accounting', () => {
    const alice = store.upsertUser({ provider: 'github', providerId: 'fa', email: null, name: null, avatar: null });
    const bob = store.upsertUser({ provider: 'github', providerId: 'fb', email: null, name: null, avatar: null });

    const f1 = store.addFile({ userId: alice.id, name: 'a.md', mime: 'text/markdown', size: 100 });
    store.addFile({ userId: alice.id, name: 'b.txt', mime: 'text/plain', size: 250 });
    store.addFile({ userId: bob.id, name: 'c.md', mime: 'text/markdown', size: 999 });

    expect(store.sumUserFileBytes(alice.id)).toBe(350);
    expect(store.sumUserFileBytes(bob.id)).toBe(999);
    expect(store.listFiles(alice.id).map((f) => f.name)).toEqual(['b.txt', 'a.md']); // newest-first

    // Scoped delete frees only that user's quota; can't touch another user's file.
    expect(store.getFile(f1.id, bob.id)).toBeNull();
    expect(store.deleteFile(f1.id, alice.id)).toBe(true);
    expect(store.sumUserFileBytes(alice.id)).toBe(250);
  });

  it('deletes a conversation with its messages, owner-scoped', () => {
    const alice = store.upsertUser({ provider: 'dev', providerId: 'da', email: null, name: null, avatar: null });
    const bob = store.upsertUser({ provider: 'dev', providerId: 'db', email: null, name: null, avatar: null });
    const conv = store.createConversation(alice.id, 'Doomed');
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'hi' });

    expect(store.deleteConversation(conv.id, bob.id)).toBe(false); // not the owner
    expect(store.deleteConversation(conv.id, alice.id)).toBe(true);
    expect(store.getConversation(conv.id, alice.id)).toBeNull();
    expect(store.getMessages(conv.id)).toHaveLength(0);
  });

  it('clears all conversations for one user without touching another user', () => {
    const alice = store.upsertUser({ provider: 'dev', providerId: 'ca', email: null, name: null, avatar: null });
    const bob = store.upsertUser({ provider: 'dev', providerId: 'cb', email: null, name: null, avatar: null });
    const a1 = store.createConversation(alice.id, 'A1');
    store.addMessage({ conversationId: a1.id, role: 'user', content: 'hi' });
    store.createConversation(alice.id, 'A2');
    const b1 = store.createConversation(bob.id, 'B1');

    expect(store.deleteAllConversations(alice.id)).toBe(2);
    expect(store.listConversations(alice.id)).toHaveLength(0);
    expect(store.getMessages(a1.id)).toHaveLength(0);
    // Bob's data is untouched.
    expect(store.getConversation(b1.id, bob.id)).not.toBeNull();
    expect(store.deleteAllConversations(alice.id)).toBe(0); // idempotent
  });

  it('increments per-day usage counters independently per user', () => {
    const alice = store.upsertUser({ provider: 'github', providerId: 'alice', email: null, name: null, avatar: null });
    const bob = store.upsertUser({ provider: 'github', providerId: 'bob', email: null, name: null, avatar: null });
    store.incrementUsage(alice.id, '2026-07-12');
    store.incrementUsage(alice.id, '2026-07-12');
    store.incrementUsage(bob.id, '2026-07-12');

    expect(store.getUsage(alice.id, '2026-07-12')).toBe(2);
    expect(store.getUsage(bob.id, '2026-07-12')).toBe(1);
    expect(store.getUsage(alice.id, '2026-07-13')).toBe(0);
  });

  it('renames a conversation only for its owner and without bumping recency', () => {
    const alice = store.upsertUser({ provider: 'dev', providerId: 'ra', email: null, name: null, avatar: null });
    const bob = store.upsertUser({ provider: 'dev', providerId: 'rb', email: null, name: null, avatar: null });
    const conv = store.createConversation(alice.id, 'Old title');
    const before = store.getConversation(conv.id, alice.id)!.updatedAt;

    expect(store.renameConversation(conv.id, bob.id, 'Hijacked')).toBe(false);
    expect(store.renameConversation(conv.id, alice.id, 'New title')).toBe(true);

    const after = store.getConversation(conv.id, alice.id)!;
    expect(after.title).toBe('New title');
    // A background auto-title must not reorder the recency-sorted list.
    expect(after.updatedAt).toBe(before);
  });

  it('stores and updates a memory category', () => {
    const user = store.upsertUser({ provider: 'dev', providerId: 'm', email: null, name: null, avatar: null });
    const mem = store.addMemory(user.id, 'Prefers TypeScript', 'STACK');
    expect(mem.category).toBe('STACK');
    const updated = store.updateMemory(mem.id, user.id, 'Prefers TypeScript strict mode', 'STYLE');
    expect(updated?.category).toBe('STYLE');
    // A null category clears it.
    const cleared = store.updateMemory(mem.id, user.id, 'Prefers TypeScript', null);
    expect(cleared?.category).toBeNull();
  });

  it('does CRUD on per-user custom skills and scopes them to the owner', () => {
    const alice = store.upsertUser({ provider: 'dev', providerId: 'sa', email: null, name: null, avatar: null });
    const bob = store.upsertUser({ provider: 'dev', providerId: 'sb', email: null, name: null, avatar: null });

    const skill = store.createUserSkill(alice.id, { name: 'SQL Tutor', description: 'teaches SQL', systemPrompt: 'You teach SQL.' });
    expect(skill.usageCount).toBe(0);
    expect(store.listUserSkills(alice.id)).toHaveLength(1);
    // Bob cannot see or fetch Alice's skill.
    expect(store.listUserSkills(bob.id)).toHaveLength(0);
    expect(store.getUserSkill(skill.id, bob.id)).toBeNull();

    const updated = store.updateUserSkill(skill.id, alice.id, { name: 'SQL Coach', description: 'coaches SQL', systemPrompt: 'You coach SQL.' });
    expect(updated?.name).toBe('SQL Coach');
    // Bob's update is a no-op (not his skill).
    expect(store.updateUserSkill(skill.id, bob.id, { name: 'Hijack', description: '', systemPrompt: 'x' })).toBeNull();

    store.incrementSkillUsage(skill.id, alice.id);
    store.incrementSkillUsage(skill.id, bob.id); // ignored — wrong owner
    expect(store.getUserSkill(skill.id, alice.id)?.usageCount).toBe(1);

    expect(store.deleteUserSkill(skill.id, bob.id)).toBe(false);
    expect(store.deleteUserSkill(skill.id, alice.id)).toBe(true);
    expect(store.listUserSkills(alice.id)).toHaveLength(0);
  });

  it('groups a user\'s assistant messages by tier for the tier-mix panel', () => {
    const user = store.upsertUser({ provider: 'dev', providerId: 'tm', email: null, name: null, avatar: null });
    const conv = store.createConversation(user.id, 'c');
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'q' });
    store.addMessage({ conversationId: conv.id, role: 'assistant', content: 'a', tier: 'T1' });
    store.addMessage({ conversationId: conv.id, role: 'assistant', content: 'b', tier: 'T1' });
    store.addMessage({ conversationId: conv.id, role: 'assistant', content: 'c', tier: 'T3' });
    // A tier-less (conversational fast-path) reply is excluded.
    store.addMessage({ conversationId: conv.id, role: 'assistant', content: 'd', tier: null });

    const mix = store.tierMixSince(user.id, 0);
    expect(mix).toEqual([
      { tier: 'T1', count: 2 },
      { tier: 'T3', count: 1 },
    ]);
    // A future cutoff excludes everything.
    expect(store.tierMixSince(user.id, Date.now() + 60_000)).toEqual([]);
  });

  it('stores MCP servers per user, redacts auth, and exposes it only for runs', () => {
    const alice = store.upsertUser({ provider: 'dev', providerId: 'mcp-a', email: null, name: null, avatar: null });
    const bob = store.upsertUser({ provider: 'dev', providerId: 'mcp-b', email: null, name: null, avatar: null });

    const withAuth = store.addMcpServer({
      userId: alice.id, name: 'GitHub', url: 'https://api.githubcopilot.com/mcp/',
      headers: { Authorization: 'Bearer secret-token' }, connectorId: 'github',
    });
    const noAuth = store.addMcpServer({ userId: alice.id, name: 'Open', url: 'https://mcp.example.com/', headers: null });

    // Listing redacts the header value — only a hasAuth flag is exposed.
    const listed = store.listMcpServers(alice.id);
    expect(listed).toHaveLength(2);
    expect(JSON.stringify(listed)).not.toContain('secret-token');
    expect(listed.find((s) => s.id === withAuth.id)!.hasAuth).toBe(true);
    expect(listed.find((s) => s.id === noAuth.id)!.hasAuth).toBe(false);

    // Run wiring gets the real header back.
    const forRun = store.listEnabledMcpServersWithAuth(alice.id);
    expect(forRun.find((s) => s.name === 'GitHub')!.headers).toEqual({ Authorization: 'Bearer secret-token' });

    // Disabling drops it from the run set but keeps it listed.
    expect(store.setMcpServerEnabled(withAuth.id, alice.id, false)).toBe(true);
    expect(store.listEnabledMcpServersWithAuth(alice.id).map((s) => s.name)).toEqual(['Open']);
    expect(store.listMcpServers(alice.id)).toHaveLength(2);

    // Ownership is enforced.
    expect(store.setMcpServerEnabled(withAuth.id, bob.id, true)).toBe(false);
    expect(store.deleteMcpServer(withAuth.id, bob.id)).toBe(false);
    expect(store.deleteMcpServer(withAuth.id, alice.id)).toBe(true);
    expect(store.listMcpServers(alice.id)).toHaveLength(1);
    expect(store.listMcpServers(bob.id)).toHaveLength(0);
  });

  it('keeps per-tool MCP selections per user and per server', () => {
    // A connected server brings dozens of tools, most irrelevant to any given
    // chat. Stored as a DENY list so a tool the server adds later is available
    // by default — an allow list would freeze each connector at the shape it
    // had when the user last opened Settings.
    const alice = store.upsertUser({ provider: 'dev', providerId: 'tools-a', email: null, name: null, avatar: null });
    const bob = store.upsertUser({ provider: 'dev', providerId: 'tools-b', email: null, name: null, avatar: null });

    const gh = store.addMcpServer({ userId: alice.id, name: 'github', url: 'https://mcp.example.com/gh' });
    const notion = store.addMcpServer({ userId: alice.id, name: 'notion', url: 'https://mcp.example.com/nt' });
    const bobsGh = store.addMcpServer({ userId: bob.id, name: 'github', url: 'https://mcp.example.com/gh' });

    // Nothing switched off to begin with — every tool is live by default.
    expect(store.listMcpServers(alice.id).every((s) => s.disabledTools.length === 0)).toBe(true);
    expect(store.listDisabledMcpTools(alice.id)).toEqual([]);

    expect(store.setMcpToolEnabled(gh.id, alice.id, 'mcp__github__delete_repo', false)).toBe(true);
    expect(store.setMcpToolEnabled(gh.id, alice.id, 'mcp__github__merge_pr', false)).toBe(true);
    expect(store.setMcpToolEnabled(notion.id, alice.id, 'mcp__notion__delete_page', false)).toBe(true);

    expect(store.listMcpServers(alice.id).find((s) => s.id === gh.id)!.disabledTools).toEqual([
      'mcp__github__delete_repo', 'mcp__github__merge_pr',
    ]);

    // Run wiring wants one flat list across every server the user owns.
    expect(store.listDisabledMcpTools(alice.id).sort()).toEqual([
      'mcp__github__delete_repo', 'mcp__github__merge_pr', 'mcp__notion__delete_page',
    ]);

    // Alice's choices must not reach Bob, even though both connected 'github'.
    expect(store.listDisabledMcpTools(bob.id)).toEqual([]);
    expect(store.listMcpServers(bob.id).find((s) => s.id === bobsGh.id)!.disabledTools).toEqual([]);

    // Writes are owner-scoped.
    expect(store.setMcpToolEnabled(gh.id, bob.id, 'mcp__github__anything', false)).toBe(false);
    expect(store.listDisabledMcpTools(alice.id)).toHaveLength(3);

    // Re-enabling removes just that one.
    expect(store.setMcpToolEnabled(gh.id, alice.id, 'mcp__github__delete_repo', true)).toBe(true);
    expect(store.listDisabledMcpTools(alice.id).sort()).toEqual([
      'mcp__github__merge_pr', 'mcp__notion__delete_page',
    ]);

    // Idempotent in both directions.
    expect(store.setMcpToolEnabled(gh.id, alice.id, 'mcp__github__merge_pr', false)).toBe(true);
    expect(store.listMcpServers(alice.id).find((s) => s.id === gh.id)!.disabledTools).toEqual(['mcp__github__merge_pr']);
    expect(store.setMcpToolEnabled(gh.id, alice.id, 'mcp__github__never_set', true)).toBe(true);

    // Removing a server takes its selections with it.
    store.deleteMcpServer(notion.id, alice.id);
    expect(store.listDisabledMcpTools(alice.id)).toEqual(['mcp__github__merge_pr']);
  });

  it('keeps server names unique after sanitization, not just as typed', () => {
    // Tools register as `mcp__<sanitized name>__<tool>`, so `foo bar` and
    // `foo@bar` are different display names that collide downstream: the
    // registry keeps one of each pair and a per-server selection hits both.
    const user = store.upsertUser({ provider: 'dev', providerId: 'names', email: null, name: null, avatar: null });

    const a = store.addMcpServer({ userId: user.id, name: 'foo bar', url: 'https://a.example/mcp' });
    const b = store.addMcpServer({ userId: user.id, name: 'foo@bar', url: 'https://b.example/mcp' });
    const c = store.addMcpServer({ userId: user.id, name: 'foo bar', url: 'https://c.example/mcp' });

    expect(a.name).toBe('foo bar');
    expect(new Set([a.name, b.name, c.name]).size).toBe(3);

    // And the property that actually matters: distinct registered prefixes.
    const prefixes = store.listMcpServers(user.id).map((s) => mcpServerPrefix(s.name));
    expect(new Set(prefixes).size).toBe(3);
  });

  it('composes concurrent tool toggles instead of letting one overwrite the other', () => {
    // Why this is a delta and not a whole-list write: two tabs open on the same
    // connector each hold their own snapshot of the list. Sending the full list
    // would make the later request silently erase the earlier one's change —
    // disable A, then disable B from a stale snapshot, and only B survives.
    const user = store.upsertUser({ provider: 'dev', providerId: 'tools-race', email: null, name: null, avatar: null });
    const srv = store.addMcpServer({ userId: user.id, name: 'github', url: 'https://mcp.example.com/gh' });

    // Both tabs started from the same empty state.
    store.setMcpToolEnabled(srv.id, user.id, 'mcp__github__a', false);   // tab 1
    store.setMcpToolEnabled(srv.id, user.id, 'mcp__github__b', false);   // tab 2

    expect(store.listMcpServers(user.id).find((s) => s.id === srv.id)!.disabledTools.sort())
      .toEqual(['mcp__github__a', 'mcp__github__b']);
  });

  it('exposes a working hybrid vector store over the tenant DB', () => {
    const vs = store.getVectorStore();
    // Two chunks with hand-made 3-d vectors under one namespace/source.
    vs.upsert([
      { chunk: { id: 'u1:d1:0', text: 'photosynthesis in green plants', sourceId: 'd1', ord: 0, meta: { namespace: 'u1' } }, vector: [1, 0, 0] },
      { chunk: { id: 'u1:d1:1', text: 'interest rates and bond prices', sourceId: 'd1', ord: 1, meta: { namespace: 'u1' } }, vector: [0, 1, 0] },
    ], 'fake-model');

    expect(vs.hasSource('u1', 'd1', 'fake-model')).toBe(true);
    expect(vs.hasSource('u1', 'd1', 'other-model')).toBe(false);

    // Lexical (BM25) finds the keyword match.
    const lex = vs.lexicalSearch('photosynthesis', { namespace: 'u1', k: 5 });
    expect(lex[0]!.id).toBe('u1:d1:0');

    // Dense finds the nearest vector.
    const dense = vs.denseSearch([0.9, 0.1, 0], { namespace: 'u1', k: 1, embedModel: 'fake-model' });
    expect(dense[0]!.id).toBe('u1:d1:0');

    // Namespace isolation.
    expect(vs.denseSearch([1, 0, 0], { namespace: 'other', k: 5, embedModel: 'fake-model' })).toHaveLength(0);

    // Model isolation, for the same reason. These rows belong to 'fake-model';
    // a query embedded by anything else must not be scored against them, or a
    // 1,536-dimension query silently scores 768-dimension vectors over their
    // shared prefix and returns a plausible number.
    expect(
      vs.denseSearch([1, 0, 0], { namespace: 'u1', k: 5, embedModel: 'other-model' }),
      'another model sees none of them',
    ).toHaveLength(0);
  });
});

describe('CloudStore — message branching (conversation tree)', () => {
  let dir: string;
  let store: CloudStore;
  let userId: string;
  let convId: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-branch-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    userId = store.upsertUser({ provider: 'github', providerId: 'b1', email: null, name: null, avatar: null }).id;
    convId = store.createConversation(userId, 'Branch test').id;
  });

  afterEach(async () => {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  // A helper to add a message under a parent and return its id.
  const add = (role: string, content: string, parentId: string | null = null) =>
    store.addMessage({ conversationId: convId, role, content, parentId }).id;

  it('addMessage chains parents and moves the active leaf to the new tip', () => {
    const u1 = add('user', 'hello');
    const a1 = add('assistant', 'hi there', u1);
    expect(store.getMessageById(u1)?.parentId).toBeNull();
    expect(store.getMessageById(a1)?.parentId).toBe(u1);
    // Active path follows the leaf up to the root, oldest first.
    expect(store.getActivePath(convId).map((m) => m.id)).toEqual([u1, a1]);
    expect(store.getConversation(convId, userId)?.activeLeafId).toBe(a1);
  });

  it('editing a prompt forks a sibling branch; both survive and the active path shows the newest', () => {
    const u1 = add('user', 'first prompt');
    add('assistant', 'first answer', u1);
    // Edit u1 → a sibling user turn (same parent: null) + its own answer.
    const u1b = add('user', 'edited prompt', null);
    const a2 = add('assistant', 'second answer', u1b);

    // u1 and u1b are siblings (both roots).
    expect(store.getSiblingIds(u1)).toEqual([u1, u1b]);
    // Active path now runs through the edited branch.
    expect(store.getActivePath(convId).map((m) => m.content)).toEqual(['edited prompt', 'second answer']);

    // Switching back to the original branch descends to its newest leaf.
    const back = store.selectBranch(convId, userId, u1)!;
    expect(back.map((m) => m.content)).toEqual(['first prompt', 'first answer']);
    expect(store.getConversation(convId, userId)?.activeLeafId).toBe(store.getActivePath(convId).at(-1)?.id);
    // Restoring the edited branch descends to a2.
    store.selectBranch(convId, userId, u1b);
    expect(store.getConversation(convId, userId)?.activeLeafId).toBe(a2);
  });

  it('regenerating produces an assistant sibling under the same user turn', () => {
    const u1 = add('user', 'q');
    const a1 = add('assistant', 'answer A', u1);
    const a2 = add('assistant', 'answer B', u1); // regenerate → sibling of a1
    expect(store.getSiblingIds(a1)).toEqual([a1, a2]);
    // The newest reply is active.
    expect(store.getActivePath(convId).at(-1)?.id).toBe(a2);
  });

  it('deleting a message removes its entire subtree and relocates the active leaf', () => {
    const u1 = add('user', 'root');
    const a1 = add('assistant', 'a1', u1);
    const u2 = add('user', 'follow-up', a1);
    const a2 = add('assistant', 'a2', u2); // active leaf here

    // Delete the follow-up turn: u2 + a2 vanish; active leaf falls back to a1.
    const path = store.deleteMessageSubtree(convId, userId, u2)!;
    expect(path.map((m) => m.id)).toEqual([u1, a1]);
    expect(store.getMessageById(u2)).toBeNull();
    expect(store.getMessageById(a2)).toBeNull();
    expect(store.getConversation(convId, userId)?.activeLeafId).toBe(a1);
  });

  it('deleting the whole root subtree empties the conversation', () => {
    const u1 = add('user', 'only');
    add('assistant', 'reply', u1);
    const path = store.deleteMessageSubtree(convId, userId, u1)!;
    expect(path).toEqual([]);
    expect(store.getActivePath(convId)).toEqual([]);
    expect(store.getConversation(convId, userId)?.activeLeafId).toBeNull();
  });

  it('branch operations are owner-scoped', () => {
    const u1 = add('user', 'mine');
    const otherId = store.upsertUser({ provider: 'github', providerId: 'b2', email: null, name: null, avatar: null }).id;
    expect(store.selectBranch(convId, otherId, u1)).toBeNull();
    expect(store.deleteMessageSubtree(convId, otherId, u1)).toBeNull();
    // The message is untouched.
    expect(store.getMessageById(u1)).not.toBeNull();
  });

  it('appendTurn persists a normal turn at the tip, and edit/regenerate as siblings', () => {
    // Normal turn → user + assistant appended at the (empty) root.
    const p1 = store.appendTurn(convId, userId, { userContent: 'q1', assistant: { content: 'a1', tier: 'T3' } })!;
    expect(p1.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(p1[1]!.tier).toBe('T3');
    const u1 = p1[0]!;

    // Follow-up appends under the previous assistant (the active leaf).
    const p2 = store.appendTurn(convId, userId, { userContent: 'q2', assistant: { content: 'a2' } })!;
    expect(p2.map((m) => m.content)).toEqual(['q1', 'a1', 'q2', 'a2']);

    // Edit q1 → a NEW root branch; the original path is no longer active.
    const p3 = store.appendTurn(convId, userId, { userContent: 'q1 edited', assistant: { content: 'a1b' }, editOfMessageId: u1.id })!;
    expect(p3.map((m) => m.content)).toEqual(['q1 edited', 'a1b']);
    expect(store.getSiblingIds(u1.id)).toHaveLength(2); // original + edited roots
    const u1b = p3[0]!;

    // Regenerate under the edited turn → assistant sibling, no new user message.
    const p4 = store.appendTurn(convId, userId, { userContent: 'q1 edited', assistant: { content: 'a1c' }, regenerateFromUserMessageId: u1b.id })!;
    expect(p4.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(p4[0]!.id).toBe(u1b.id);
    expect(store.getSiblingIds(p4[1]!.id)).toHaveLength(2);
  });

  it('appendTurn is owner-scoped', () => {
    const otherId = store.upsertUser({ provider: 'github', providerId: 'b3', email: null, name: null, avatar: null }).id;
    expect(store.appendTurn(convId, otherId, { userContent: 'x', assistant: { content: 'y' } })).toBeNull();
    expect(store.getActivePath(convId)).toEqual([]);
  });

  it('imported transcripts form a single linear branch', () => {
    const convo = store.importConversation(userId, 'Imported', null, [
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'u2' },
    ]);
    const path = store.getActivePath(convo.id);
    expect(path.map((m) => m.content)).toEqual(['u1', 'a1', 'u2']);
    // Each turn is the parent of the next (a valid single path).
    expect(path[0]!.parentId).toBeNull();
    expect(path[1]!.parentId).toBe(path[0]!.id);
    expect(path[2]!.parentId).toBe(path[1]!.id);
  });
});

describe('CloudStore — branching back-fill migration', () => {
  it('upgrades a pre-branching (flat) database into a linear tree', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-migrate-'));
    const dbPath = path.join(dir, 'legacy.db');

    // Seed a legacy database: the messages/conversations schema BEFORE parent_id
    // and active_leaf_id existed, with a flat run of messages.
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, provider TEXT, provider_id TEXT, email TEXT, name TEXT, avatar TEXT, plan TEXT, created_at INTEGER);
      CREATE TABLE conversations (id TEXT PRIMARY KEY, user_id TEXT, title TEXT, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT, role TEXT, content TEXT, created_at INTEGER);
    `);
    legacy.prepare('INSERT INTO users VALUES (?,?,?,?,?,?,?,?)').run('u', 'github', '1', null, null, null, 'free', 1);
    legacy.prepare('INSERT INTO conversations VALUES (?,?,?,?,?)').run('c', 'u', 'Legacy', 1, 1);
    const ins = legacy.prepare('INSERT INTO messages VALUES (?,?,?,?,?)');
    ins.run('m1', 'c', 'user', 'first', 10);
    ins.run('m2', 'c', 'assistant', 'reply', 20);
    ins.run('m3', 'c', 'user', 'again', 30);
    legacy.close();

    // Opening the store runs migrate(), which adds the columns and back-fills.
    const store = new CloudStore(dbPath);
    try {
      const pathMsgs = store.getActivePath('c');
      expect(pathMsgs.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
      // The flat run is now a linear chain, and the last message is the active leaf.
      expect(pathMsgs[0]!.parentId).toBeNull();
      expect(pathMsgs[1]!.parentId).toBe('m1');
      expect(pathMsgs[2]!.parentId).toBe('m2');
      expect(store.getConversation('c', 'u')?.activeLeafId).toBe('m3');
    } finally {
      store.close();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('CloudStore — native auth flow artifacts (real SQLite)', () => {
  let dir: string;
  let store: CloudStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-authflow-'));
    store = new CloudStore(path.join(dir, 'test.db'));
  });
  afterEach(async () => {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('round-trips an artifact and survives reopening the database', () => {
    store.saveAuthFlow('code', 'k1', '{"userId":"u1"}', Date.now() + 60_000);
    store.close();
    // A new process against the same file — the redeploy case.
    store = new CloudStore(path.join(dir, 'test.db'));
    expect(store.takeAuthFlow('code', 'k1')).toBe('{"userId":"u1"}');
  });

  it('take is single-use', () => {
    store.saveAuthFlow('code', 'k2', 'payload', Date.now() + 60_000);
    expect(store.takeAuthFlow('code', 'k2')).toBe('payload');
    expect(store.takeAuthFlow('code', 'k2')).toBeNull();
  });

  it('refuses an expired artifact and still removes it', () => {
    store.saveAuthFlow('code', 'k3', 'stale', Date.now() - 1);
    expect(store.takeAuthFlow('code', 'k3')).toBeNull();
    expect(store.takeAuthFlow('code', 'k3')).toBeNull();
  });

  it('keeps the two kinds in separate namespaces', () => {
    store.saveAuthFlow('code', 'same', 'from-code', Date.now() + 60_000);
    store.saveAuthFlow('pending', 'same', 'from-pending', Date.now() + 60_000);
    expect(store.takeAuthFlow('pending', 'same')).toBe('from-pending');
    // Taking one kind leaves the other intact.
    expect(store.takeAuthFlow('code', 'same')).toBe('from-code');
  });

  it('sweeps only what has expired', () => {
    store.saveAuthFlow('code', 'old', 'x', Date.now() - 1000);
    store.saveAuthFlow('code', 'new', 'y', Date.now() + 60_000);
    store.sweepAuthFlows(Date.now());
    expect(store.takeAuthFlow('code', 'old')).toBeNull();
    expect(store.takeAuthFlow('code', 'new')).toBe('y');
  });
});

// ── Message feedback + memory durability ──────

describe('CloudStore — message feedback', () => {
  let dir: string;
  let store: CloudStore;
  let userId: string;
  let otherId: string;
  let messageId: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-fb-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    userId = store.upsertUser({ provider: 'github', providerId: 'u1', email: null, name: null, avatar: null }).id;
    otherId = store.upsertUser({ provider: 'github', providerId: 'u2', email: null, name: null, avatar: null }).id;
    const convo = store.createConversation(userId, 'c');
    messageId = store.addMessage({
      conversationId: convo.id, role: 'assistant', content: 'hi',
      model: 'gemini-2.0-flash', tier: 'T3',
    }).id;
  });

  afterEach(async () => {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('records a verdict and reads it back for the conversation', () => {
    expect(store.setMessageFeedback(userId, messageId, 'good')).toBe(true);
    const convoId = store.listConversations(userId)[0]!.id;
    expect(store.listConversationFeedback(userId, convoId)[messageId]).toBe('good');
  });

  it('replaces rather than stacks when the user changes their mind', () => {
    // Thumbs-down after thumbs-up is a correction, not a second data point —
    // otherwise one indecisive click pair would double-count in the totals.
    store.setMessageFeedback(userId, messageId, 'good');
    store.setMessageFeedback(userId, messageId, 'bad');
    const totals = store.modelFeedbackTotals(userId);
    expect(totals).toEqual([{ model: 'gemini-2.0-flash', good: 0, bad: 1 }]);
  });

  it('captures the model that earned the rating, since routing changes later', () => {
    store.setMessageFeedback(userId, messageId, 'bad');
    expect(store.modelFeedbackTotals(userId)[0]!.model).toBe('gemini-2.0-flash');
  });

  it('refuses a vote on another tenant\'s message', () => {
    // Must be indistinguishable from "no such message" so this can't be used
    // to probe for valid ids.
    expect(store.setMessageFeedback(otherId, messageId, 'good')).toBe(false);
    expect(store.setMessageFeedback(otherId, 'no-such-id', 'good')).toBe(false);
  });

  it('withdraws a verdict without touching anyone else\'s', () => {
    store.setMessageFeedback(userId, messageId, 'good');
    expect(store.clearMessageFeedback(otherId, messageId)).toBe(false);
    expect(store.clearMessageFeedback(userId, messageId)).toBe(true);
    expect(store.modelFeedbackTotals(userId)).toEqual([]);
  });
});

describe('CloudStore — memory durability', () => {
  let dir: string;
  let store: CloudStore;
  let userId: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-mem-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    userId = store.upsertUser({ provider: 'github', providerId: 'u1', email: null, name: null, avatar: null }).id;
  });

  afterEach(async () => {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('defaults a new memory to permanent', () => {
    expect(store.addMemory(userId, 'Prefers TypeScript').durability).toBe('permanent');
  });

  it('round-trips a volatile memory', () => {
    const m = store.addMemory(userId, 'Migrating billing this sprint', null, 'volatile');
    expect(m.durability).toBe('volatile');
    expect(store.listMemories(userId)[0]!.durability).toBe('volatile');
  });

  it('lets a fact be re-typed as it settles or goes stale', () => {
    const m = store.addMemory(userId, 'Working on auth', null, 'volatile');
    expect(store.updateMemory(m.id, userId, 'Owns auth', null, 'permanent')!.durability).toBe('permanent');
  });

  it('reads a pre-migration row (NULL durability) as permanent', () => {
    // Existing memories were typed by hand by someone who did not expect them
    // to expire — dropping them from the prompt would be silent data loss.
    const m = store.addMemory(userId, 'Old fact');
    const raw = new Database(path.join(dir, 'cloud.db'));
    raw.prepare('UPDATE memories SET durability = NULL WHERE id = ?').run(m.id);
    raw.close();
    expect(store.listMemories(userId)[0]!.durability).toBe('permanent');
  });
});

// ── Pending media (generated but unsaved) ─────

describe('CloudStore — pending media', () => {
  let dir: string;
  let store: CloudStore;
  let userId: string;
  let otherId: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-pending-media-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    userId = store.upsertUser({ provider: 'dev', providerId: 'owner', email: null, name: null, avatar: null }).id;
    otherId = store.upsertUser({ provider: 'dev', providerId: 'other', email: null, name: null, avatar: null }).id;
  });
  afterEach(async () => {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const park = (owner: string, size = 1000, expiresInMs = 60_000) => store.addPendingMedia({
    userId: owner, conversationId: null, name: 'cascade.png', mime: 'image/png',
    size, expiresAt: Date.now() + expiresInMs,
  });

  it('is invisible to the storage quota — that is the whole point', () => {
    park(userId, 5000);
    expect(store.sumUserFileBytes(userId)).toBe(0);
    expect(store.listFiles(userId)).toHaveLength(0);
    // Tracked, just on its own (self-expiring) budget.
    expect(store.sumUserPendingMediaBytes(userId)).toBe(5000);
  });

  it('hides expired rows from reads and from the pending budget', () => {
    park(userId, 700, -1);
    const live = park(userId, 300);
    expect(store.listPendingMedia(userId).map((m) => m.id)).toEqual([live.id]);
    expect(store.sumUserPendingMediaBytes(userId)).toBe(300);
    expect(store.listExpiredPendingMedia(Date.now())).toHaveLength(1);
  });

  it('is owner-scoped on read, promote and delete', () => {
    const mine = park(userId);
    expect(store.getPendingMedia(mine.id, otherId)).toBeNull();
    expect(store.promotePendingMedia(mine.id, otherId)).toBeNull();
    expect(store.deletePendingMedia(mine.id, otherId)).toBe(false);
    // …and none of that disturbed the real owner's asset.
    expect(store.getPendingMedia(mine.id, userId)).not.toBeNull();
  });

  it('promotion keeps the id, charges the quota, and is single-use', () => {
    const media = park(userId, 2048);

    const file = store.promotePendingMedia(media.id, userId);

    // Same id: the model already wrote ![alt](/api/files/<id>) into a message
    // that is now permanent — a new id would break that image on the next sweep.
    expect(file?.id).toBe(media.id);
    expect(file?.name).toBe('cascade.png');
    expect(store.sumUserFileBytes(userId)).toBe(2048);
    // It stops being pending, so it can't be saved (or charged) twice.
    expect(store.getPendingMedia(media.id, userId)).toBeNull();
    expect(store.promotePendingMedia(media.id, userId)).toBeNull();
    expect(store.sumUserFileBytes(userId)).toBe(2048);
    expect(store.sumUserPendingMediaBytes(userId)).toBe(0);
  });

  it('refuses to promote something already expired', () => {
    const stale = park(userId, 100, -1);
    expect(store.promotePendingMedia(stale.id, userId)).toBeNull();
    expect(store.sumUserFileBytes(userId)).toBe(0);
  });
});

// `documentBytes` bounds one upload; nothing bounded what a tenant accumulates
// once ingestion stopped cutting every document at 200,000 characters. These
// are the two primitives the ceiling and its sweep are built on.
describe('CloudStore — stored document text', () => {
  let dir: string;
  let store: CloudStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-att-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
  });
  afterEach(async () => {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const user = (id: string) =>
    store.upsertUser({ provider: 'github', providerId: id, email: null, name: null, avatar: null });
  const doc = (userId: string, text: string | null) => store.addAttachment({
    userId, messageId: null, kind: 'document', mime: 'text/plain',
    path: `/tmp/${Math.random()}`, filename: 'a.txt', extractedText: text,
  });

  it('sums a user\u2019s extracted text and nobody else\u2019s', () => {
    const alice = user('alice');
    const bob = user('bob');
    doc(alice.id, 'x'.repeat(100));
    doc(alice.id, 'y'.repeat(250));
    doc(bob.id, 'z'.repeat(9_000));
    expect(store.totalAttachmentChars(alice.id), 'only her own rows').toBe(350);
    expect(store.totalAttachmentChars(bob.id)).toBe(9_000);
  });

  it('counts an image attachment as nothing rather than as null', () => {
    // Images store no text, so `char_count` is NULL — a SUM that did not
    // coalesce would return null and break every comparison against it.
    const alice = user('alice');
    doc(alice.id, null);
    expect(store.totalAttachmentChars(alice.id)).toBe(0);
  });

  it('starts a user with nothing stored', () => {
    expect(store.totalAttachmentChars(user('alice').id)).toBe(0);
  });

  // An upload starts with message_id NULL and is linked when a run uses it.
  // A row still NULL long afterwards is one nothing else will ever remove:
  // conversation deletion cascades from `messages`, and an orphan has none.
  it('finds uploads never attached to a message, and only those', () => {
    const alice = user('alice');
    const orphan = doc(alice.id, 'x'.repeat(10));
    const attached = doc(alice.id, 'y'.repeat(10));
    const convo = store.createConversation(alice.id, 'c');
    const msg = store.addMessage({ conversationId: convo.id, role: 'user', content: 'hi' });
    store.linkAttachmentToMessage(attached.id, alice.id, msg.id);

    const expired = store.listExpiredOrphanUploads(Date.now() + 1_000).map((a) => a.id);
    expect(expired, 'the orphan is swept').toContain(orphan.id);
    expect(expired, 'the attached one never is, however old').not.toContain(attached.id);
  });

  it('leaves an orphan alone until it is past the cutoff', () => {
    const alice = user('alice');
    const orphan = doc(alice.id, 'x'.repeat(10));
    expect(store.listExpiredOrphanUploads(orphan.createdAt - 1), 'not yet').toEqual([]);
  });

  it('deletes a swept row and stops counting its text', () => {
    const alice = user('alice');
    const orphan = doc(alice.id, 'x'.repeat(500));
    expect(store.totalAttachmentChars(alice.id)).toBe(500);
    store.deleteAttachmentById(orphan.id);
    expect(store.getOwnedAttachment(orphan.id, alice.id), 'the row is gone').toBeNull();
    expect(store.totalAttachmentChars(alice.id), 'and its text no longer counts').toBe(0);
  });
});

describe('CloudStore — browser sessions on a database from before they were counted', () => {
  let dir: string;
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('adds the column on boot and keeps the runs already counted', async () => {
    // Every deployed database predates the column, and `usage` has a row per
    // user per day that must survive: the runs counted today are still today's.
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-db-browser-'));
    const file = path.join(dir, 'cloud.db');
    const first = new CloudStore(file);
    const user = first.upsertUser({ provider: 'dev', providerId: 'old', email: null, name: null, avatar: null });
    first.close();

    const raw = new Database(file);
    raw.exec('ALTER TABLE usage DROP COLUMN browser_sessions');
    raw.prepare('INSERT INTO usage (user_id, date, runs) VALUES (?, ?, 3)').run(user.id, '2026-09-23');
    raw.close();

    const store = new CloudStore(file);
    try {
      expect(store.getUsage(user.id, '2026-09-23')).toBe(3);
      expect(store.getBrowserSessions(user.id, '2026-09-23')).toBe(0);
      expect(store.incrementBrowserSessions(user.id, '2026-09-23')).toBe(1);
      expect(store.getUsage(user.id, '2026-09-23'), 'the runs row was updated, not replaced').toBe(3);
    } finally {
      store.close();
    }
  });
});

describe('CloudStore — claiming a browser session', () => {
  let dir: string;
  let store: CloudStore;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-db-claim-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
  });
  afterEach(async () => { store.close(); await fs.rm(dir, { recursive: true, force: true }); });

  it('claims only while the count is under the limit — the check and the count are one statement', () => {
    const user = store.upsertUser({ provider: 'dev', providerId: 'claimer', email: null, name: null, avatar: null });
    expect(store.takeBrowserSession(user.id, '2026-09-23', 2)).toBe(true);
    expect(store.takeBrowserSession(user.id, '2026-09-23', 2)).toBe(true);
    expect(store.takeBrowserSession(user.id, '2026-09-23', 2), 'the third is refused').toBe(false);
    expect(store.getBrowserSessions(user.id, '2026-09-23')).toBe(2);
  });

  it('claims against a day that has no row yet, and leaves its runs at zero', () => {
    const user = store.upsertUser({ provider: 'dev', providerId: 'fresh', email: null, name: null, avatar: null });
    expect(store.takeBrowserSession(user.id, '2026-09-23', 5)).toBe(true);
    expect(store.getUsage(user.id, '2026-09-23')).toBe(0);
  });

  it('never gives back below zero', () => {
    const user = store.upsertUser({ provider: 'dev', providerId: 'refund', email: null, name: null, avatar: null });
    store.takeBrowserSession(user.id, '2026-09-23', 5);
    store.giveBackBrowserSession(user.id, '2026-09-23');
    store.giveBackBrowserSession(user.id, '2026-09-23');
    expect(store.getBrowserSessions(user.id, '2026-09-23')).toBe(0);
  });
});
