import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applySyncBundle, gatherSyncBundle } from '../../cloud/keysync.js';
import { loadGlobalCredentials, saveGlobalCredentials } from '../../config/global-credentials.js';
import { ConfigManager } from '../../config/index.js';
import { projectStateDir } from '../../config/project-state.js';
import { validateConfig } from '../../config/validate.js';
import { openRouterBundleForOlder, openRouterFromOlder, openRouterSettingsForOlder } from './older.js';

const OLD = { type: 'openai-compatible', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'or' };
const NEW = { type: 'openrouter', apiKey: 'or' };
const GROQ = { type: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'gq' };

describe('OpenRouter in the form older versions know', () => {
  it('is an endpoint in a synced bundle, with the models that are pinned to it', () => {
    const mine = { providers: [NEW, { type: 'openai', apiKey: 'sk' }], models: { t1: 'openrouter:z-ai/glm-5.3:free', t2: 'openai:gpt-6-luna', t3: 'auto' } };
    const older = openRouterBundleForOlder(mine);
    expect(older).toEqual({ providers: [{ type: 'openai', apiKey: 'sk' }, OLD], models: { t1: 'openai-compatible:z-ai/glm-5.3:free', t2: 'openai:gpt-6-luna', t3: 'auto' } });
    expect(openRouterFromOlder(older)).toEqual({ ...mine, providers: [mine.providers[1], NEW] });
  });

  it('is kept apart in a synced bundle where there is another endpoint, which keeps the models pinned to it', () => {
    const mine = { providers: [NEW, GROQ], models: { t1: 'openrouter:z-ai/glm-5.3:free', t3: 'openai-compatible:llama-4' } };
    const older = openRouterBundleForOlder(mine);
    expect(older).toEqual({ providers: [GROQ], models: mine.models, openRouter: [NEW] });
    expect(openRouterFromOlder(older)).toEqual({ ...mine, providers: [GROQ, NEW] });
  });

  it("has no row in a project's settings, only its pins, which are known again", () => {
    const pins = { t1: 'openrouter:z-ai/glm-5.3:free', t3: 'auto' };
    const alone = openRouterSettingsForOlder({ providers: [{ type: 'openrouter' }], models: pins });
    expect(alone).toEqual({ providers: [], models: { t1: 'openai-compatible:z-ai/glm-5.3:free', t3: 'auto' }, openRouterPins: true });
    // Also when another endpoint has been added since, from another project.
    expect(openRouterFromOlder(alone)).toEqual({ providers: [], models: pins });
    const beside = openRouterSettingsForOlder({ providers: [{ type: 'openrouter' }, GROQ], models: pins });
    expect(beside).toEqual({ providers: [GROQ], models: pins });
    expect(openRouterFromOlder(beside)).toBe(beside);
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
    const at = (name: string) => path.join(dir, 'global', name);
    const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as { providers: unknown[] };
    const project = path.join(projectStateDir(work), 'config.json');
    for (const file of [at('credentials.json'), project]) expect(fs.readFileSync(file, 'utf8')).not.toMatch(/openrouter/i);
    expect(read(at('credentials.json')).providers).toEqual([GROQ]);
    expect(read(at('credentials-openrouter.json')).providers).toEqual([NEW]);
    expect(fs.statSync(at('credentials-openrouter.json')).mode & 0o777).toBe(0o600);
    const again = new ConfigManager(work);
    await again.load();
    expect(again.getConfig().providers.filter((p) => p.type !== 'ollama').map((p) => [p.type, p.apiKey]).sort()).toEqual([['openai-compatible', 'gq'], ['openrouter', 'or']]);
    // Without the other endpoint there is nothing to mix it up with, and older versions can use it.
    await again.updateConfig({ providers: [NEW] as never });
    expect(read(at('credentials.json')).providers).toEqual([OLD]);
    expect(fs.existsSync(at('credentials-openrouter.json'))).toBe(false);
    // And gone is gone.
    await again.updateConfig({ providers: [GROQ, NEW] as never });
    await again.updateConfig({ providers: [GROQ] as never });
    const last = new ConfigManager(work);
    await last.load();
    expect(last.getConfig().providers.filter((p) => p.type !== 'ollama').map((p) => p.type)).toEqual(['openai-compatible']);
    expect(fs.existsSync(at('credentials-openrouter.json'))).toBe(false);
  });

  it('keeps the key apart that an older version cannot see, and takes the one it saved since', async () => {
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    const cm = new ConfigManager(work);
    await cm.load();
    await cm.updateConfig({ providers: [NEW, GROQ] as never });
    const providers = async () => { const now = new ConfigManager(work); await now.load(); return now.getConfig().providers.filter((p) => p.type !== 'ollama').map((p) => [p.type, p.apiKey]).sort(); };
    // 1.4 writes the list it has, which is Groq's alone; and then somebody replaces Groq there.
    fs.writeFileSync(path.join(dir, 'global', 'credentials.json'), JSON.stringify({ version: 1, providers: [GROQ] }));
    expect(await providers()).toEqual([['openai-compatible', 'gq'], ['openrouter', 'or']]);
    fs.writeFileSync(path.join(dir, 'global', 'credentials.json'), JSON.stringify({ version: 1, providers: [{ ...OLD, apiKey: 'newer' }] }));
    fs.writeFileSync(path.join(projectStateDir(work), 'config.json'), JSON.stringify({ version: '1.0', providers: [] }));
    expect(await providers()).toEqual([['openrouter', 'newer']]);
  });

  it('changes both files or neither, when one of them cannot be written or removed', async () => {
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    const at = (name: string) => path.join(dir, 'global', name);
    const cm = new ConfigManager(work);
    await cm.load();
    await cm.updateConfig({ providers: [NEW, GROQ] as never });
    const files = () => ['credentials.json', 'credentials-openrouter.json'].map((name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8') : 'none'));
    const before = files();
    const live = structuredClone(cm.getConfig());
    const save = (providers: unknown[]) => cm.save({ ...cm.getConfig(), providers } as never);
    const full = (): never => { throw new Error('ENOSPC: no space left on device'); };
    const rename = fs.renameSync.bind(fs);
    const remove = fs.rmSync.bind(fs);

    // Another OpenRouter key: its own file is written, and then the main one can't be.
    const renames = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => (to === at('credentials.json') ? full() : rename(from, to)));
    await expect(save([{ ...NEW, apiKey: 'replaced' }, GROQ])).rejects.toThrow('no space left');
    renames.mockRestore();
    expect(files()).toEqual(before);

    // OpenRouter taken out: the main file is written, and then the other can't be removed.
    const removals = vi.spyOn(fs, 'rmSync').mockImplementation((file, options) => (file === at('credentials-openrouter.json') ? full() : remove(file, options)));
    await expect(save([GROQ])).rejects.toThrow('no space left');
    await expect(save([NEW])).rejects.toThrow('no space left');
    removals.mockRestore();
    expect(files()).toEqual(before);
    expect(cm.getConfig()).toEqual(live);

    // The first of the two files made: it goes again.
    await cm.updateConfig({ providers: [NEW] as never });
    const alone = files();
    expect(alone[1]).toBe('none');
    const again = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => (to === at('credentials.json') ? full() : rename(from, to)));
    await expect(save([NEW, GROQ])).rejects.toThrow('no space left');
    again.mockRestore();
    expect(files()).toEqual(alone);
    expect(fs.readdirSync(path.join(dir, 'global')).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('is read whole while another process moves the key from one file to the other', async () => {
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    const cm = new ConfigManager(work);
    await cm.load();
    const read = fs.readFileSync.bind(fs) as (...args: unknown[]) => unknown;
    /** What a load finds if the other process saves `next` after its look at the first file and before the second. */
    const during = async (first: unknown[], next: unknown[]) => {
      await cm.updateConfig({ providers: first as never });
      let looks = 0;
      const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: unknown[]) => {
        if (String(args[0]).endsWith('credentials-openrouter.json') && ++looks === 1) { spy.mockRestore(); saveGlobalCredentials(path.join(dir, 'global'), next as never); }
        return read(...args);
      }) as never);
      const found = loadGlobalCredentials(path.join(dir, 'global'));
      spy.mockRestore();
      expect(looks).toBe(1);
      return found.filter((p) => p.type !== 'ollama').map((p) => [p.type, p.apiKey]).sort();
    };
    expect(await during([NEW, GROQ], [NEW])).toEqual([['openrouter', 'or']]);
    expect(await during([NEW], [NEW, GROQ])).toContainEqual(['openrouter', 'or']);
  });
});
