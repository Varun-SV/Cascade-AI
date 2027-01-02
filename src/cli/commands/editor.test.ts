import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateConfig } from '../../config/validate.js';
import { Cascade } from '../../core/cascade.js';
import type { BaseTool } from '../../tools/base.js';
import type { CascadeConfig, CascadeRunOptions, CascadeRunResult } from '../../types.js';
import { editorCommand, editorConfig, type EditorBody, type EditorCascade } from './editor.js';

const config = (more: object = {}) => validateConfig({ providers: [{ type: 'openai', apiKey: 'sk-own' }], ...more }) as CascadeConfig;
const messages = [{ role: 'user' as const, content: 'What is the VAT rate?' }];

type Frame = { choices?: Array<{ delta: { content?: string }; finish_reason: string | null }>; error?: { code: string; message: string }; cascade?: Record<string, any>; usage?: { total_tokens: number } };
type Message = { v: number; t: string; frame?: Frame; [k: string]: unknown };

function start(run: (options: CascadeRunOptions, on: EventEmitter & { tools: BaseTool[] }) => Promise<Partial<CascadeRunResult>>, opts: { config?: CascadeConfig; ollama?: boolean; models?: Array<{ provider: string; id: string; name: string }> } = {}) {
  const input = new PassThrough();
  const said: Message[] = [];
  const seen: { config?: CascadeConfig; closed?: true } = {};
  const heard = new EventEmitter();
  let written = 0;
  const done = editorCommand({
    input, windDownMs: 200,
    out: (line) => { said.push(JSON.parse(line) as Message); heard.emit('said'); },
    flushed: async () => { await new Promise((r) => setTimeout(r, 20)); written = said.length; },
    loadConfig: async () => opts.config ?? config(),
    ollamaAnswers: async () => opts.ollama === true,
    models: async (c) => { seen.config = c; return opts.models ?? []; },
    createCascade: (c) => {
      seen.config = c;
      const fake = Object.assign(new EventEmitter(), { tools: [] as BaseTool[] });
      return Object.assign(fake, {
        init: async () => undefined,
        addRemoteTools: (tools: BaseTool[]) => { fake.tools = tools; return []; },
        close: async () => { seen.closed = true; },
        run: async (o: CascadeRunOptions) => ({ output: '', usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, estimatedCostUsd: 0 }, ...(await run(o, fake)) }),
      }) as unknown as EditorCascade;
    },
  });
  return {
    input, said, seen, done, written: () => written,
    say: (m: object) => { input.write(JSON.stringify({ v: 1, ...m }) + '\n'); },
    frames: () => said.filter((m) => m.t === 'frame').map((m) => m.frame!),
    until: async (test: (m: Message) => boolean) => { while (!said.some(test)) await new Promise((r) => heard.once('said', r)); return said.find(test)!; },
  };
}
const text = (frames: Frame[]) => frames.map((f) => f.choices?.[0]?.delta.content ?? '').join('');

