import { describe, expect, it } from 'vitest';
import { SlashCommandRegistry, type SlashCommandContext } from './index.js';
import { getTheme } from '../themes/index.js';

describe('SlashCommandRegistry', () => {
  it('exposes the implemented slash commands', () => {
    const registry = new SlashCommandRegistry();
    const commands = registry.getAll().map((command) => command.command);

    expect(commands).toContain('/status');
    expect(commands).toContain('/sessions');
    expect(commands).toContain('/identity');
    expect(commands).toContain('/rollback');
    expect(commands).toContain('/branch');
    expect(commands).toContain('/compact');
    expect(commands).toContain('/budget');
  });

  it('switches to a theme by its current name, or by its former one', async () => {
    const registry = new SlashCommandRegistry();
    const switched: string[] = [];
    const ctx = { onThemeChange: (theme: string) => switched.push(theme), onOutput: () => {} } as unknown as SlashCommandContext;

    // `/theme midnight` was "Unknown theme": the command checked the pre-rename list.
    expect((await registry.handle('/theme midnight', ctx)).output).toBe('Theme switched to: midnight');
    expect((await registry.handle('/theme cascade', ctx)).output).toBe('Theme switched to: cascade (the same as midnight)');
    expect(switched).toEqual(['midnight', 'cascade']);
    expect((await registry.handle('/theme nope', ctx)).output).toBe(
      'Unknown theme: nope. Available: midnight, aurora, ember, tide, bloom, daybreak',
    );
  });

  it('does not take what every object inherits for a theme', async () => {
    const registry = new SlashCommandRegistry();
    const switched: string[] = [];
    const ctx = { onThemeChange: (theme: string) => switched.push(theme), onOutput: () => {} } as unknown as SlashCommandContext;
    for (const name of ['toString', '__proto__', 'constructor', 'hasOwnProperty']) {
      expect((await registry.handle(`/theme ${name}`, ctx)).output).toMatch(/^Unknown theme/);
      // The config and --theme path falls back to the default instead of a function.
      expect(getTheme(name)).toBe(getTheme('midnight'));
    }
    expect(switched).toEqual([]);
  });

  it('lists "cascade", the default in older configs, as midnight under its former name', async () => {
    const registry = new SlashCommandRegistry();
    const out: string[] = [];
    await registry.handle('/theme', { onOutput: (t: string) => out.push(t) } as unknown as SlashCommandContext);
    expect(out[0]).toContain('midnight is the default');
    expect(out[0]).toContain('cascade = midnight');
  });

  it('says an unknown command is unknown, with the nearest one', async () => {
    const registry = new SlashCommandRegistry();
    const ctx = { onOutput: () => {} } as unknown as SlashCommandContext;
    expect(await registry.handle('/foo bar', ctx)).toEqual({ handled: false, output: 'Unknown command /foo. Type /help for the list.' });
    expect((await registry.handle('/hepl', ctx)).output).toBe('Unknown command /hepl. Did you mean /help? Type /help for the list.');
    expect((await registry.handle('/stat', ctx)).output).toBe('Unknown command /stat. Did you mean /status? Type /help for the list.');
  });

  it('/rollback hands its arguments to the session, and says what it did', async () => {
    const registry = new SlashCommandRegistry();
    const seen: string[][] = [];
    const ctx = { onRollback: async (args: string[]) => { seen.push(args); return 'Undid the last 2 runs (#4–#5).'; } } as unknown as SlashCommandContext;
    expect((await registry.handle('/rollback --force', ctx)).output).toBe('Undid the last 2 runs (#4–#5).');
    expect(seen).toEqual([['--force']]);
    const help = registry.getAll().find((c) => c.command === '/rollback')!.description;
    expect(help).toMatch(/every run of this session/);
  });

  it('/export refuses a format it can\'t write', async () => {
    const registry = new SlashCommandRegistry();
    const exported: string[] = [];
    const ctx = { onExport: async (f: string) => { exported.push(f); } } as unknown as SlashCommandContext;
    expect((await registry.handle('/export xml', ctx)).output).toBe('Unknown format "xml". Valid formats: markdown, json.');
    expect((await registry.handle('/export md', ctx)).output).toBe('Session exported as markdown');
    expect(exported).toEqual(['markdown']);
  });

  it('offers completions for slash prefixes', () => {
    const registry = new SlashCommandRegistry();
    expect(registry.getCompletions('/st')).toContain('/status');
    expect(registry.getCompletions('/se')).toContain('/sessions');
  });
});
