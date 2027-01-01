import { describe, it, expect } from 'vitest';
import { SETTINGS, SECTIONS, findSetting, display, parseValue, nextValue, changedText, tryChange, redactSecrets } from './spec.js';
import { validateConfig } from '../../config/validate.js';
import type { CascadeConfig } from '../../types.js';

const config = (): CascadeConfig => ({ providers: [{ type: 'anthropic', apiKey: 'sk-ant-abcdef1234' }], theme: 'cascade', budget: { warnAtPct: 80 } } as unknown as CascadeConfig);
const item = (id: string) => findSetting(id)!;

describe('settings', () => {
  it('opens provider forms by name and never echoes a key supplied on the command line', () => {
    for (const name of ['azure', 'openai-compatible']) {
      const entry = item(name);
      expect(entry).toMatchObject({ section: 'models', kind: 'endpoint' });
      expect(findSetting('key.' + name)).toBe(entry);
      expect(parseValue(entry, 'private').ok).toBe(false);
      for (const id of [name, 'key.' + name]) {
        expect(redactSecrets('/settings ' + id + ' https://host.example private')).toBe('/settings ' + id + ' ••••');
      }
      const c = validateConfig({ providers: [] });
      const bad = tryChange(c, entry, { apiKey: 'private', baseUrl: 'not an endpoint' });
      expect(bad.ok).toBe(false);
      expect(JSON.stringify(bad)).not.toContain('private');
      expect(c.providers).toEqual([]);
    }
  });

  it('command reviews are opt-in, with the terminal default overridden by an explicit CLI choice', () => {
    const saved = process.env['CASCADE_COMMAND_SUMMARIES'];
    try {
      const c = validateConfig({ providers: [], theme: 'cascade' });
      const summaries = item('commandSummaries');
      delete process.env['CASCADE_COMMAND_SUMMARIES'];
      expect(summaries.get!(c)).toBe(false);
      process.env['CASCADE_COMMAND_SUMMARIES'] = '1';
      expect(summaries.get!(c)).toBe(true);
      expect(c.commandSummaries).toBeUndefined();
      summaries.set!(c, false);
      expect(summaries.get!(validateConfig(c))).toBe(false);
      summaries.set!(c, true);
      expect(validateConfig(c).commandSummaries).toBe(true);
      expect(c.approvalAdvice).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env['CASCADE_COMMAND_SUMMARIES'];
      else process.env['CASCADE_COMMAND_SUMMARIES'] = saved;
    }
  });

  it('every setting has a known section, a unique id and words for a person', () => {
    const ids = SETTINGS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of SETTINGS) {
      expect(SECTIONS.some((x) => x.id === s.section), s.id).toBe(true);
      expect(s.help.length, s.id).toBeGreaterThan(10);
      if (s.kind === 'action') expect(s.action, s.id).toBeDefined();
      else expect(s.get && s.set, s.id).toBeTruthy();
    }
    for (const sec of SECTIONS) expect(SETTINGS.some((s) => s.section === sec.id), sec.id).toBe(true);
  });

  it('a key shows only that it is set and its last four characters', () => {
    const c = config();
    expect(display(item('key.anthropic'), c)).toBe('set ••••1234');
    expect(display(item('key.openai'), c)).toBe('not set');
    item('key.openai').set!(c, 'sk-new-9999');
    expect(c.providers.find((p) => p.type === 'openai')?.apiKey).toBe('sk-new-9999');
    item('key.anthropic').set!(c, undefined);
    expect(c.providers.some((p) => p.type === 'anthropic')).toBe(false);
  });

  it('reads what a person types, and says what is wrong', () => {
    expect(parseValue(item('autonomy'), 'AUTO')).toEqual({ ok: true, value: 'auto' });
    expect(parseValue(item('autonomy'), 'yolo')).toMatchObject({ ok: false, error: expect.stringMatching(/manual, auto/) });
    expect(parseValue(item('browser'), 'on')).toEqual({ ok: true, value: true });
    expect(parseValue(item('maxCostPerRun'), '$2.50')).toEqual({ ok: true, value: 2.5 });
    expect(parseValue(item('maxCostPerRun'), '')).toEqual({ ok: true, value: undefined });
    expect(parseValue(item('approvalTimeout'), '0').ok).toBe(false);
    expect(parseValue(item('ollama'), 'localhost').ok).toBe(false);
    expect(parseValue(item('key.openai'), 'sk with space').ok).toBe(false);
    expect(parseValue(item('login'), 'x').ok).toBe(false);
  });

  it('writes the config where Cascade reads it', () => {
    const c = config();
    item('approvalTimeout').set!(c, 5);
    expect(c.approvalTimeoutMs).toBe(300_000);
    expect(display(item('approvalTimeout'), c)).toBe('5 min');
    item('extendedContext').set!(c, true);
    expect(c.extendedContext?.enabled).toBe(true);
    item('maxCostPerRun').set!(c, undefined);
    expect(display(item('maxCostPerRun'), c)).toBe('no cap');
  });

  it('a value the config schema refuses is caught before anything is saved (Codex on 53bc237)', () => {
    expect(parseValue(item('maxCostPerRun'), '0').ok).toBe(false);
    expect(parseValue(item('contextMultiplier'), '6').ok).toBe(false);
    expect(parseValue(item('maxTokensPerRun'), '1500.5').ok).toBe(false);
    // And whatever the parser lets through is checked against the schema itself.
    const c = validateConfig({ providers: [], theme: 'cascade' });
    const before = JSON.stringify(c);
    const bad = tryChange(c, { ...item('contextMultiplier'), max: undefined }, 9);
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(c)).toBe(before);
    expect(tryChange(c, item('contextMultiplier'), 3)).toEqual({ ok: true });
  });

  it('Commands: three choices, default sandboxed, written to tools.commands and checked by the schema', () => {
    const c = validateConfig({ providers: [], theme: 'cascade' });
    const commands = item('commands');
    expect(commands.section).toBe('tools');
    expect(commands.choices).toEqual(['sandboxed', 'ask', 'never']);
    expect(display(commands, c)).toBe('sandboxed');
    expect(parseValue(commands, 'NEVER')).toEqual({ ok: true, value: 'never' });
    expect(parseValue(commands, 'sometimes').ok).toBe(false);
    expect(nextValue(commands, c)).toBe('ask');
    expect(tryChange(c, commands, 'ask')).toEqual({ ok: true });
    commands.set!(c, 'ask');
    expect(c.tools.commands).toBe('ask');
    expect(findSetting('Commands')?.id).toBe('commands');
  });

  it('Enter cycles a choice and flips a toggle', () => {
    const c = config();
    expect(nextValue(item('autonomy'), c)).toBe('auto');
    expect(nextValue(item('browser'), c)).toBe(true);
  });

  it('finds a setting by id or by its words, and says when a change applies', () => {
    expect(findSetting('mode')?.id).toBe('autonomy');
    expect(findSetting('nothing like it')).toBeUndefined();
    const c = config();
    item('browser').set!(c, true);
    expect(changedText(item('browser'), c)).toBe('Browser: on. Takes effect the next time you start Cascade.');
  });
});