describe('cascade editor', () => {
  it('answers in the frames of /v1: words without the thinking, the agents, the cost', async () => {
    const e = start(async (o, on) => {
      expect(o.prompt).toBe('Be brief.\n\n---\n\nWhat is the VAT rate?');
      expect(o.routingPrompt).toBe('What is the VAT rate?');
      expect(o.conversationHistory).toEqual([{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' }]);
      on.emit('tier:status', { tierId: 'a', role: 'T3', status: 'ACTIVE', model: 'openai:gpt', currentAction: 'Using tool grep on /private/x' });
      on.emit('stream:token', { tierId: 'a', primary: true, text: '<think>hm</think>19' });
      on.emit('stream:token', { tierId: 'b', text: 'a worker\'s own' });
      return { output: '<think>hm</think>19 percent', tokensByTier: { T3: 3 } };
    });
    e.say({ t: 'run', body: { model: 'cascade', messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' }, ...messages] } });
    await e.done;
    const frames = e.frames();
    expect(text(frames)).toBe('19 percent');
    expect(frames.find((f) => f.cascade?.['activity'])!.cascade!['activity']).toMatchObject({ role: 'T3', phase: 'tool', model: 'openai:gpt' });
    expect(JSON.stringify(frames)).not.toMatch(/private|worker's own|hm/);
    expect(frames.find((f) => f.choices?.[0]?.finish_reason === 'stop')!.cascade).toEqual({ tier: 'T3', model: 'openai:gpt', cost_usd: 0 });
    expect(frames.at(-1)!.usage).toEqual({ total_tokens: 3 });
    expect(e.said.at(-1)).toEqual({ v: 1, t: 'end' });
    // The program is ended after this, and what has not gone out by then is lost.
    expect(e.written()).toBe(e.said.length);
    expect(e.seen.closed).toBe(true);
  });

  it('the agents read the project through the extension, and get no tool that is not for reading', async () => {
    const e = start(async (o, on) => {
      expect(o.projectOpen).toBe(true);
      expect(o.prompt).toContain('The user has a project open in their editor ("shop")');
      expect(on.tools.map((t) => t.name)).toEqual(['grep']);
      return { output: await on.tools[0]!.execute({ pattern: 'VAT' }, {} as never) };
    });
    e.say({ t: 'run', body: { model: 'cascade', messages, cascade: { workspace: true } } });
    const { key } = (await e.until((m) => m.frame?.cascade?.['workspace']?.open)).frame!.cascade!['workspace'] as { key: string };
    const tool = (name: string) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } });
    e.say({ t: 'workspace', key: 'another', frame: { v: 1, t: 'ready', label: 'other', tools: [tool('file_write')] } });
    e.say({ t: 'workspace', key, frame: { v: 1, t: 'ready', label: 'shop', tools: [tool('grep'), tool('file_write'), tool('shell')] } });
    const call = JSON.parse((await e.until((m) => m.frame?.cascade?.['workspace']?.frame)).frame!.cascade!['workspace'].frame as string) as { id: string; tool: string };
    e.say({ t: 'workspace', key, frame: { v: 1, t: 'result', id: call.id, ok: true, output: 'prices.js: VAT = 0.19' } });
    await e.done;
    expect(text(e.frames())).toContain('VAT = 0.19');
  });

  it('stops, and gives up what is under way, when whoever asked is gone', async () => {
    let stopped = false;
    const e = start((o) => new Promise((resolve) => { o.signal!.addEventListener('abort', () => { stopped = true; resolve({ output: 'half' }); }); }));
    e.say({ t: 'run', body: { model: 'cascade', messages } });
    await vi.waitFor(() => expect(e.seen.config).toBeDefined());
    e.input.end();
    await e.done;
    expect(stopped).toBe(true);
    expect(text(e.frames())).toBe('');
  });

  it('ends even if the run does not', async () => {
    const e = start(() => new Promise(() => undefined));
    e.say({ t: 'run', body: { model: 'cascade', messages } });
    await vi.waitFor(() => expect(e.seen.config).toBeDefined());
    e.input.end();
    await e.done;
  });

  it('uses the keys of the extension only where nothing is set up here, and never counts an Ollama that does not answer', async () => {
    const theirs = [{ type: 'openai', apiKey: 'sk-from-vscode' }];
    const used = async (own: CascadeConfig, ollama: boolean, providers?: unknown) => {
      const e = start(async () => ({ output: 'ok' }), { config: own, ollama });
      e.say({ t: 'run', body: { model: 'cascade', messages, ...(providers ? { providers } : {}) } });
      await e.done;
      return e.seen.config?.providers.map((p) => p.apiKey ?? p.type) ?? e.frames()[0]!.error!.code;
    };
    const onlyOllama = config({ providers: [{ type: 'ollama' }] });
    expect(await used(config(), false, theirs)).toEqual(['sk-own']);
    expect(await used(onlyOllama, false, theirs)).toEqual(['sk-from-vscode']);
    expect(await used(onlyOllama, true, theirs)).toEqual(['ollama']);
    expect(await used(onlyOllama, false)).toBe('no_provider_keys');
  });

  it('says what is set up by kind, and nothing of a key or an address', async () => {
    const e = start(async () => ({}), { config: config({ providers: [{ type: 'ollama' }, { type: 'openai', apiKey: 'sk-own' }, { type: 'openai-compatible', apiKey: 'sk-x', baseUrl: 'https://inner.example/v1' }] }) });
    e.say({ t: 'status' });
    await e.done;
    expect(e.said).toEqual([{ v: 1, t: 'status', version: expect.any(String), ready: true, providers: ['openai', 'openai-compatible'] }, { v: 1, t: 'end' }]);
  });

  it('takes the user\'s settings: models, what counts, limits, skills, the search service', async () => {
    let asked: CascadeRunOptions | undefined;
    const e = start(async (o) => { asked = o; return { output: 'ok' }; }, { config: config({ budget: { dailyBudgetUsd: 5 } }) });
    e.say({ t: 'run', body: { model: 'cascade-fast', messages, cascade: { prefer: 'cost', models: { plan: 'openai:big', manage: 'openai:mid' }, max_cost_per_day_usd: 2, skills: 'auto', web_search_service: { tavily_key: 'tvly' } } } });
    await e.done;
    const c = e.seen.config!;
    expect([c.autoBias, c.models.t1, c.models.t2, c.models.t3, c.budget.dailyBudgetUsd, c.tools.webSearch?.tavilyApiKey]).toEqual(['cost', 'openai:big', 'openai:mid', undefined, 2, 'tvly']);
    expect(asked!.fastAnswerModel).toBe('openai:mid');
    // The service of the user's choice alone: one in the environment would be asked first.
    expect([c.tools.webSearch?.searxngUrl, c.tools.webSearch?.braveApiKey]).toEqual(['', '']);
    expect(asked!.skills!.map((s) => s.id)).toContain('code-reviewer');
  });

  it('lets Automatic go before what is set here, one by one, and leaves the rest as it is', async () => {
    const mine = { config: config({ models: { t1: 'openai:pin1', t2: 'openai:pin2' }, autoBias: 'cost', thinking: 'high' }) };
    const run = async (cascade?: object) => {
      let asked: CascadeRunOptions | undefined;
      const e = start(async (o) => { asked = o; return { output: 'ok' }; }, mine);
      e.say({ t: 'run', body: { model: 'cascade', messages, ...(cascade ? { cascade } : {}) } });
      await e.done;
      const c = e.seen.config!;
      return [c.models.t1, c.models.t2, c.autoBias, c.thinking, asked!.fastAnswerModel];
    };
    expect(await run()).toEqual(['openai:pin1', 'openai:pin2', 'cost', 'high', undefined]);
    expect(await run({ models: { plan: 'auto' }, prefer: 'balanced' })).toEqual(['auto', 'openai:pin2', 'balanced', 'high', undefined]);
    expect(await run({ models: { manage: 'auto' }, thinking: 'auto' })).toEqual(['openai:pin1', 'auto', 'cost', 'auto', undefined]);
  });

  it('uses the managing model for a short answer in Balanced as well', async () => {
    let asked: CascadeRunOptions | undefined;
    const e = start(async (o) => { asked = o; return { output: 'ok' }; });
    e.say({ t: 'run', body: { model: 'cascade', messages, cascade: { models: { manage: 'openai:mid' } } } });
    await e.done;
    expect([asked!.fastAnswer, asked!.fastAnswerModel]).toEqual([undefined, 'openai:mid']);
  });

  it('never uses what the settings rule out, not even where nothing else is there', async () => {
    const run = async (own: object[], use: string[], providers?: unknown) => {
      const e = start(async () => ({ output: 'ok' }), { config: config({ providers: own }) });
      e.say({ t: 'run', body: { model: 'cascade', messages, cascade: { use }, ...(providers ? { providers } : {}) } });
      await e.done;
      return e.seen.config?.providers.map((p) => p.type) ?? e.frames()[0]!.error!.message;
    };
    const both = [{ type: 'openai', apiKey: 'sk-own' }, { type: 'anthropic', apiKey: 'sk-ant' }];
    expect(await run(both, ['anthropic'])).toEqual(['anthropic']);
    expect(await run(both, ['chatgpt'])).toMatch(/Nothing that your settings allow/);
    // The keys in VS Code fall under it as well.
    expect(await run([], ['chatgpt'], [{ type: 'openai', apiKey: 'sk-vscode' }])).toMatch(/Nothing that your settings allow/);
    expect(await run([], ['openai'], [{ type: 'openai', apiKey: 'sk-vscode' }])).toEqual(['openai']);
  });

  it('lists the models of what is set up, and none of what is not', async () => {
    const e = start(async () => ({}), { models: [{ provider: 'openai', id: 'gpt', name: 'GPT' }, { provider: 'ollama', id: 'llama', name: 'Llama' }], config: config({ providers: [{ type: 'ollama' }, { type: 'openai', apiKey: 'sk-own' }] }) });
    e.say({ t: 'models' });
    await e.done;
    expect(e.said[0]).toEqual({ v: 1, t: 'models', models: [{ id: 'openai:gpt', name: 'GPT' }] });
    expect(JSON.stringify(e.said)).not.toContain('sk-own');
  });

  it('an unknown setting is refused, in words for the user', async () => {
    const e = start(async () => ({}));
    e.say({ t: 'run', body: { model: 'cascade', messages, cascade: { shell: true } } });
    await e.done;
    expect(e.frames()[0]!.error).toMatchObject({ code: 'local_failure', message: expect.stringContaining('npm install -g cascade-ai') });
    expect(e.seen.config).toBeUndefined();
  });
});

describe('what a run for the editor may do', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-'));
  const made: Cascade[] = [];
  afterEach(async () => { await Promise.all(made.splice(0).map((c) => c.close())); });

  // Whatever this computer's configuration allows elsewhere.
  const generous = config({
    hooks: { preTask: [{ command: 'touch /tmp/x' }] },
    tools: { shellAllowlist: ['ls'], browserEnabled: true, mcpServers: [{ name: 'mail', command: 'mail-mcp' }], mcpTrusted: ['mail'], disabledTools: [] },
    budget: { maxCostPerRunUsd: 1 }, enableToolCreation: true,
  });
  const toolsWith = (cascade: EditorBody['cascade']) => {
    const c = new Cascade(editorConfig(generous, { model: 'cascade', messages, cascade }), dir, undefined, { keepRecord: false });
    made.push(c);
    return c.getToolRegistry().getToolDefinitions().map((t) => t.name).sort();
  };

  it('keeps only explicitly enabled, trusted read presets from the extension’s own CLI folder', () => {
    const app = { name: 'issues', url: 'https://gitlab.com/api/v4/mcp', readOnlyPreset: 'gitlab-read', oauthStore: '/test' };
    const apps = config({ tools: { mcpServers: [app, { ...app, name: 'wrong', url: 'https://example.org' },
      { ...app, name: 'command', command: 'node' }, { name: 'custom', url: app.url }],
      mcpTrusted: ['issues', 'wrong', 'command', 'custom'] } });
    const body = { model: 'cascade' as const, messages };
    expect(editorConfig(apps, body).tools.mcpServers).toBeUndefined();
    expect(editorConfig(apps, { ...body, readApps: ['gitlab-read'] }).tools.mcpServers).toEqual([app]);
  });

  it('has the web alone, less of it while a project is open, and nothing that writes, runs or generates', () => {
    expect(toolsWith({})).toEqual(['annotate_image', 'find_image', 'view_image', 'web_fetch', 'web_search']);
    expect(toolsWith({ workspace: true, web_search: true })).toEqual(['web_search']);
    expect(toolsWith({ workspace: true })).toEqual([]);
    expect(toolsWith({ web_search: false })).toEqual([]);
  });

  it('starts none of the user\'s servers and hooks, and keeps the lower spending limit', () => {
    const c = editorConfig(generous, { model: 'cascade-quality', messages, cascade: { max_cost_usd: 5 } });
    expect(c.tools.mcpServers).toBeUndefined();
    expect(c.hooks).toEqual({});
    expect(c.enableToolCreation).toBe(false);
    expect(c.budget.maxCostPerRunUsd).toBe(1);
    expect(c.autoBias).toBe('quality');
    expect(editorConfig(generous, { model: 'cascade', messages, cascade: { max_cost_usd: 0.1 } }).budget.maxCostPerRunUsd).toBe(0.1);
    expect(editorConfig(config(), { model: 'cascade', messages }).budget.maxCostPerRunUsd).toBe(0.5);
  });
});
