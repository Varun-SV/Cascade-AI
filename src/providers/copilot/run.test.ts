// Whole runs with nothing but a Copilot plan, down to a stand-in for GitHub's kit that lies where the
// real one would, and is loaded as the real one is.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withPlans } from '../../config/index.js';
import { validateConfig } from '../../config/validate.js';
import { Cascade } from '../../core/cascade.js';
import type { CascadeConfig } from '../../types.js';
import { copilotHost } from './host.js';
import { copilotKitDir } from './kit.js';

/** Reads what to say from `script.json`, and writes down what it is asked. It is loaded once for all tests, so the folder is looked up each time. */
const KIT = `
import fs from 'node:fs';
const here = () => process.env.COPILOT_STAND_IN + '/';
const script = () => JSON.parse(fs.readFileSync(here() + 'script.json', 'utf8'));
const note = (what) => fs.appendFileSync(here() + 'asked.jsonl', JSON.stringify(what) + '\\n');
export const RuntimeConnection = { forSpawnedStdio: (o) => o };
export class CopilotClient {
  async start() { await new Promise((r) => setTimeout(r, script().startMs ?? 0)); }
  async stop() {} async forceStop() {} async ping() {} async deleteSession() {}
  rpc = { models: { list: async () => { if (script().listFails) throw new Error(script().listFails); return { models: script().models }; } }, account: { getQuota: async () => ({ quotaSnapshots: {} }) } };
  async createSession(options) {
    if (script().refuses) throw new Error(script().refuses);
    const handlers = new Set();
    const emit = (type, data = {}) => { for (const h of handlers) h({ type, data }); };
    return {
      sessionId: 's', on: (h) => { handlers.add(h); return () => handlers.delete(h); }, abort: async () => {}, disconnect: async () => {},
      send: async ({ prompt }) => {
        note({ model: options.model, prompt, effort: options.inference?.reasoningEffort ?? null });
        queueMicrotask(() => {
          if (script().refusesTurn) return emit('session.error', { errorType: 'query', message: script().refusesTurn });
          emit('assistant.turn_start'); emit('assistant.message_delta', { deltaContent: 'Hello ' }); emit('assistant.message_delta', { deltaContent: 'there.' });
          emit('assistant.usage', { model: script().answers ?? options.model, inputTokens: 10, outputTokens: 3, finishReason: 'stop' });
          emit('assistant.message', { messageId: 'm', content: 'Hello there.', toolRequests: [] }); emit('assistant.turn_end'); emit('session.idle');
        });
      },
      rpc: { history: { importConversation: async () => {} }, tools: { handlePendingToolCall: async () => {} } },
    };
  }
}
`;

let dir: string;
let kit: string;
const script = (what: Record<string, unknown>): void => fs.writeFileSync(path.join(kit, 'script.json'), JSON.stringify(what));
const asked = (): Array<{ model: string; prompt: string; effort: string | null }> => (fs.existsSync(path.join(kit, 'asked.jsonl')) ? fs.readFileSync(path.join(kit, 'asked.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as never) : []);
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-run-'));
  vi.stubEnv('CASCADE_GLOBAL_DIR', dir);
  vi.stubGlobal('fetch', async () => { throw new Error('no network in this test'); });
  kit = path.join(copilotKitDir(dir), 'node_modules/@microsoft/copilot-sdk/dist');
  fs.mkdirSync(kit, { recursive: true });
  vi.stubEnv('COPILOT_STAND_IN', kit);
  fs.writeFileSync(path.join(kit, 'index.js'), KIT);
  fs.writeFileSync(path.join(kit, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(copilotKitDir(dir), 'complete'), 'now');
  fs.writeFileSync(path.join(dir, 'copilot-account.json'), JSON.stringify({ id: 'a', login: 'octo', clientId: 'Iv1', savedAt: 'now', accessToken: 'ghu_1', expiresAt: null }));
});
afterEach(async () => { await copilotHost().stop(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

async function say(prompt: string, how: { fastAnswer?: boolean } = { fastAnswer: true }) {
  const cascade = new Cascade(validateConfig({ providers: withPlans([], dir) }) as CascadeConfig, dir);
  const result = await cascade.run({ prompt, workspacePath: dir, ...how });
  return { result, why: cascade.getDecisionLog().map((entry) => JSON.stringify(entry)).join('\n') };
}

describe('a run on nothing but a Copilot plan', () => {
  it.each([['an empty list, as it does', []], ['its own choice', [{ id: 'auto', name: 'Auto' }]]])('works on a free plan, for which GitHub gives %s, and says which model it was', async (_what, models) => {
    script({ models, answers: 'gpt-5.6-mini' });
    const { result, why } = await say('Hi');
    expect(result.output).toBe('Hello there.');
    expect(result.usage.estimatedCostUsd).toBe(0);
    expect(asked()).toEqual([{ model: 'auto', prompt: 'Hi', effort: null }]);
    expect(why).toMatch(/copilot:auto → gpt-5\.6-mini, chosen by GitHub/);
  });

  it('spends one request on a simple question, as a free plan has few', async () => {
    script({ models: [], answers: 'gpt-5.6-mini' });
    expect((await say('Hi', {})).result.output).toBe('Hello there.');
    expect(asked()).toHaveLength(1);
  });

  it('chooses itself where the plan lets it', async () => {
    script({ models: [{ id: 'auto', name: 'Auto' }, { id: 'fusion' }, { id: 'claude-x', name: 'Claude X' }, { id: 'gone', policy: { state: 'disabled' } }] });
    const { why } = await say('Hi');
    expect(asked().map((one) => one.model)).toEqual(['claude-x']);
    expect(why).not.toMatch(/chosen by GitHub/);
  });

  it('waits for a runtime that takes its time to start', async () => {
    script({ models: [{ id: 'auto' }], startMs: 4_300 });
    expect((await say('Hi')).result.output).toBe('Hello there.');
  }, 15_000);

  it.each([
    [{ listFails: 'HTTP 503 from api.githubcopilot.com' }, /HTTP 503 from api\.githubcopilot\.com/],
    [{ models: [], refuses: 'No models are available, please check your Copilot policies and subscription.' }, /gives this account no model to use in other apps.*No models are available, please check your Copilot policies/],
    [{ models: [], refusesTurn: 'Execution failed: model resolution leaf failed: Auto is unavailable for this account; choose a concrete model' }, /gives this account no model to use in other apps.*Auto is unavailable for this account/],
    [{ models: [{ id: 'claude-x', policy: { state: 'disabled' } }] }, /None of the models that GitHub offers .*\(claude-x\)/],
    [{ models: [{ id: 'fusion' }, { id: 'auto', policy: { state: 'disabled' } }] }, /None of the models that GitHub offers .*\(fusion, auto\)/],
  ])('says why there is no model, and asks for no API key (%j)', async (what, words) => {
    script(what);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failed = await say('Hi').then(() => '', (e: Error) => e.message);
    expect(failed).toMatch(words);
    expect(failed).not.toMatch(/API key/);
  });
});
