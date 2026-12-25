// Deciding how much of the hierarchy a request needs is a one-word answer. The strongest model
// gave it, so an everyday request waited 1.6 s for that word, and paid about ten times for it
// what the answer itself cost. The small models route as well: 41 and 42 of 42 varied requests
// against the strong one's 42, in 0.6 s.
import { describe, expect, it } from 'vitest';
import { Cascade } from './cascade.js';
import type { CascadeConfig, ModelInfo, ProviderConfig } from '../types.js';

const model = (id: string, provider = 'openai', more: Partial<ModelInfo> = {}): ModelInfo => ({
  id, name: id, provider, contextWindow: 200_000, maxOutputTokens: 8_000, inputCostPer1kTokens: 0.001,
  outputCostPer1kTokens: 0.001, isVisionCapable: false, supportsStreaming: false, isLocal: false, ...more,
} as ModelInfo);

const LAN: ProviderConfig = { type: 'openai-compatible', baseUrl: 'http://192.168.1.20:8000/v1' };
const ASK = 'implement the new caching layer for the parser module with thorough coverage';

/** Which models are asked how deep a run should go, in order, and what came of it. */
async function route(t1: ModelInfo, t3: ModelInfo, says: Record<string, string | Error>, more: { pinned?: string[]; providers?: ProviderConfig[] } = {}) {
  const cascade = new Cascade({
    version: '1.0', defaultIdentityId: 'default', providers: [], models: {}, tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false },
    telemetry: { enabled: false }, memory: { maxSessionMessages: 1000, autoSummarizeAt: 150000, retentionDays: 90 }, workspace: {},
  } as unknown as CascadeConfig, process.cwd());
  await cascade.init();
  const router = (cascade as unknown as { router: Record<string, unknown> }).router;
  (router['config'] as CascadeConfig).providers = more.providers ?? [];
  const tiers = router['tierModels'] as Map<string, ModelInfo>;
  tiers.set('T1', t1); tiers.set('T2', t1); tiers.set('T3', t3);
  for (const tier of more.pinned ?? []) (router['pinnedTiers'] as Map<string, unknown>).set(tier, { pin: tiers.get(tier)!.id, model: tiers.get(tier)!.id });
  const asked: string[] = [];
  router['getProvider'] = (m: ModelInfo) => ({
    generate: async () => { asked.push(m.id); const said = says[m.id] ?? 'Complex'; if (said instanceof Error) throw said; return { content: said, finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } }; },
  });
  const verdict = await (cascade as unknown as { determineComplexity(p: string, w: string): Promise<string> }).determineComplexity(ASK, '/dummy');
  return { asked, verdict };
}

describe('the model that decides how much a request needs', () => {
  it('is the small, quick one Cascade picked', async () => {
    expect(await route(model('strong'), model('small'), { small: 'Simple' })).toEqual({ asked: ['small'], verdict: 'Simple' });
  });

  it('gives way to the strong one when its answer cannot be read', async () => {
    expect(await route(model('strong'), model('small'), { small: 'Well, that depends on a few things.', strong: 'Moderate' })).toEqual({ asked: ['small', 'strong'], verdict: 'Moderate' });
  });

  it('gives way to the strong one when it fails, as when a long conversation does not fit it', async () => {
    const tooLong = Object.assign(new Error("This model's maximum context length is 128000 tokens. However, your messages resulted in 190000 tokens."), { status: 400 });
    expect(await route(model('strong'), model('small'), { small: tooLong, strong: 'Complex' })).toEqual({ asked: ['small', 'strong'], verdict: 'Complex' });
  });

  it('does not when it is the ChatGPT plan that refuses, and the strong one is paid for by the call', async () => {
    const limit = () => Object.assign(new Error('429 Too Many Requests'), { status: 429 });
    expect((await route(model('strong'), model('plan-small', 'chatgpt'), { 'plan-small': limit() })).asked).toEqual(['plan-small']);
    const tooLong = Object.assign(new Error("This model's maximum context length is 128000 tokens."), { status: 400 });
    expect((await route(model('plan-strong', 'chatgpt'), model('plan-small', 'chatgpt'), { 'plan-small': tooLong, 'plan-strong': 'Simple' })).asked).toEqual(['plan-small', 'plan-strong']);
  });

  it('does not when the run was stopped meanwhile', async () => {
    const stopped = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    expect((await route(model('strong'), model('small'), { small: stopped })).asked).toEqual(['small']);
  });

  it('is not a small model the user pinned, which they chose for other work', async () => {
    expect((await route(model('strong'), model('tiny'), { strong: 'Simple' }, { pinned: ['T3'] })).asked).toEqual(['strong']);
  });

  it('is still the small one when it is the strong model that is pinned', async () => {
    expect((await route(model('strong'), model('small'), { small: 'Simple' }, { pinned: ['T1'] })).asked).toEqual(['small']);
  });

  it('is not one elsewhere when the strong model runs on the user\'s own network: what they ask stays there', async () => {
    const own = model('own-strong', 'openai-compatible');
    expect((await route(own, model('small'), { 'own-strong': 'Simple' }, { providers: [LAN] })).asked).toEqual(['own-strong']);
  });

  it('is not a small model running locally, which may well ramble', async () => {
    expect((await route(model('strong'), model('llama3.2:3b', 'ollama', { isLocal: true }), { strong: 'Simple' })).asked).toEqual(['strong']);
  });

  it('is asked once when there is only one model', async () => {
    const only = model('only');
    expect((await route(only, only, { only: 'Hard to say.' })).asked).toEqual(['only']);
  });
});

