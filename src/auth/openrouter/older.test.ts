import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applySyncBundle, gatherSyncBundle } from '../../cloud/keysync.js';
import { ConfigManager } from '../../config/index.js';
import { projectStateDir } from '../../config/project-state.js';
import { validateConfig } from '../../config/validate.js';
import { openRouterForOlder, openRouterFromOlder } from './older.js';

const OLD = { type: 'openai-compatible', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'or' };
const NEW = { type: 'openrouter', apiKey: 'or' };
const GROQ = { type: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'gq' };

describe('OpenRouter in the form older versions know', () => {
  it('goes there and back, with the models that are pinned to it', () => {
    const mine = { providers: [NEW, { type: 'openai', apiKey: 'sk' }], models: { t1: 'openrouter:z-ai/glm-5.3:free', t2: 'openai:gpt-6-luna', t3: 'auto' } };
    const older = openRouterForOlder(mine);
    expect(older).toEqual({ providers: [{ type: 'openai', apiKey: 'sk' }, OLD], models: { t1: 'openai-compatible:z-ai/glm-5.3:free', t2: 'openai:gpt-6-luna', t3: 'auto' } });
    expect(openRouterFromOlder(older)).toEqual({ ...mine, providers: [mine.providers[1], NEW] });
  });

  it("stays behind another endpoint, which keeps the models pinned to it", () => {
    const mine = { providers: [NEW, GROQ], models: { t1: 'openrouter:z-ai/glm-5.3:free', t3: 'openai-compatible:llama-4' } };
    const older = openRouterForOlder(mine);
    expect(older.providers).toEqual([GROQ, OLD]);
    expect(openRouterFromOlder(older)).toEqual({ ...mine, providers: [GROQ, NEW] });
  });

  it('is recognized where somebody set it up as an endpoint, under any name', () => {
    expect(validateConfig({ providers: [{ ...OLD, label: 'My router', baseUrl: 'https://openrouter.ai/api/v1/' }], models: { t1: 'openai-compatible:anthropic/claude-opus-5.5' } })).toMatchObject({
      providers: [{ type: 'openrouter', label: 'My router', apiKey: 'or' }], models: { t1: 'openrouter:anthropic/claude-opus-5.5' },
    });
  });

  it('leaves everything else as it is', () => {
    for (const other of [null, 'text', {}, { providers: 'none' }, { providers: [GROQ, { type: 'openai-compatible', baseUrl: 'https://openrouter.ai.evil.example/v1' }, { type: 'openai-compatible', baseUrl: 'not an address' }, null, 7] }]) {
      expect(openRouterFromOlder(other)).toBe(other);
    }
    // A second account there stays the endpoint it was: a provider is there once.
    expect(openRouterFromOlder({ providers: [NEW, { ...OLD, apiKey: 'two' }] }).providers).toEqual([NEW, { ...OLD, apiKey: 'two' }]);
  });

  it('travels through account sync to an older version and to this one', () => {
    const bundle = gatherSyncBundle(validateConfig({ providers: [NEW] }));
    expect(bundle.providers).toEqual([OLD]);
    const here = applySyncBundle(structuredClone(bundle), validateConfig({ providers: [{ type: 'openrouter', apiKey: 'before' }, GROQ] }));
    expect(here.providers.map((p) => [p.type, p.apiKey]).sort()).toEqual([['openai-compatible', 'gq'], ['openrouter', 'or']]);
  });
});

describe('what is on disk', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openrouter-older-')); vi.stubEnv('CASCADE_GLOBAL_DIR', path.join(dir, 'global')); });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('names no provider that an older version would refuse, and is read as it was', async () => {
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    const cm = new ConfigManager(work);
    await cm.load();
    await cm.updateConfig({ providers: [NEW, GROQ] as never });
    const files = [path.join(dir, 'global', 'credentials.json'), path.join(projectStateDir(work), 'config.json')].map((file) => fs.readFileSync(file, 'utf8'));
    for (const text of files) expect(text).not.toContain('"openrouter"');
    expect(JSON.parse(files[0]!).providers).toEqual([GROQ, OLD]);
    const again = new ConfigManager(work);
    await again.load();
    expect(again.getConfig().providers.filter((p) => p.type !== 'ollama').map((p) => [p.type, p.apiKey]).sort()).toEqual([['openai-compatible', 'gq'], ['openrouter', 'or']]);
    await again.updateConfig({ autoBias: 'cost' });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'global', 'credentials.json'), 'utf8')).providers).toEqual([GROQ, OLD]);
  });
});