describe('redactSecrets (Codex on 9c6b865)', () => {
  it('masks a key typed after a key setting, and anything that looks like a key', () => {
    expect(redactSecrets('/settings key.openai sk-proj-abcdefghijklmnop1234')).toBe('/settings key.openai ••••');
    expect(redactSecrets('/settings key.openai not-even-a-key-shape')).toBe('/settings key.openai ••••');
    expect(redactSecrets('/settings braveKey BSAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx')).toBe('/settings braveKey ••••');
    expect(redactSecrets('/settings sk-ant-api03-abcdefghijklmnopqrstuvwxyz')).toBe('/settings ••••');
    expect(redactSecrets('/settings ollama sk-abcdefghijklmnop')).toBe('/settings ollama ••••');
  });
  it('leaves ordinary settings and other commands as typed', () => {
    expect(redactSecrets('/settings mode auto')).toBe('/settings mode auto');
    expect(redactSecrets('/settings key.openai')).toBe('/settings key.openai');
    expect(redactSecrets('/settings budget')).toBe('/settings budget');
    expect(redactSecrets('/why')).toBe('/why');
  });
});

describe('proxy settings', () => {
  it('sets, validates and clears the proxy, keeping a typed password out of the address', () => {
    const c = config();
    expect(parseValue(item('proxy'), 'proxy.corp:3128').ok).toBe(false);
    expect(parseValue(item('proxy'), 'http://ann:pw@proxy.corp:3128')).toEqual({ ok: true, value: 'http://ann:pw@proxy.corp:3128' });
    expect(tryChange(c, item('proxy'), 'http://ann:pw@proxy.corp:3128')).toEqual({ ok: true });
    item('proxy').set!(c, 'http://ann:pw@proxy.corp:3128');
    expect(c.proxy).toEqual({ url: 'http://proxy.corp:3128', username: 'ann', password: 'pw' });
    expect(display(item('proxy'), c)).toBe('http://proxy.corp:3128');
    expect(display(item('proxyPassword'), c)).toBe('set \u2022\u2022\u2022\u2022pw');
    item('noProxy').set!(c, 'internal.corp');
    expect(validateConfig(c).proxy?.noProxy).toBe('internal.corp');
    item('proxy').set!(c, undefined);
    expect(c.proxy?.url).toBeUndefined();
    expect(c.proxy?.password).toBeUndefined();
  });
});

