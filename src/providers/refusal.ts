import type { ProviderConfig, ProviderType } from '../types.js';

const NAMES: Record<ProviderType, string> = {
  openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini', azure: 'Azure OpenAI',
  huggingface: 'Hugging Face', openrouter: 'OpenRouter', ollama: 'Ollama', chatgpt: 'The ChatGPT plan', copilot: 'GitHub Copilot', 'openai-compatible': 'The OpenAI-compatible endpoint',
};

/** Where keys are set, unless the app says what it calls the place (`CascadeConfig.keysPlace`). */
export const KEYS_PLACE = 'Settings > Providers';

type Provider = Pick<ProviderConfig, 'type' | 'label' | 'baseUrl'>;
/** How a provider answered its availability check: an HTTP status, or none at all. */
type Answer = number | 'no-key' | 'no-access' | 'unclear' | undefined;

/** An address without the user name, password or query it may carry. */
function hostOf(address: string | undefined): string | undefined {
  try { return address ? new URL(address).host : undefined; } catch { return undefined; }
}

/** A provider as the person knows it: the name they gave it, or its own. */
export function providerName(cfg: Provider): string {
  return cfg.label?.trim() || (cfg.type === 'openai-compatible' && hostOf(cfg.baseUrl)) || NAMES[cfg.type] || cfg.type;
}

/**
 * Why a provider can't be used, for the person who set it up, by how it answered. Never in its own
 * words: they can quote back the key they were sent, and this ends up in a chat and in the server's log.
 */
export function refusal(cfg: Provider, status: Answer, keysPlace = KEYS_PLACE): string {
  const name = providerName(cfg);
  if (status === 'no-key') return `${name} has no API key. Add it in ${keysPlace}.`;
  if (status === 'unclear') return `${name} did not answer as it should: the key, the address or the deployment may be wrong. Check it in ${keysPlace}.`;
  if (status === 401) return `${name} refused the API key. Check in ${keysPlace} that it was copied in full and is still active.`;
  if (status === 403 || status === 'no-access') return `${name} refused access${status === 403 ? ' (HTTP 403)' : ''}. The key may not be allowed to use this, or your region may not be supported. Check it in ${keysPlace}.`;
  if (status === 429) return `${name} is turning requests away for now (HTTP 429). Try again in a minute.`;
  if (status && status >= 500) return `${name} is having problems of its own (HTTP ${status}). Try again in a minute.`;
  if (status) return `${name} answered with an error (HTTP ${status}). Check it in ${keysPlace}.`;
  const at = hostOf(cfg.baseUrl);
  return `${name} could not be reached${at && at !== name ? ` at ${at}` : ''}. Check it in ${keysPlace}.`;
}

/** A provider that can't be used, by how it answered its availability check. */
export class NotAvailableError extends Error {
  constructor(cfg: Provider, readonly status: Answer, cause?: unknown) {
    super(refusal(cfg, status), { cause });
    this.name = 'NotAvailableError';
  }
}

/** Not one configured provider can be used, so a run can't start. `code` is for a host that offers a way to fix it. */
export class NoUsableProviderError extends Error {
  readonly code = 'NO_USABLE_PROVIDER';
  constructor(message: string) { super(message); this.name = 'NoUsableProviderError'; }
}
