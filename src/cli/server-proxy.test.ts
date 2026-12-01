import { describe, expect, it } from 'vitest';
import { Command } from 'commander';
import { installServerProxyHook } from './server-proxy.js';

describe('server-only commands activate the saved proxy before they run', () => {
  const run = async (argv: string[]): Promise<string[]> => {
    const events: string[] = [];
    const program = new Command().exitOverride();
    installServerProxyHook(program, async () => { events.push('proxy'); });
    program.command('login').action(() => { events.push('login'); });
    program.command('relay').command('serve').action(() => { events.push('relay serve'); });
    program.command('run <prompt>').action(() => { events.push('run'); });
    await program.parseAsync(argv, { from: 'user' });
    return events;
  };
  it('a top-level server command, and a subcommand of one, get it first', async () => {
    expect(await run(['login'])).toEqual(['proxy', 'login']);
    expect(await run(['relay', 'serve'])).toEqual(['proxy', 'relay serve']);
  });
  it('a run loads its own config, so it is left alone', async () => {
    expect(await run(['run', 'hi'])).toEqual(['run']);
  });
});