describe('proxy settings typed on the command line', () => {
  it('keeps the password of a pasted address out of the echoed line', () => {
    const line = redactSecrets('/settings proxy http://ann:pw@proxy.corp:3128');
    expect(line).not.toContain('pw@');
    expect(line).toBe('/settings proxy http://ann:••••@proxy.corp:3128');
    expect(redactSecrets('/settings proxy http://ann:p@ss:w@proxy.corp:3128')).toBe('/settings proxy http://ann:••••@proxy.corp:3128');
    // An address with no login is left as typed.
    expect(redactSecrets('/settings proxy http://proxy.corp:3128')).toBe('/settings proxy http://proxy.corp:3128');
    expect(redactSecrets('/settings noProxy internal.corp')).toBe('/settings noProxy internal.corp');
  });
});

describe('changing the proxy address when a login is already saved', () => {
  it('the new address\'s own login replaces the stored one', () => {
    const c = config();
    item('proxy').set!(c, 'http://old-user:old-pw@old-proxy.example:3128');
    item('proxy').set!(c, 'http://new-user:new-pw@new-proxy.example:3128');
    expect(c.proxy).toEqual({ url: 'http://new-proxy.example:3128', username: 'new-user', password: 'new-pw' });
  });

  it('a different proxy without a login does not inherit the old one; the same proxy keeps it', () => {
    const c = config();
    item('proxy').set!(c, 'http://old-user:old-pw@old-proxy.example:3128');
    item('proxy').set!(c, 'http://old-proxy.example:3128');
    expect(c.proxy).toEqual({ url: 'http://old-proxy.example:3128', username: 'old-user', password: 'old-pw' });
    item('proxy').set!(c, 'http://new-proxy.example:3128');
    expect(c.proxy).toEqual({ url: 'http://new-proxy.example:3128' });
  });
});

describe('a proxy changed in the running CLI', () => {
  it('names the settings that must reach the transports, and the REPL applies them after a successful save', async () => {
    const { isProxySetting } = await import('./spec.js');
    expect(SETTINGS.filter((s) => isProxySetting(s)).map((s) => s.id).sort()).toEqual(['noProxy', 'proxy', 'proxyPassword', 'proxyUser']);
    expect(isProxySetting(item('theme'))).toBe(false);
    // applySetting is inside an Ink component, so the order is pinned in its source: save, then apply.
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../repl/index.tsx', import.meta.url), 'utf-8');
    const body = src.slice(src.indexOf('const applySetting = useCallback'));
    expect(body.indexOf('writeProjectConfig(workspacePath')).toBeGreaterThan(-1);
    expect(body.indexOf('if (isProxySetting(item)) applyProxyConfig(config);')).toBeGreaterThan(body.indexOf('writeProjectConfig(workspacePath'));
    expect(body.indexOf('applyProxyConfig(config)')).toBeLessThan(body.indexOf('reconfigureNow()'));
  });
});

describe('a proxy address with a login written into the config file', () => {
  it('is shown and edited without the login, which stays', () => {
    const c = config();
    c.proxy = { url: 'http://ann:hunter2@proxy.corp:3128' };
    expect(display(item('proxy'), c)).toBe('http://proxy.corp:3128');
    expect(item('proxy').get!(c)).toBe('http://proxy.corp:3128');
    expect(display(item('proxyPassword'), c)).toBe('set ••••ter2');
    expect(item('proxyUser').get!(c)).toBe('ann');
    // Saving the bare address (what the editor was pre-filled with) keeps the login.
    item('proxy').set!(c, 'http://proxy.corp:3128');
    expect(c.proxy).toEqual({ url: 'http://proxy.corp:3128', username: 'ann', password: 'hunter2' });
  });
});

describe('a proxy password is taken exactly as typed (Codex on #399)', () => {
  it('keeps spaces, inside and around it; an API key still refuses them', async () => {
    const { SETTINGS, parseValue } = await import('./spec.js');
    const pw = SETTINGS.find((i) => i.id === 'proxyPassword')!;
    expect(parseValue(pw, ' my pass ')).toEqual({ ok: true, value: ' my pass ' });
    expect(parseValue(pw, '')).toEqual({ ok: true, value: undefined });
    const key = SETTINGS.find((i) => i.id === 'braveKey')!;
    expect(parseValue(key, 'a b')).toMatchObject({ ok: false });
  });
});

describe('depth', () => {
  it('is set by name and stored as the run\'s root tier', () => {
    const c = { providers: [], models: {} } as unknown as CascadeConfig;
    expect(item('depth').get!(c)).toBe('auto');
    expect(parseValue(item('depth'), 'Thorough')).toEqual({ ok: true, value: 'thorough' });
    expect(parseValue(item('depth'), 'deep')).toMatchObject({ ok: false, error: expect.stringMatching(/auto, quick, standard, thorough/) });
    item('depth').set!(c, 'quick');
    expect(c.routing?.forceTier).toBe('T3');
    expect(item('depth').get!(c)).toBe('quick');
    item('depth').set!(c, 'auto');
    expect(c.routing?.forceTier).toBe('auto');
  });

  it('reads a tier saved before depth had names', () => {
    const c = { providers: [], models: {}, routing: { forceTier: 'T2' } } as unknown as CascadeConfig;
    expect(item('depth').get!(c)).toBe('standard');
  });
});

