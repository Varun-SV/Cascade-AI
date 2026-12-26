import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationMessage, ModelInfo } from '../types.js';
import { CopilotProvider, effortFor, toModelInfo } from './copilot.js';
import { CopilotError, copilotErrorFrom } from './copilot/errors.js';
import { setProxySettings } from '../utils/proxy.js';
import { CopilotHost } from './copilot/host.js';
import type { CopilotClientOptions, CopilotEvent, CopilotSessionOptions, HandedOver } from './copilot/kit-types.js';
import { GO_ON, handOver } from './copilot/turn.js';
import { classifyProviderError } from '../core/router/provider-errors.js';

const model: ModelInfo = { id: 'copilot:claude-x', name: 'x', provider: 'copilot', contextWindow: 1000, isVisionCapable: true, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, maxOutputTokens: 100, supportsStreaming: true, isLocal: false };
const tools = [{ name: 'look', description: 'Looks.', inputSchema: { type: 'object' as const, properties: {} } }];
type Said = { say?: string; calls?: Array<[string, string, unknown]>; unknownTool?: string; error?: Record<string, unknown>; nothing?: true; cut?: true };

/** Stands in for GitHub's kit: answers with what it is told to, in the events the real one was seen to send. */
function fakeKit(...script: Said[]) {
  const seen = { options: [] as CopilotSessionOptions[], imported: [] as HandedOver[][], prompts: [] as string[], attachments: [] as unknown[], results: [] as unknown[], deleted: [] as string[], aborted: 0, stopped: 0, client: undefined as CopilotClientOptions | undefined, refuseResults: false, pingFails: false, onOpen: undefined as (() => void) | undefined, onImport: undefined as (() => void) | undefined, onResult: undefined as (() => void) | undefined };
  let sessions = 0;
  class CopilotClient {
    constructor(options: CopilotClientOptions) { seen.client = options; }
    start = async () => {}; stop = async () => { seen.stopped++; }; forceStop = async () => { seen.stopped++; };
    ping = async () => { if (seen.pingFails) throw new Error('gone'); };
    deleteSession = async (id: string) => { seen.deleted.push(id); };
    rpc = { models: { list: vi.fn(async (_: { gitHubToken: string }) => ({ models: [{ id: 'auto' }, { id: 'claude-x', name: 'Claude X', capabilities: { supports: { vision: true, toolCalls: true }, limits: { max_prompt_tokens: 90_000, max_output_tokens: 8_000 } }, supportedReasoningEfforts: ['low', 'high'] }, { id: 'gone', policy: { state: 'disabled' } }] })) }, account: { getQuota: async () => ({ quotaSnapshots: {} }) } };
    createSession = async (options: CopilotSessionOptions) => {
      seen.options.push(options);
      // As GitHub's kit 2.0.16 does, for the tools it has itself.
      const taken = options.tools.definitions.find((tool) => ['bash', 'glob', 'task', 'view', 'web_fetch'].includes(tool.name) && !(tool as { overridesBuiltInTool?: boolean }).overridesBuiltInTool);
      if (taken) throw new Error(`Request session.options.update failed with message: GenericFailure, External tool "${taken.name}" conflicts with a built-in tool of the same name. Set overridesBuiltInTool or onlyOverridesBuiltInTool to true to explicitly override it.`);
      seen.onOpen?.();
      const sessionId = `s${++sessions}`;
      const handlers = new Set<(e: CopilotEvent) => void>();
      const emit = (type: string, data: Record<string, unknown> = {}, agentId?: string) => { for (const h of handlers) h({ type, data, ...(agentId ? { agentId } : {}) }); };
      const open = new Set<string>();
      const answer = async () => {
        await Promise.resolve();
        const next = script.shift() ?? { say: 'ok' };
        emit('assistant.turn_start');
        if (next.nothing) return;
        if (next.error) { emit('session.error', next.error); return; }
        emit('assistant.message_delta', { deltaContent: 'of a helper' }, 'helper');
        for (const part of (next.say ?? '').match(/.{1,4}/gs) ?? []) emit('assistant.message_delta', { deltaContent: part });
        emit('assistant.usage', { inputTokens: 100, cacheReadTokens: 40, outputTokens: 7, finishReason: next.cut ? 'length' : 'stop' });
        const calls = [...(next.calls ?? []), ...(next.unknownTool ? [['bad', next.unknownTool, {}] as [string, string, unknown]] : [])];
        emit('assistant.message', { messageId: `m${seen.prompts.length}${script.length}`, content: next.say ?? '', toolRequests: calls.map(([toolCallId, name, args]) => ({ toolCallId, name, arguments: args })) });
        if (next.unknownTool) emit('tool.execution_complete', { toolCallId: 'bad', success: false });
        for (const [toolCallId, toolName, args] of next.calls ?? []) { open.add(`r-${toolCallId}`); emit('external_tool.requested', { requestId: `r-${toolCallId}`, toolCallId, toolName, arguments: args }); }
        if (next.calls?.length) return;
        emit('assistant.turn_end');
        if (next.unknownTool) { await answer(); return; }
        emit('session.idle');
      };
      // The real one says at once that nothing goes on yet, before it was asked anything.
      setTimeout(() => emit('session.idle'), 0);
      return {
        sessionId, on: (h: (e: CopilotEvent) => void) => { handlers.add(h); return () => handlers.delete(h); },
        send: async ({ prompt, attachments }: { prompt: string; attachments?: unknown }) => { seen.prompts.push(prompt); seen.attachments.push(attachments); void answer(); return 'id'; },
        abort: async () => { seen.aborted++; }, disconnect: async () => {},
        rpc: {
          history: { importConversation: async ({ events }: { events: HandedOver[] }) => { seen.imported.push(events); seen.onImport?.(); await Promise.resolve(); } },
          tools: { handlePendingToolCall: async (p: { requestId: string; result?: string }) => {
            if (seen.refuseResults || !open.delete(p.requestId)) throw new Error('No such request');
            seen.results.push([p.requestId, p.result]); seen.onResult?.(); await Promise.resolve(); if (!open.size) void answer();
          } },
        },
      };
    };
  }
  const host = new CopilotHost({ load: async () => ({ CopilotClient, RuntimeConnection: { forSpawnedStdio: (o: unknown) => o } }) as never, env: { PATH: '/bin', HTTPS_PROXY: 'http://proxy', OPENAI_API_KEY: 'sk-secret', GITHUB_TOKEN: 'ghp_other' } });
  hosts.push(host);
  const signIn = { ready: vi.fn(() => true), token: vi.fn(async () => ({ kind: 'token' as const, accessToken: 'ghu_mine', expiresIn: 28_000 })) };
  return { seen, host, signIn, provider: new CopilotProvider({ type: 'copilot' }, model, { host, signIn }) };
}
const hosts: CopilotHost[] = [];
afterEach(async () => { vi.useRealTimers(); await Promise.all(hosts.splice(0).map((host) => host.stop())); });
const user = (content: string): ConversationMessage => ({ role: 'user', content });

