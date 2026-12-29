// ─────────────────────────────────────────────
//  Cascade AI — A trivial question costs one model call
// ─────────────────────────────────────────────
//
// Measured end to end: "When did the Berlin Wall fall?" took 4 model calls,
// 8.5 s and $0.0009 through Cascade, against 1 call, 1.8 s and $0.00001 for the
// bare model. The calls were the complexity classifier, the worker's answer,
// the worker's self-test of that answer, and the manager's summary of it (which
// also printed the answer twice). Here the real router counts every call a fake
// provider gets.

import { describe, expect, it } from 'vitest';
import { Cascade } from './cascade.js';
import type { CascadeConfig, ModelInfo } from '../types.js';

const MODEL = {
  id: 'fake-model', name: 'Fake', provider: 'anthropic', contextWindow: 200_000, maxOutputTokens: 8_000,
  inputCostPer1kTokens: 0.001, outputCostPer1kTokens: 0.001, isVisionCapable: false, supportsStreaming: false, isLocal: false,
} as unknown as ModelInfo;

const config = {
  version: '1.0', defaultIdentityId: 'default', providers: [], models: {},
  tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false },
  hooks: {}, dashboard: { port: 4891, auth: false, teamMode: 'single' }, telemetry: { enabled: false },
  memory: { maxSessionMessages: 1000, autoSummarizeAt: 150000, retentionDays: 90 },
  theme: 'cascade',
  workspace: { cascadeMdPath: 'CASCADE.md', configPath: '.cascade/config.json', keystorePath: '.cascade/keystore.enc', auditLogPath: '.cascade/audit.log' },
} as unknown as CascadeConfig;

function reply(content: string): string {
  if (/routing classifier/i.test(content)) return 'Moderate';
  if (content.startsWith('Self-test this output')) return '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}';
  if (content.startsWith('Decompose this section')) return '[]';
  return '1989';
}

async function counting() {
  const cascade = new Cascade(config, process.cwd());
  await cascade.init();
  const router = (cascade as unknown as { router: Record<string, unknown> }).router;
  for (const tier of ['T1', 'T2', 'T3']) (router['tierModels'] as Map<string, ModelInfo>).set(tier, MODEL);
  router['getModelForTier'] = () => MODEL;
  router['getTierModel'] = () => MODEL;
  const selector = (router['getSelector'] as () => Record<string, unknown>).call(router);
  selector['getCandidatesForTier'] = () => [MODEL];
  selector['selectForTier'] = () => MODEL;
  const calls: string[] = [];
  router['getProvider'] = () => ({
    generate: async (opts: { messages: Array<{ content: unknown }>; systemPrompt?: string }) => {
      const content = `${opts.systemPrompt ?? ''}\n${String(opts.messages[opts.messages.length - 1]?.content ?? '')}`;
      calls.push(content.slice(0, 120));
      const user = String(opts.messages[opts.messages.length - 1]?.content ?? '');
      return { content: reply(/routing classifier/i.test(content) ? content : user), finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } };
    },
  });
  return { cascade, calls };
}

describe('a short question is answered in one model call', () => {
  for (const prompt of ['When did the Berlin Wall fall?', 'What is the capital of Australia?', 'How many bones are in the human body?']) {
    it(`"${prompt}": one call, no classifier, no evaluator, the answer once`, async () => {
      const { cascade, calls } = await counting();
      const result = await cascade.run({ prompt, workspacePath: process.cwd() });
      expect(calls, calls.join('\n---\n')).toHaveLength(1);
      expect(calls[0]).not.toMatch(/routing classifier|Self-test/);
      expect(result.output).toBe('1989');
    });
  }

  it('with a project open it may be about that, so a worker looks; a greeting is still one call', async () => {
    const { cascade, calls } = await counting();
    await cascade.run({ prompt: 'How does the sign-in work?', workspacePath: process.cwd(), projectOpen: true });
    expect(calls.length).toBeGreaterThan(1);
    const again = await counting();
    await again.cascade.run({ prompt: 'thanks!', workspacePath: process.cwd(), projectOpen: true });
    expect(again.calls).toHaveLength(1);
  });

  it('a greeting is one call too', async () => {
    const { cascade, calls } = await counting();
    await cascade.run({ prompt: 'thanks!', workspacePath: process.cwd() });
    expect(calls).toHaveLength(1);
  });
});

