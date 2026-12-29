// The whole engine with a stand-in for the models: a test says what each kind of call answers, and
// sees all that was asked.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { Cascade } from '../cascade.js';
import type { SteerUpdate } from '../steering/steering.js';
import type { CascadeConfig, CascadeRunResult, ModelInfo, SkillOffer, ToolCall } from '../../types.js';

export const model = (id: string): ModelInfo => ({
  id, name: id, provider: 'openai', contextWindow: 200_000, maxOutputTokens: 8_000, inputCostPer1kTokens: 0.001,
  outputCostPer1kTokens: 0.001, isVisionCapable: false, supportsStreaming: false, supportsToolUse: true, isLocal: false,
} as ModelInfo);

const KINDS = {
  sort: 'A team is working on a request', plan: 'Analyze this task and create an execution plan', review: 'You check finished work against', verdict: 'You stopped before your verdict',
  compile: 'Compile a final, coherent response', compose: 'Write the final answer', check: 'Self-test this output', adjust: 'While your team works on this section',
  recover: 'These pieces of work', tests: 'Before anyone builds this, write the acceptance tests', split: 'Decompose this section', skills: 'Which of the skills does this request call for?', runs: 'Does this request need something to be run?', summary: 'Summarize these T3', facts: 'Extract durable project facts',
} as const;
type Kind = keyof typeof KINDS | 'work';
export interface Ask { kind: Kind; text: string; all: string; /** What it is told of its part. */ system: string; model: string; nth: number; maxTokens?: number; tools?: string[] }
export type Say = string | { content?: string; toolCalls: ToolCall[] };
export type Script = Partial<Record<Kind, (ask: Ask) => Say | Promise<Say>>>;

export const PASS = '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":""}';
export const FAIL = (notes: string) => `{"completeness":"fail","correctness":"pass","compliance":"pass","notes":"${notes}"}`;
const USUAL: Record<Kind, (ask: Ask) => Say> = {
  sort: () => '{"kind":"change","for":["api"]}', plan: () => plan(), review: () => 'APPROVED', verdict: () => 'APPROVED', compile: () => 'THE ANSWER', compose: () => 'THE ANSWER',
  check: () => PASS, adjust: () => 'no idea', recover: () => 'no idea', split: () => '[]', summary: (a) => `Summary of ${/section "([^"]+)"/.exec(a.text)?.[1]}`, facts: () => '[]', tests: () => '{"skip":true}', skills: () => '{"skills":[]}', runs: () => '{"use":"none"}',
  work: (a) => `draft ${a.nth}`,
};

export const piece = (id: string, more: Record<string, unknown> = {}) => ({ subtaskId: id, subtaskTitle: `Do ${id}`, description: `Do ${id}`, expectedOutput: 'x', constraints: [], peerT3Ids: [], dependsOn: [], ...more });
export const section = (id: string, title: string, pieces = [piece(`${id}-work`)], more: Record<string, unknown> = {}) =>
  ({ sectionId: id, sectionTitle: title, description: `Do the ${title}`, expectedOutput: 'x', constraints: [], dependsOn: [], t3Subtasks: pieces, ...more });
export const plan = (sections = [section('api', 'Backend'), section('docs', 'Docs')]) => JSON.stringify({ complexity: 'Complex', reasoning: 'two parts', sections });
/** A promise the test settles when it likes. */
export function gate<T = void>() {
  let open!: (v: T) => void;
  const passed = new Promise<T>((r) => { open = r; });
  return { passed, open };
}

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

