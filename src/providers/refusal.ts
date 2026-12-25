import type { ProviderConfig, ProviderType } from '../types.js';

const NAMES: Record<ProviderType, string> = {
  openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini', azure: 'Azure OpenAI',
  ollama: 'Ollama', chatgpt: 'The ChatGPT plan', 'openai-compatible': 'The OpenAI-compatible endpoint',
};

/** A provider as the person knows it: the name they gave it, or its own. */
export function providerName(cfg: Pick<ProviderConfig, 'type' | 'label' | 'baseUrl'>): string {
  if (cfg.label?.trim()) return cfg.label.trim();
  if (cfg.type === 'openai-compatible' && cfg.baseUrl) {
    try { return new URL(cfg.baseUrl).host; } catch { /* not an address: named by its kind */ }
  }
  return NAMES[cfg.type] ?? cfg.type;
}

/**
 * Why a provider can't be used, for the person who set it up. What it says about a refused key is
 * left out: it quotes the key back, in part, and this ends up in a chat and in the server's log.
 */
export function refusal(cfg: Pick<ProviderConfig, 'type' | 'label' | 'baseUrl'>, status: number | undefined, said: string): string {
  const name = providerName(cfg);
  let reason = said.trim().slice(0, 200);
  while (reason.endsWith('.')) reason = reason.slice(0, -1);
  if (status === 401) return `${name} refused the API key. Check in Settings > Providers that it was copied in full and is still active.`;
  if (status === 403) return `${name} refused access${reason ? `: ${reason}` : ''}.`;
  if (status) return `${name} answered with an error (HTTP ${status})${reason ? `: ${reason}` : ''}.`;
  return `${name} could not be reached${reason ? ` (${reason})` : ''}.`;
}

/** Not one configured provider can be used, so a run can't start. `code` is for a host that offers a way to fix it. */
export class NoUsableProviderError extends Error {
  readonly code = 'NO_USABLE_PROVIDER';
  constructor(message: string) { super(message); this.name = 'NoUsableProviderError'; }
}