describe('what counts as a short question', () => {
  const c = new Cascade(config, process.cwd()) as unknown as { looksLikeShortQuestion(p: string, h?: unknown[]): boolean; looksLikeConversational(p: string, h?: unknown[]): boolean };

  it('one short knowledge question, conversational (no classifier call)', () => {
    for (const p of ['When did the Berlin Wall fall?', 'Why is the sky blue?', 'Who wrote Middlemarch?']) {
      expect(c.looksLikeShortQuestion(p), p).toBe(true);
      expect(c.looksLikeConversational(p), p).toBe(true);
    }
  });

  it('not when it needs a tool, this project, live data, or is not one short question', () => {
    for (const p of [
      'What is in package.json?', 'Why does src/index.ts fail?', 'Can you fix the failing test?', 'What does this function do?',
      'What is the weather today?', 'What is the latest version of React?', 'Where are my notes?', 'Can you write a poem about cats?',
      'When did the Berlin Wall fall', 'When did it fall? And why?', 'Is the server running?',
      `Why ${'very '.repeat(20)}blue?`, 'Line one\nline two?',
    ]) expect(c.looksLikeShortQuestion(p), p).toBe(false);
  });

  it('in an ongoing conversation, not a question pointing back at it', () => {
    const history = [{ role: 'assistant', content: 'I updated the config.' }];
    expect(c.looksLikeShortQuestion('Did it work?', history)).toBe(false);
    expect(c.looksLikeShortQuestion('When did the Berlin Wall fall?', history)).toBe(true);
    // The classifier path sees the history too.
    expect(c.looksLikeConversational('Is it thread-safe?', history)).toBe(false);
  });

  it('not a fact that changes: the worker can look it up', () => {
    for (const p of [
      'Who is the CEO of OpenAI?', 'What is the population of India?', 'How much is an iPhone 17?',
      'Who won the 2026 World Cup?', 'Who is the president of France?', 'What is the newest Python release?',
    ]) expect(c.looksLikeShortQuestion(p), p).toBe(false);
  });
});

describe('a short question with an image', () => {
  it('goes to a worker that sees the image and is told where it is kept, not to the one-call answer', async () => {
    const { cascade } = await counting();
    const router = (cascade as unknown as { router: Record<string, unknown> }).router;
    const seen: Array<{ messages: Array<{ content: unknown }>; systemPrompt?: string }> = [];
    router['getProvider'] = () => ({
      generate: async (opts: { messages: Array<{ content: unknown }>; systemPrompt?: string }) => {
        seen.push(opts);
        return { content: 'A lizard, lower right.', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } };
      },
    });
    const photo = (await import('sharp')).default({ create: { width: 320, height: 240, channels: 3, background: '#686' } }).png().toBuffer();
    const data = (await photo).toString('base64');
    const result = await cascade.run({ prompt: 'Find the camouflaged animal in this picture.', images: [{ type: 'base64', data, mimeType: 'image/png' }], workspacePath: process.cwd() });
    expect(result.output).toMatch(/lizard/);
    const first = seen.find((c) => c.messages.some((m) => Array.isArray(m.content)))!;
    // No correction round: "this picture" is the one given, not a picture to make.
    expect(seen.some((c) => c.messages.some((m) => typeof m.content === 'string' && m.content.includes('asks for a visual')))).toBe(false);
    // The worker's first message: the request, which names the kept image, and the image itself.
    const content = first.messages.find((m) => Array.isArray(m.content))?.content as Array<{ type: string; text?: string }>;
    expect(content.map((b) => b.type)).toEqual(['text', 'image']);
    expect(content[0]!.text).toMatch(/\.cascade\/inputs\/[\w-]+\/image-1\.png \(320×240, attached\)/);
    expect(first.systemPrompt ?? '').not.toMatch(/fast mode/);
  });
});
