import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CascadeConfig } from '../types.js';
import { abilitiesOf, quickAnswerRule } from './abilities.js';
import { model, start } from './test-support/engine.js';

describe('what a chat can do', () => {
  it('is told in words, from the tools that are there', () => {
    const of = (...names: string[]) => abilitiesOf(names.map((name) => ({ name })));
    expect(of('web_search', 'web_fetch')).toEqual(['search the web', 'read web pages']);
    expect(of('file_edit', 'file_read', 'file_write', 'shell', 'pdf_create', 'generate_document')).toEqual(['read files in the folder', 'change files in the folder', 'run commands', 'make documents']);
    // Each for itself: who has one of them only can do no more than that.
    expect(['web_fetch', 'file_write', 'grep', 'run_code', 'github'].map((name) => of(name))).toEqual([['read web pages'], ['change files in the folder'], ['search the folder'], ['run code'], ['work with GitHub']]);
    expect(of('mcp__Gmail__search_threads', 'mcp__Gmail__send', 'mcp__My_Notes__find')).toEqual(['use what is connected (Gmail, My Notes)']);
    // Between workers, or for a question back: nothing a person asks for.
    expect(of('peer_message', 'ask_user')).toEqual([]);
  });

  it('has words for each tool there is, so that none is said to be missing', () => {
    const files = fs.readdirSync(path.resolve('src'), { recursive: true, encoding: 'utf-8' }).filter((file) => /\.ts$/.test(file) && !/\.test\.ts$/.test(file));
    const names = [...new Set(files.flatMap((file) => [...fs.readFileSync(path.resolve('src', file), 'utf-8').matchAll(/readonly name(?:: string)? = '([a-z_]+)';/g)].map((m) => m[1]!)))];
    expect(names).toEqual(expect.arrayContaining(['browser', 'browser_control', 'read_current_page', 'web_search', 'shell', 'view_image']));
    const inward = ['ask_user', 'peer_message'];
    for (const name of names) expect(abilitiesOf([{ name }]), name).toEqual(inward.includes(name) ? [] : [expect.not.stringContaining('added tools')]);
    // One that a plugin brought, or that was written here, by its name.
    expect(abilitiesOf([{ name: 'shell' }, { name: 'count_words' }, { name: 'send_fax' }])).toEqual(['run commands', 'use added tools (count_words, send_fax)']);
  });

  /** What the one call of a quick answer is told, asked as a person asks it. */
  const told = async (prompt: string, enabledTools: string[], more: object = {}, settings: object = {}) => {
    const { cascade, router } = await start('T2', {}, { hold: true, config: { routing: {}, tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools, ...settings } } as unknown as CascadeConfig });
    const calls: string[] = [];
    Object.assign(router, {
      ensureProvider: () => {}, getSelector: () => ({ selectForTier: () => model('middle'), getCandidatesForTier: () => [model('middle')] }),
      getProvider: () => ({ countTokens: async () => 10, generate: async ({ systemPrompt = '' }: { systemPrompt?: string }) => { calls.push(systemPrompt); return { content: 'ok', toolCalls: [], finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 } }; } }),
    });
    await cascade.run({ prompt, ...more });
    expect(calls).toHaveLength(1);
    return calls[0]!;
  };

  it.each(['What can you do', 'Do you have internet access?'])('is known to the quick answer to "%s": that one reply is without tools, not the chat', async (prompt) => {
    const words = await told(prompt, ['web_search', 'web_fetch']);
    expect(words).toContain('This one reply is made without tools');
    expect(words).toContain('search the web; read web pages');
    expect(words).toContain('never say that you or this chat have no tools');
    expect(words).not.toContain('You have no tools');
    expect(words).not.toContain('Fast answer');
  });

  it('leaves out what the settings never let run, though the tools are there', async () => {
    const tools = ['shell', 'run_code', 'git', 'file_read'];
    expect(await told('What can you do', tools)).toContain('read files in the folder; run commands; run code; work with git');
    const never = await told('What can you do', tools, {}, { commands: 'never' });
    expect(never).toContain('read files in the folder; work with git');
    expect(never).not.toMatch(/run commands|: it can[^.]*run code/);
    // Of what is left, one or the other asks first, or lacks a key.
    expect(never).toContain('may ask for permission first, or need a key');
  });

  it('is what is switched on, and says how to get at it where a quick answer was asked for', async () => {
    const without = await told('Do you have internet access?', []);
    expect(without).not.toContain('search the web');
    expect(without).toContain('What is not in this list may have to be switched on or connected first');
    // One that was asked for does not see all there is: connected services are left alone for it.
    const asked = await told('What can you do', ['web_search', 'web_fetch'], { fastAnswer: true });
    expect(asked).toContain('search the web; read web pages');
    expect(asked).toContain('Fast answer has to be off');
    expect(asked).toContain('can\'t be seen from this reply');
    for (const chosen of [true, false]) expect(quickAnswerRule([], chosen)).toMatch(/not for the chat\. Asked what you can do.*never say that you or this chat have no tools/);
  });
});
