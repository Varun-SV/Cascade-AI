// ─────────────────────────────────────────────
//  Cascade AI — A pinned model that can't be used is said, once per run
// ─────────────────────────────────────────────
//
// `models set t3 openai:gpt-9-imaginary` was accepted; at run time the model
// returned 404 and Cascade quietly fell back to gpt-6-luna. The user believed
// the pin was in force.

import { describe, expect, it, vi } from 'vitest';
import { CascadeRouter } from './index.js';
import { Cascade } from '../cascade.js';
import type { CascadeConfig, GenerateOptions, ModelInfo } from '../../types.js';

const model = (provider: string, id: string): ModelInfo => ({
  id, name: id, provider, contextWindow: 128_000, isVisionCapable: false, inputCostPer1kTokens: 0.0001,
  outputCostPer1kTokens: 0.0005, maxOutputTokens: 8_000, supportsStreaming: false, isLocal: false,
} as ModelInfo);

const IMAGINARY = model('openai', 'gpt-9-imaginary');
const LUNA = model('openai', 'gpt-6-luna');
const ok = { content: 'ok', finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 } };

async function pinnedRouter(pin: string) {
  const router = new CascadeRouter();
  (router as unknown as Record<string, unknown>)['detectAvailableProviders'] = vi.fn().mockResolvedValue(new Set());
  await router.init({ providers: [], models: {}, tools: { allowedTools: [] } } as unknown as CascadeConfig);
  const internals = router as unknown as {
    tierModels: Map<string, ModelInfo>;
    providers: Map<string, unknown>;
    pinnedTiers: Map<string, { pin: string; model: string }>;
    explicitTierModels: Set<string>;
    selector: { selectForTier: (tier: string) => ModelInfo | null; removeModel: (id: string) => void };
    deadModels: { record: () => boolean };
  };
  // What init() records for `models.t3` — the pin as written, and what it resolved to.
  internals.tierModels.set('T3', IMAGINARY);
  internals.explicitTierModels.add('T3');
  internals.pinnedTiers.set('T3', { pin, model: 'openai:gpt-9-imaginary' });
  internals.providers.set('openai:gpt-9-imaginary', { generate: async () => { throw Object.assign(new Error('404 The model `gpt-9-imaginary` does not exist'), { status: 404 }); } });
  internals.providers.set('openai:gpt-6-luna', { generate: async () => ok });
  internals.selector.selectForTier = () => LUNA;
  internals.selector.removeModel = () => {};
  internals.deadModels.record = () => true;
  const notices: Array<{ message: string }> = [];
  router.on('pin:unavailable', (e: { message: string }) => notices.push(e));
  return { router, internals, notices };
}

const ask: GenerateOptions = { messages: [{ role: 'user', content: 'hello' }] };

describe('a pinned model the account cannot use', () => {
  it('tells the user once per run, naming the pin, the reason and the model used instead', async () => {
    const { router, internals, notices } = await pinnedRouter('openai:gpt-9-imaginary');
    router.beginRun();
    await router.generate('T3', ask);
    expect(notices.map((n) => n.message)).toEqual([
      "T3 is pinned to openai:gpt-9-imaginary, which this account can't use (404: model not found); using openai:gpt-6-luna instead.",
    ]);
    expect(internals.tierModels.get('T3')).toBe(LUNA);
    // Another fallback from the pin in the same run (a concurrent worker that
    // met it too) adds nothing.
    const again = { tier: 'T3', from: 'openai:gpt-9-imaginary', to: 'openai:gpt-6-luna', reason: 'model not found' };
    router.emit('failover', again);
    expect(notices).toHaveLength(1);
    // A fallback from the model used instead is not about the pin.
    router.emit('failover', { ...again, from: 'openai:gpt-6-luna', to: 'anthropic:x' });
    expect(notices).toHaveLength(1);
    // The next run says it again.
    router.beginRun();
    router.emit('failover', again);
    expect(notices).toHaveLength(2);
  });

  it('names a pin with an unknown provider as the user wrote it', async () => {
    const { router, notices } = await pinnedRouter('nosuchprov:foo');
    router.beginRun();
    await router.generate('T3', ask);
    expect(notices[0]!.message).toMatch(/^T3 is pinned to nosuchprov:foo, which this account can't use/);
  });

  it('init() records the pin as the user wrote it', async () => {
    const router = new CascadeRouter();
    (router as unknown as Record<string, unknown>)['detectAvailableProviders'] = vi.fn().mockResolvedValue(new Set(['openai']));
    (router as unknown as Record<string, unknown>)['ensureProvider'] = () => undefined;
    await router.init({ providers: [], models: { t3: 'openai:gpt-9-imaginary' }, tools: { allowedTools: [] } } as unknown as CascadeConfig);
    const pinned = (router as unknown as { pinnedTiers: Map<string, unknown> }).pinnedTiers;
    expect(pinned.get('T3')).toEqual({ pin: 'openai:gpt-9-imaginary', model: 'openai:gpt-9-imaginary' });
    expect(pinned.has('T1')).toBe(false);
  });

  it('says nothing for a tier that was not pinned', async () => {
    const { router, internals, notices } = await pinnedRouter('openai:gpt-9-imaginary');
    internals.pinnedTiers.clear();
    router.beginRun();
    await router.generate('T3', ask);
    expect(notices).toEqual([]);
  });

  it('reaches the user through the run’s notices, and /why', async () => {
    const cascade = new Cascade({
      version: '1.0', providers: [], models: {}, tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false },
      hooks: {}, dashboard: { port: 4891, auth: false, teamMode: 'single' }, telemetry: { enabled: false },
      memory: { maxSessionMessages: 1000, autoSummarizeAt: 150000, retentionDays: 90 }, theme: 'cascade',
      workspace: { cascadeMdPath: 'CASCADE.md', configPath: '.cascade/config.json', keystorePath: '.cascade/keystore.enc', auditLogPath: '.cascade/audit.log' },
    } as unknown as CascadeConfig, process.cwd());
    await cascade.init();
    const seen: Array<{ kind: string; message: string }> = [];
    cascade.on('run:notice', (e) => seen.push(e));
    const message = "T3 is pinned to openai:gpt-9-imaginary, which this account can't use (404: model not found); using openai:gpt-6-luna instead.";
    (cascade as unknown as { router: CascadeRouter }).router.emit('pin:unavailable', { tier: 'T3', pinned: 'openai:gpt-9-imaginary', using: 'openai:gpt-6-luna', reason: 'model not found', message });
    expect(seen).toEqual([expect.objectContaining({ kind: 'pin-unavailable', message })]);
    expect(cascade.getDecisionLog().map((d) => d.detail)).toContain(message);
  });
});