describe('CopilotProvider', () => {
  it('gives the model Cascade\'s instructions and tools and nothing else, and streams what it says', async () => {
    const { provider, seen, signIn } = fakeKit({ say: 'Hello, you there.' });
    const chunks: string[] = [];
    const result = await provider.generateStream({ systemPrompt: 'Be kind.', messages: [user('Hi')], tools }, (chunk) => chunks.push(chunk.text));
    expect(result).toMatchObject({ content: 'Hello, you there.', finishReason: 'stop', usage: { inputTokens: 100, outputTokens: 7, cachedInputTokens: 40, estimatedCostUsd: 0 } });
    expect(result.toolCalls).toBeUndefined();
    // What a helper of the kit's own might say is not the answer.
    expect(chunks.join('')).toBe('Hello, you there.');
    expect(seen.client).toMatchObject({ mode: 'empty', github: { useLoggedInUser: false } });
    expect(seen.options[0]).toMatchObject({ model: 'claude-x', systemMessage: { mode: 'replace', content: 'Be kind.' }, github: { telemetryEnabled: false }, state: { infiniteSessions: { enabled: false } } });
    expect(seen.options[0]!.tools).toEqual({ availableTools: ['custom:*'], definitions: [{ name: 'look', description: 'Looks.', parameters: tools[0]!.inputSchema, skipPermission: true, overridesBuiltInTool: true }] });
    expect(await seen.options[0]!.github.tokenProvider!()).toMatchObject({ accessToken: 'ghu_mine' });
    expect(signIn.token).toHaveBeenCalledTimes(2); // once before anything is asked, and once by the kit
    await vi.waitFor(() => expect(seen.deleted).toEqual(['s1']));
  });

  it('has no tools at all where Cascade gives none', async () => {
    const { provider, seen } = fakeKit({ say: 'ok' });
    await provider.generate({ messages: [user('Hi')] });
    expect(seen.options[0]!.tools).toEqual({ availableTools: [], definitions: [] });
  });

  it('hands over tools whose names GitHub uses for its own', async () => {
    const { provider, seen } = fakeKit({ say: 'ok' });
    await provider.generate({ messages: [user('What is new?')], tools: ['web_search', 'web_fetch', 'glob'].map((name) => ({ name, description: `Cascade's ${name}`, inputSchema: { type: 'object' as const, properties: {} } })) });
    expect(seen.options[0]!.tools.definitions.map((tool) => tool.description)).toEqual(["Cascade's web_search", "Cascade's web_fetch", "Cascade's glob"]);
  });

  it('hands tools to Cascade and their results back to the same conversation', async () => {
    const { provider, seen } = fakeKit({ say: 'Looking.', calls: [['c1', 'look', { at: 1 }], ['c2', 'look', { at: 2 }]] }, { say: 'Done.' });
    const messages = [user('Look twice')];
    const first = await provider.generate({ messages, tools });
    expect(first).toMatchObject({ content: 'Looking.', finishReason: 'tool_use', toolCalls: [{ id: 'c1', name: 'look', input: { at: 1 } }, { id: 'c2', name: 'look', input: { at: 2 } }] });
    const next = [...messages, { role: 'assistant' as const, content: first.content, toolCalls: first.toolCalls! }, { role: 'tool' as const, toolCallId: 'c1', content: 'one' }, { role: 'tool' as const, toolCallId: 'c2', content: '' }];
    expect(await provider.generate({ messages: next, tools })).toMatchObject({ content: 'Done.', finishReason: 'stop' });
    expect(seen.results).toEqual([['r-c1', 'one'], ['r-c2', '(no output)']]);
    // One conversation, asked once.
    expect(seen.options).toHaveLength(1);
    expect(seen.prompts).toEqual(['Look twice']);
  });

  it.each([
    ['something was said to it meanwhile', (m: ConversationMessage[]) => [...m, user('And hurry')]],
    ['what came before was shortened', (m: ConversationMessage[]) => [user('Look (short)'), ...m.slice(1)]],
    ['a result is missing', (m: ConversationMessage[]) => m.slice(0, -1)],
    ['a result has a picture in it', (m: ConversationMessage[]) => [...m.slice(0, -1), { ...m.at(-1)!, content: [{ type: 'image' as const, image: { type: 'base64' as const, data: 'AAAA', mimeType: 'image/png' as const } }] }]],
  ])('opens the conversation anew where %s', async (_, change) => {
    const { provider, seen } = fakeKit({ calls: [['c1', 'look', {}], ['c2', 'look', {}]] }, { say: 'Done.' });
    const messages = [user('Look')];
    const { toolCalls } = await provider.generate({ messages, tools });
    const next = change([...messages, { role: 'assistant', content: '', toolCalls: toolCalls! }, { role: 'tool', toolCallId: 'c1', content: 'one' }, { role: 'tool', toolCallId: 'c2', content: 'two' }]);
    expect((await provider.generate({ messages: next, tools })).content).toBe('Done.');
    expect(seen.options).toHaveLength(2);
    expect(seen.results).toEqual([]);
    // Whatever Cascade left out, each tool that was asked for has a result.
    const events = seen.imported[0]!;
    expect(events.filter((e) => e.type === 'tool.execution_complete').map((e) => (e.data as { toolCallId: string }).toolCallId)).toEqual(['c1', 'c2']);
  });

  it('opens it anew where the kit has let go of it, and not where GitHub refused', async () => {
    const lost = fakeKit({ calls: [['c1', 'look', {}]] }, { say: 'Done.' });
    const messages = [user('Look')];
    const after = (calls: NonNullable<Awaited<ReturnType<CopilotProvider['generate']>>['toolCalls']>): ConversationMessage[] => [...messages, { role: 'assistant', content: '', toolCalls: calls }, { role: 'tool', toolCallId: 'c1', content: 'one' }];
    const { toolCalls } = await lost.provider.generate({ messages, tools });
    lost.seen.refuseResults = true;
    expect((await lost.provider.generate({ messages: after(toolCalls!), tools })).content).toBe('Done.');
    expect(lost.seen.prompts).toEqual(['Look', GO_ON]);

    const spent = fakeKit({ calls: [['c1', 'look', {}]] }, { error: { errorType: 'quota', message: 'No more.' } }, { say: 'must not be asked' });
    const first = await spent.provider.generate({ messages, tools });
    await expect(spent.provider.generate({ messages: after(first.toolCalls!), tools })).rejects.toMatchObject({ kind: 'usage_limit' });
    expect(spent.seen.options).toHaveLength(1);
  });

  it('goes on after a tool that the kit answered itself, as there is none of that name', async () => {
    const { provider } = fakeKit({ unknownTool: 'nope' }, { say: 'Without it, then.' });
    expect(await provider.generate({ messages: [user('Hi')], tools })).toMatchObject({ content: 'Without it, then.', finishReason: 'stop', usage: { inputTokens: 200 } });
  });

  it('says when an answer was cut off', async () => {
    expect((await fakeKit({ say: 'And th', cut: true }).provider.generate({ messages: [user('Hi')] })).finishReason).toBe('length');
  });

  it('stops at once when told to, and closes the conversation', async () => {
    const { provider, seen } = fakeKit({ nothing: true });
    const stop = new AbortController();
    const asked = provider.generate({ messages: [user('Hi')], signal: stop.signal });
    setTimeout(() => stop.abort(), 10);
    await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen.aborted).toBe(1);
    await vi.waitFor(() => expect(seen.deleted).toEqual(['s1']));
  });

  it('asks nothing any more when it was stopped while the conversation was being opened', async () => {
    const { provider, seen } = fakeKit();
    const stop = new AbortController();
    seen.onOpen = () => stop.abort();
    await expect(provider.generate({ messages: [user('Hi')], signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect([seen.options.length, seen.prompts]).toEqual([1, []]);
    await vi.waitFor(() => expect(seen.deleted).toEqual(['s1']));
  });

  it('hands no result back when it was stopped while the tools ran', async () => {
    const { provider, seen } = fakeKit({ calls: [['c1', 'look', {}]] });
    const first = await provider.generate({ messages: [user('Hi')], tools });
    const stop = new AbortController();
    const rest = { messages: [user('Hi'), { role: 'assistant' as const, content: first.content, toolCalls: first.toolCalls! }, { role: 'tool' as const, content: 'seen', toolCallId: 'c1' }], tools, signal: stop.signal };
    const asked = provider.generate(rest);
    stop.abort(); // the runtime is being got hold of
    await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
    expect([seen.results, seen.prompts]).toEqual([[], ['Hi']]);
  });

  it('does not go on with a conversation once its sign-in is no longer the one it began with', async () => {
    const { provider, seen, signIn } = fakeKit({ calls: [['c1', 'look', {}]] });
    const first = await provider.generate({ messages: [user('Hi')], tools });
    signIn.token.mockRejectedValue(new CopilotError('another account', 'sign_in_required'));
    await expect(provider.generate({ messages: [user('Hi'), { role: 'assistant', content: first.content, toolCalls: first.toolCalls! }, { role: 'tool', content: 'seen', toolCallId: 'c1' }], tools })).rejects.toMatchObject({ kind: 'sign_in_required' });
    expect([seen.results, seen.prompts, seen.options.length]).toEqual([[], ['Hi'], 1]);
    await vi.waitFor(() => expect(seen.deleted).toEqual(['s1']));
  });

  it.each(['onOpen', 'onImport'] as const)('sends nothing when it is disconnected while the conversation is being made ready (%s)', async (when) => {
    const { provider, seen, signIn } = fakeKit();
    seen[when] = () => { signIn.ready.mockReturnValue(false); };
    await expect(provider.generate({ messages: [user('One'), { role: 'assistant', content: 'Two' }, user('Three')] })).rejects.toMatchObject({ kind: 'sign_in_required' });
    expect([seen.options.length, seen.prompts]).toEqual([1, []]);
    if (when === 'onOpen') expect(seen.imported).toEqual([]);
    await vi.waitFor(() => expect(seen.deleted).toEqual(['s1']));
  });

  it('hands back no further result when it is disconnected in between', async () => {
    const { provider, seen, signIn } = fakeKit({ calls: [['c1', 'look', {}], ['c2', 'look', {}]] });
    const first = await provider.generate({ messages: [user('Hi')], tools });
    seen.onResult = () => { signIn.ready.mockReturnValue(false); };
    const result = (toolCallId: string): ConversationMessage => ({ role: 'tool', content: `of ${toolCallId}`, toolCallId });
    await expect(provider.generate({ messages: [user('Hi'), { role: 'assistant', content: first.content, toolCalls: first.toolCalls! }, result('c1'), result('c2')], tools })).rejects.toMatchObject({ kind: 'sign_in_required' });
    // Nor is the conversation opened anew.
    expect([seen.results, seen.prompts, seen.options.length]).toEqual([[['r-c1', 'of c1']], ['Hi'], 1]);
  });

  it('never gives a conversation the token of a sign-in that came later', async () => {
    const { provider, seen, signIn } = fakeKit({ calls: [['c1', 'look', {}]] }, { say: 'anew' });
    const held = (accessToken: string) => ({ ready: () => true, token: async () => ({ kind: 'token' as const, accessToken, expiresIn: 28_000 }) });
    let now = held('ghu_a');
    Object.assign(signIn, { hold: () => now });
    const first = await provider.generate({ messages: [user('Hi')], tools });
    now = held('ghu_b');
    const next = await provider.generate({ messages: [user('Hi'), { role: 'assistant', content: first.content, toolCalls: first.toolCalls! }, { role: 'tool', content: 'seen', toolCallId: 'c1' }], tools });
    // The new run has a conversation of its own, and the old one keeps to its own account.
    expect([next.content, seen.results]).toEqual(['anew', []]);
    const tokenOf = async (i: number) => (await (seen.options[i]!.github as { tokenProvider: () => Promise<{ accessToken: string }> }).tokenProvider()).accessToken;
    expect([await tokenOf(0), await tokenOf(1)]).toEqual(['ghu_a', 'ghu_b']);
  });

  it('does not wait for ever for a kit that is gone, and starts another', async () => {
    vi.useFakeTimers();
    const { provider, seen } = fakeKit({ nothing: true }, { say: 'Back.' });
    seen.pingFails = true;
    const asked = provider.generate({ messages: [user('Hi')] });
    const failed = expect(asked).rejects.toMatchObject({ kind: 'unavailable', status: 503 });
    await vi.advanceTimersByTimeAsync(31_000);
    await failed;
    vi.useRealTimers();
    await vi.waitFor(() => expect(seen.stopped).toBe(1));
    expect((await provider.generate({ messages: [user('Hi')] })).content).toBe('Back.');
  });

  it('gives the runtime the way to the network, but no key and no other sign-in, in a folder that goes with it', async () => {
    const { provider, host, seen } = fakeKit({ say: 'ok' });
    await provider.generate({ messages: [user('Hi')] });
    const { env, baseDirectory } = seen.client!.runtime as { env: Record<string, string>; baseDirectory: string };
    expect(env).toMatchObject({ PATH: '/bin', HTTPS_PROXY: 'http://proxy', COPILOT_TELEMETRY_DISABLED: 'true', HOME: baseDirectory });
    expect(JSON.stringify(env)).not.toMatch(/sk-secret|ghp_other/);
    expect(path.dirname(baseDirectory)).toBe(os.tmpdir());
    expect(fs.existsSync(baseDirectory)).toBe(true);
    await host.stop();
    expect(fs.existsSync(baseDirectory)).toBe(false);
  });

  it('takes the runtime through the proxy that is set in Cascade, and starts it anew when that changes', async () => {
    const { provider, seen } = fakeKit();
    const envOf = (): Record<string, string> => (seen.client!.runtime as { env: Record<string, string> }).env;
    try {
      setProxySettings({ url: 'http://proxy.corp:8080', username: 'ann@corp', password: 'p:w/1 %', noProxy: 'intern.corp *.lan' });
      await provider.generate({ messages: [user('Hi')] });
      const first = seen.client;
      expect(envOf()).toMatchObject({ HTTPS_PROXY: 'http://ann%40corp:p%3Aw%2F1%20%25@proxy.corp:8080', HTTP_PROXY: 'http://ann%40corp:p%3Aw%2F1%20%25@proxy.corp:8080', NO_PROXY: 'localhost,127.0.0.1,::1,intern.corp,.lan' });
      await provider.generate({ messages: [user('Hi')] });
      expect(seen.client).toBe(first);
      setProxySettings(undefined);
      await provider.generate({ messages: [user('Hi')] });
      expect(seen.client).not.toBe(first);
      expect(envOf()['HTTPS_PROXY']).toBe('http://proxy'); // the environment's again
      expect(seen.stopped).toBe(1);
    } finally { setProxySettings(undefined); }
  });

  it.each(['restart', 'stop'] as const)('keeps the folder of a runtime that is started while the one before is still ending (%s)', async (how) => {
    const folders: string[] = [];
    let end!: () => void;
    const ended = new Promise<void>((done) => { end = done; });
    class CopilotClient {
      constructor(o: { runtime: { baseDirectory: string } }) { folders.push(o.runtime.baseDirectory); }
      start = async () => {}; stop = () => ended; forceStop = () => ended;
    }
    const host = new CopilotHost({ load: async () => ({ CopilotClient, RuntimeConnection: { forSpawnedStdio: (o: unknown) => o } }) as never, env: {} });
    hosts.push(host);
    const first = await host.use(async (client) => client);
    const ending = how === 'restart' ? host.restart(first) : host.stop();
    await new Promise((done) => setTimeout(done, 5));
    const second = await host.use(async (client) => client);
    expect(second).not.toBe(first);
    end();
    await ending;
    expect(folders.map((folder) => fs.existsSync(folder))).toEqual([false, true]);
    expect(await host.use(async (client) => client)).toBe(second);
    await host.stop();
    expect(folders.map((folder) => fs.existsSync(folder))).toEqual([false, false]);
  });

  it('lets the runtime go when nobody has needed it for ten minutes, and not while somebody does', async () => {
    vi.useFakeTimers();
    const { provider, host, seen } = fakeKit({ say: 'ok' });
    await provider.generate({ messages: [user('Hi')] });
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    let done = (): void => {};
    const using = host.use(() => new Promise<void>((r) => { done = r; }));
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(seen.stopped).toBe(0);
    done();
    await using;
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(seen.stopped).toBe(1);
  });

  it('lists what the plan offers, with no price, and thinks as hard as the model can', async () => {
    const { provider, seen } = fakeKit();
    expect(await provider.listModels()).toEqual([expect.objectContaining({ id: 'copilot:claude-x', name: 'Claude X', provider: 'copilot', baseModelId: 'claude-x', contextWindow: 90_000, maxOutputTokens: 8_000, isVisionCapable: true, supportsToolUse: true, pricingUnknown: false, inputCostPer1kTokens: 0 })]);
    await provider.generate({ messages: [user('Hi')], thinking: 'high' });
    expect(seen.options[0]!.inference).toEqual({ reasoningEffort: 'high' });
    expect(effortFor('off', ['low', 'high'])).toBe('low');
    expect(effortFor('medium', ['low', 'high'])).toBeUndefined();
    expect(effortFor('auto', ['low'])).toBeUndefined();
    expect(toModelInfo({ id: 'fusion' })).toEqual([]);
    expect(toModelInfo({ id: 'plain' })[0]).toMatchObject({ contextWindow: 128_000, isVisionCapable: false });
  });
});

describe('handOver', () => {
  const picture = { type: 'image' as const, image: { type: 'base64' as const, data: 'AAAA', mimeType: 'image/png' as const } };
  it('asks the last message, with all before it as it was', () => {
    const { system, events, prompt, attachments } = handOver({
      systemPrompt: 'S', images: [{ type: 'base64', data: 'BBBB', mimeType: 'image/jpeg' }, { type: 'url', data: 'https://x', mimeType: 'image/png' }],
      messages: [{ role: 'system', content: 'Also this' }, user('One'), { role: 'assistant', content: 'Two' }, { role: 'system', content: 'A note' }, { role: 'user', content: [{ type: 'text', text: 'Three' }, picture] }],
    });
    expect(system).toBe('S\n\nAlso this');
    expect(events.map((e) => [e.type, (e.data as { content?: string }).content])).toEqual([['user.message', 'One'], ['assistant.message', 'Two'], ['user.message', 'A note']]);
    expect(prompt).toBe('Three');
    expect(attachments.map((a) => a.data)).toEqual(['AAAA', 'BBBB']);
  });
  it('keeps what an earlier tool said where nobody knows any more who asked for it, and its pictures', () => {
    const { events, prompt, attachments } = handOver({ messages: [{ role: 'tool', toolCallId: 'gone', content: 'the result' }, { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'look', input: {} }] }, { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'seen' }, picture] }] });
    expect(events[0]).toEqual({ type: 'user.message', data: { content: 'The result of an earlier tool:\nthe result' } });
    expect(events.at(-1)).toEqual({ type: 'tool.execution_complete', data: { toolCallId: 'c1', success: true, result: { content: 'seen' } } });
    expect([prompt, attachments.length]).toEqual([GO_ON, 1]);
  });
});

describe('Copilot errors', () => {
  it.each([
    [{ errorType: 'quota', message: 'x' }, 'usage_limit', 'plan_blocked'], [{ statusCode: 402 }, 'usage_limit', 'plan_blocked'], [{ errorType: 'authorization' }, 'not_eligible', 'plan_blocked'], [{ errorType: 'policy' }, 'not_eligible', 'plan_blocked'],
    [{ errorType: 'authentication' }, 'sign_in_required', 'auth'], [{ errorType: 'rate_limit' }, 'rate_limit', 'rate_limit'], [{ errorType: 'context_limit' }, 'context_limit', 'context_length'], [{ statusCode: 503 }, 'unavailable', 'network'], [{ errorType: 'query', message: 'Odd' }, 'failed', 'unknown'],
  ])('%j is %s, and %s to the router', (data, kind, forRouter) => {
    const error = copilotErrorFrom(data);
    expect(error).toBeInstanceOf(CopilotError);
    expect(error.kind).toBe(kind);
    // A plan that is used up is never exchanged for a provider that costs money.
    expect(classifyProviderError(error).kind).toBe(forRouter);
  });
});
