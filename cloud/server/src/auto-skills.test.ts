// The "Automatic skill" of the hosted site: what a run may choose from, and what is told of its choice.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Socket } from 'socket.io';
import { CloudStore } from './db.js';
import type { CloudEnv } from './env.js';
import { FILE_DELIVERY_GUIDANCE, parseChatRunPayload, runChatTurn } from './runs.js';
import { AUTO_SKILL, SKILLS } from './skills.js';
import { startStubOpenAIServer, type StubOpenAIServer } from './test-support/stub-openai-server.js';

describe('a run that chooses skills by itself', () => {
  let dir: string;
  let store: CloudStore;
  let stub: StubOpenAIServer;
  let userId: string;
  let answer: (last: string) => string;
  /** The names of the skills that the small model says fit. */
  let fits: string[];
  /** What a page that follows the run has of its answer. */
  let shown: string;
  const DECISION = 'Which of the skills does this request call for?';
  const pass = '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":""}';
  const piece = (id: string, skill?: string) => ({ subtaskId: id, subtaskTitle: `Do ${id}`, description: `Do ${id}`, expectedOutput: 'x', constraints: [], peerT3Ids: [], dependsOn: [], ...(skill ? { skill } : {}) });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-auto-skills-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    userId = store.upsertUser({ provider: 'dev', providerId: 'tester', email: null, name: 'Tester', avatar: null }).id;
    fits = [];
    const decide = () => JSON.stringify({ skills: fits.map((name) => new RegExp(`- (k\\d+): ${name}`).exec(stub.bodies.at(-1)!)?.[1]) });
    stub = await startStubOpenAIServer({ answer: (last) => (last.startsWith('Self-test') ? pass : last.startsWith(DECISION) ? decide() : answer(last)) });
    shown = '';
  });
  afterEach(async () => { store.close(); await stub.close(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

  const run = async (more: object, accountContext = true) => {
    const env = { PORT: 0, SESSION_SECRET: 'x'.repeat(20), DATA_DIR: dir, WEB_ORIGIN: 'http://localhost:5173', OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787', CLOUD_DEV_BYPASS: false, MAX_COST_PER_RUN_USD: 1 } as CloudEnv;
    const statuses: Array<{ label?: string; skill?: string }> = [];
    const payload = parseChatRunPayload({ prompt: 'Compare our three suppliers and write the weekly numbers up', webSearch: false, forceTier: 'T2', providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'k', model: 'stub-model' }], ...more });
    const result = await runChatTurn(payload, { env, store, userId, accountContext, socket: { id: 's', connected: true, emit: (event: string, e: object) => { if (event === 'tier:status') statuses.push(e); if (event === 'stream:token' && (e as { primary?: boolean }).primary) shown += (e as { text: string }).text; return true; }, on: () => {}, off: () => {} } as unknown as Socket });
    return { result, statuses, decision: stub.bodies.find((b) => b.includes(DECISION)), split: stub.bodies.find((b) => b.includes('Decompose this section'))!, work: (id: string) => stub.bodies.find((b) => b.includes('Execute the following subtask') && b.includes(`Do ${id}`) && !b.includes('Decompose this section'))! };
  };

  it('offers the person\'s own, the most used first, and the built-in ones', async () => {
    const rare = store.createUserSkill(userId, { name: 'Haiku', description: 'Verse in three lines', systemPrompt: 'OWN-HAIKU' });
    const often = store.createUserSkill(userId, { name: 'Weekly numbers', description: 'How the weekly numbers are written up', systemPrompt: 'OWN-WEEKLY' });
    store.incrementSkillUsage(often.id, userId);
    fits = ['Weekly numbers'];
    answer = (last) => (last.startsWith('Decompose') ? JSON.stringify([piece('one', /- (k\d+): Weekly numbers/.exec(last)?.[1]), piece('two')]) : 'Done.');
    const { result, statuses, decision, split, work } = await run({ skillId: AUTO_SKILL });
    expect(decision).toMatch(/- k1: Weekly numbers.*- k2: Haiku.*Research analyst/);
    // Neither of those that are no skill.
    expect(decision).not.toMatch(/General assistant|Automatic skill/);
    expect(decision).not.toMatch(/OWN-|rigorous research analyst/);
    // Whoever divides the work sees the one that fits, and no others.
    expect(split).toContain('Weekly numbers');
    expect(split).not.toMatch(/Haiku|Research analyst|OWN-/);
    expect(work('one')).toContain('OWN-WEEKLY');
    expect(work('two')).not.toContain('OWN-');
    // Counted for what was used, and only that.
    expect(store.getUserSkill(often.id, userId)!.usageCount).toBe(2);
    expect(store.getUserSkill(rare.id, userId)!.usageCount).toBe(0);
    // Shown live, and kept with the answer.
    expect(statuses.find((s) => s.label === 'Do one')?.skill).toBe('Weekly numbers');
    const why = JSON.parse(store.getMessages(result.conversationId).at(-1)!.why!) as { trace: Array<{ label?: string; skill?: string }> };
    expect(why.trace.find((n) => n.label === 'Do one')?.skill).toBe('Weekly numbers');
    expect(why.trace.find((n) => n.label === 'Do two')).not.toHaveProperty('skill');
    // The chat stays on it.
    expect(store.getConversation(result.conversationId, userId)!.skillId).toBe(AUTO_SKILL);
  });

  it('tells whoever follows a skill that asks for a file how one is handed over', async () => {
    store.createUserSkill(userId, { name: 'Weekly numbers', description: 'How the weekly numbers are written up', systemPrompt: 'OWN-WEEKLY: always as an Excel spreadsheet.' });
    fits = ['Weekly numbers'];
    answer = (last) => (last.startsWith('Decompose') ? JSON.stringify([piece('one', 'weekly numbers'), piece('two')]) : 'Done.');
    const { split, work } = await run({ skillId: AUTO_SKILL });
    const guidance = FILE_DELIVERY_GUIDANCE.slice(0, 60);
    expect(split).not.toContain(guidance);
    expect(work('one')).toContain(guidance);
    expect(work('two')).not.toContain(guidance);
  });

  it('follows one in a short answer, too, and shows nothing of how it was chosen', async () => {
    const own = store.createUserSkill(userId, { name: 'Biology teacher', description: 'Teaches biology to children', systemPrompt: 'OWN-BIOLOGY' });
    fits = ['Biology teacher'];
    answer = () => (stub.bodies.at(-1)!.includes('OWN-BIOLOGY') ? 'Plants eat light.' : 'Without it.');
    const { result, statuses } = await run({ prompt: 'What is photosynthesis?', forceTier: 'auto', skillId: AUTO_SKILL });
    expect(result.output).toBe('Plants eat light.');
    expect(shown).toBe('Plants eat light.');
    expect(stub.bodies).toHaveLength(2);
    expect(statuses.at(-1)?.skill).toBe('Biology teacher');
    expect(store.getUserSkill(own.id, userId)!.usageCount).toBe(1);
  });

  it('offers none unless it was chosen, and none of the person\'s to an outside app', async () => {
    store.createUserSkill(userId, { name: 'Weekly numbers', description: 'x', systemPrompt: 'OWN-WEEKLY' });
    answer = (last) => (last.startsWith('Decompose') ? JSON.stringify([piece('one')]) : 'Done.');
    expect((await run({})).decision).toBeUndefined();
    expect(stub.bodies.join()).not.toContain('Weekly numbers');
    stub.bodies.length = 0;
    expect((await run({ skillId: AUTO_SKILL }, false)).decision).toContain('Research analyst');
    expect(stub.bodies.join()).not.toContain('Weekly numbers');
  });

  it('is one of the skills to pick from, and has no instructions itself', () => {
    expect(SKILLS.find((s) => s.id === AUTO_SKILL)).toMatchObject({ name: 'Automatic skill', systemPrompt: '' });
  });
});