export async function start(forceTier: 'T1' | 'T2' | 'T3', script: Script, more: { prompt?: string; config?: Record<string, unknown>; signal?: AbortSignal; local?: boolean; hold?: boolean; skills?: SkillOffer[]; /** One that is there already, for a next run in it. */ dir?: string } = {}) {
  const dir = more.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-steer-'));
  if (!more.dir) dirs.push(dir);
  const cascade = new Cascade({
    version: '1.0', defaultIdentityId: 'default', providers: [], models: {}, routing: { forceTier }, impliedRequirements: false, acceptanceChecks: false,
    tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools: [] },
    telemetry: { enabled: false }, memory: { maxSessionMessages: 1000, autoSummarizeAt: 150000, retentionDays: 90 }, workspace: {}, rateLimits: { providerTpm: { openai: 1e9 } }, ...more.config,
  } as unknown as CascadeConfig, dir);
  await cascade.init();
  const router = (cascade as unknown as { router: Record<string, unknown> }).router;
  const tiers = router['tierModels'] as Map<string, ModelInfo>;
  tiers.set('T1', model('strong')); tiers.set('T2', model('middle')); tiers.set('T3', model('small'));
  // A model on the user's own machine beside the others, for files that may not leave it.
  if (more.local) Object.assign(router, { getPrivateModel: () => ({ ...model('own'), isLocal: true }), isPrivateModel: (m: ModelInfo) => m.isLocal, ensureProvider: () => {} });
  const asked: Ask[] = [];
  const waiting: Array<{ fits: (a: Ask) => boolean; seen: (a: Ask) => void }> = [];
  router['getProvider'] = (m: ModelInfo) => ({
    generate: async (options: { messages: Array<{ role: string; content: unknown }>; systemPrompt?: string; maxTokens?: number; tools?: Array<{ name: string }> }) => {
      const texts = options.messages.map((x) => (typeof x.content === 'string' ? x.content : JSON.stringify(x.content)));
      const text = texts.at(-1)!;
      const kind = (Object.keys(KINDS) as Array<keyof typeof KINDS>).find((k) => text.startsWith(KINDS[k])) ?? 'work';
      const ask: Ask = { kind, text, all: texts.join('\n---\n'), system: options.systemPrompt ?? '', model: m.id, nth: asked.filter((a) => a.kind === kind).length + 1, maxTokens: options.maxTokens, tools: options.tools?.map((t) => t.name) };
      asked.push(ask);
      for (const w of [...waiting]) if (w.fits(ask)) { waiting.splice(waiting.indexOf(w), 1); w.seen(ask); }
      const said = await (script[kind] ?? USUAL[kind])(ask);
      const { content = '', toolCalls = [] } = typeof said === 'string' ? { content: said } : said;
      return { content, toolCalls, finishReason: toolCalls.length ? 'tool_use' : 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 } };
    },
  });
  const updates: SteerUpdate[] = [];
  cascade.on('steer', (u: SteerUpdate) => updates.push(u));
  const actions: string[] = [];
  cascade.on('tier:status', (e: { role?: string; currentAction?: string }) => { if (e.role === 'T1' && e.currentAction) actions.push(e.currentAction); });
  const run: Promise<CascadeRunResult> = more.hold ? new Promise(() => {}) : cascade.run({ prompt: more.prompt ?? 'Build me a small web service in Go, with documentation', approvalCallback: async () => ({ approved: true, always: true }), ...(more.signal ? { signal: more.signal } : {}), ...(more.skills ? { skills: more.skills } : {}) });
  run.catch(() => undefined);
  return {
    cascade, dir, run, asked, updates, actions, router,
    /** The next call like this, once it is made (or the one already made). */
    when: (kind: Kind, fits: (a: Ask) => boolean = () => true): Promise<Ask> => {
      const already = asked.find((a) => a.kind === kind && fits(a));
      return already ? Promise.resolve(already) : new Promise((seen) => waiting.push({ fits: (a) => a.kind === kind && fits(a), seen }));
    },
    of: (kind: Kind, fits: (a: Ask) => boolean = () => true) => asked.filter((a) => a.kind === kind && fits(a)),
    states: (id?: string) => updates.filter((u) => !id || u.id === id).map((u) => u.status),
  };
}

/** A call that has this in it, whichever message. */
export const about = (what: string) => (a: Ask) => a.all.includes(what);