describe('one short piece of writing', () => {
  const small = async (prompt: string) => {
    const cascade = new Cascade({
      version: '1.0', defaultIdentityId: 'default', providers: [], models: {}, tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false },
      telemetry: { enabled: false }, memory: {}, workspace: {},
    } as unknown as CascadeConfig, process.cwd());
    let asked = 0;
    (cascade as unknown as { router: unknown }).router = { quickTier: () => 'T1', generate: async () => { asked += 1; return { content: 'Moderate', finishReason: 'stop' }; } };
    const verdict = await (cascade as unknown as { determineComplexity(p: string, w: string): Promise<string> }).determineComplexity(prompt, '/dummy');
    return asked === 0 && verdict === 'Simple';
  };

  it.each([
    'Write a short, polite email to my landlord about a broken heater.',
    'write an email to my boss asking for leave on friday',
    'Please draft a WhatsApp message inviting my cousins to dinner on Sunday',
    'Can you write a 4-line birthday poem for my sister who loves cats?',
    'Help me write a cover letter for a junior data analyst job. I know SQL, Excel and a bit of Python.',
    'Write a Python function that merges two sorted lists, and explain how it works.',
    'Write a SQL query that returns the top 5 customers by total order value for each month.',
    'Write a regex that matches Indian mobile numbers with an optional +91, and give three examples.',
    'compose a reply saying I will join the call at 4',
    'Rewrite this sentence to sound more confident: I think maybe we could try the new design.',
  ])('is one agent\'s work, without asking a model: %s', async (prompt) => { expect(await small(prompt)).toBe(true); });

  it.each([
    'Write a blog post about remote work and three social posts promoting it, each in a different tone.',
    "Write a beginner's guide to composting, plus a separate one-page cheat sheet made from it.",
    'Write an email sequence, a landing page and ad copy for our launch.',
    'Write a letter to the council, after you research the traffic rules in three cities and cite the sources.',
    'Write an email campaign for our shop with a calendar and a report on competitors.',
    'Write a function in src/parser.ts that handles nested quotes, and fix the failing tests.',
    'Write a message queue service with a REST API, a dashboard and a Postgres database.',
    'Draft a note for every customer in customers.csv',
    'Write a summary of the whole codebase and update the docs.',
    'Write the backend for a booking platform',
    'Research the best phones and write a short message about them',
    'Write an email to the team, build the dashboard it mentions and deploy it.',
  ])('is not a bigger job that mentions one: %s', async (prompt) => { expect(await small(prompt)).toBe(false); });

  it('is not a long brief', async () => {
    expect(await small(`Write an email to my landlord. ${'It should mention the heater, the window and the lift, and when each of them broke. '.repeat(6)}`)).toBe(false);
  });
});
