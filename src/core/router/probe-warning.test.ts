// ─────────────────────────────────────────────
//  Cascade AI — No warning about a provider the user never configured
// ─────────────────────────────────────────────
//
// `[router] provider "ollama" is not available…` printed on every run, for
// the bare Ollama entry Cascade adds by itself, which the user never set up.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { CascadeRouter, isImplicitDefaultProvider } from './index.js';
import type { ProviderConfig } from '../../types.js';

function probing(down: Set<string>) {
  const router = new CascadeRouter();
  const r = router as unknown as Record<string, unknown>;
  r['getAnyModelForProvider'] = (type: string) => ({ id: `${type}-model`, provider: type });
  r['createProvider'] = (cfg: ProviderConfig) => ({ isAvailable: async () => !down.has(cfg.type) });
  const detect = (configs: ProviderConfig[]) =>
    (r['detectAvailableProviders'] as (c: ProviderConfig[]) => Promise<Set<string>>).call(router, configs);
  return { router, detect };
}

afterEach(() => vi.restoreAllMocks());

describe('provider probe warnings', () => {
  it('stays silent about the default Ollama entry when another provider is configured', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { router, detect } = probing(new Set(['ollama']));
    const available = await detect([{ type: 'openai', apiKey: 'sk-test' } as ProviderConfig, { type: 'ollama' } as ProviderConfig]);
    expect([...available]).toEqual(['openai']);
    expect(warn).not.toHaveBeenCalled();
    // Still known, for the surfaces that explain a run with no model.
    expect(router.providerProbeFailures().map((f) => f.provider)).toEqual(['ollama']);
  });

  it('warns about an Ollama the user configured themselves', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { detect } = probing(new Set(['ollama']));
    await detect([{ type: 'openai', apiKey: 'sk-test' } as ProviderConfig, { type: 'ollama', baseUrl: 'http://gpu-box:11434', label: 'Ollama endpoint 1' } as ProviderConfig]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('provider "ollama" is not available'));
  });

  it('warns when the default Ollama is the only provider there is', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { detect } = probing(new Set(['ollama']));
    await detect([{ type: 'ollama' } as ProviderConfig]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('warns about any other configured provider', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { detect } = probing(new Set(['openai']));
    await detect([{ type: 'openai', apiKey: 'sk-bad' } as ProviderConfig, { type: 'ollama' } as ProviderConfig]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('provider "openai" is not available'));
  });

  it('tells the bare default entry from a configured one', () => {
    expect(isImplicitDefaultProvider({ type: 'ollama' } as ProviderConfig)).toBe(true);
    expect(isImplicitDefaultProvider({ type: 'ollama', baseUrl: undefined } as ProviderConfig)).toBe(true);
    expect(isImplicitDefaultProvider({ type: 'ollama', baseUrl: 'http://localhost:11434' } as ProviderConfig)).toBe(false);
    expect(isImplicitDefaultProvider({ type: 'openai' } as ProviderConfig)).toBe(false);
  });
});
