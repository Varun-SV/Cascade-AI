import type { CascadeConfig, ProviderConfig } from '../../types.js';
import { applyProviderCredential } from '../../config/credential-write.js';
import { sameCredentialEndpoint } from '../../config/endpoint-identity.js';
import { loadGlobalCredentials } from '../../config/global-credentials.js';
import { globalDir } from '../../config/project-state.js';
import { stripTrailingSlashes } from '../../utils/net.js';

export type EndpointProvider = 'azure' | 'openai-compatible';

export interface EndpointInput {
  baseUrl: string;
  apiKey: string;
  deploymentName?: string;
  apiVersion?: string;
}

function endpoint(type: EndpointProvider, value: string): string {
  const raw = value.trim();
  // URL accepts missing slashes, removes some whitespace and drops an
  // empty query or fragment. Reject those before normalizing the URL.
  if (!/^https?:\/\/[^/]/i.test(raw) || /[\s\\?#\p{Cc}\p{Cf}]/u.test(raw) ||
      raw.split('/')[2]?.includes('@') || !URL.canParse(raw)) {
    throw new Error('Enter an HTTP or HTTPS endpoint URL without credentials, a query or a fragment.');
  }
  const url = new URL(raw);
  // The loader reads this host as a legacy OpenRouter entry.
  if (type === 'openai-compatible' && url.hostname === 'openrouter.ai') {
    throw new Error('Use the OpenRouter setting for this endpoint.');
  }
  return stripTrailingSlashes(url.href);
}

/** The key store and router identify compatible servers by type alone,
 * and Azure deployments by name. Never replace a different destination. */
function match(rows: ProviderConfig[], type: EndpointProvider, baseUrl: string, deployment?: string): ProviderConfig | undefined {
  const same = (p: ProviderConfig) => sameCredentialEndpoint(type, p.baseUrl, baseUrl);
  const matches = rows.filter((p) => p.type === type && (type !== 'azure' ||
    (p.deploymentName?.trim() === deployment || (!p.deploymentName?.trim() && same(p)))));
  const [prior] = matches;
  if (matches.length > 1 || (prior && (!same(prior) || (type === 'azure' && prior.deploymentName !== deployment)))) {
    throw new Error(type === 'azure'
      ? 'Azure deployment conflict. Check for duplicates and use the exact deployment name and resource URL.'
      : 'Only one OpenAI-compatible endpoint can be saved. Use its existing URL or remove the old endpoint first.');
  }
  return prior;
}

export function setEndpointProvider(config: CascadeConfig, type: EndpointProvider, input: EndpointInput): void {
  if (typeof input?.baseUrl !== 'string' || typeof input.apiKey !== 'string' ||
      (input.deploymentName !== undefined && typeof input.deploymentName !== 'string') ||
      (input.apiVersion !== undefined && typeof input.apiVersion !== 'string')) {
    throw new Error('Check the endpoint settings.');
  }
  const baseUrl = endpoint(type, input.baseUrl);
  const apiKey = input.apiKey.trim();
  if (/[^\x21-\x7e]/.test(apiKey)) throw new Error('Enter an API key without spaces or control characters.');
  const deployment = input.deploymentName?.trim();
  const version = input.apiVersion?.trim();
  if (type === 'azure') {
    if (!deployment || !/^[a-z0-9][a-z0-9_.-]*$/i.test(deployment)) throw new Error('Enter a valid Azure deployment name.');
    if (version && !/^(?:\d{4}-\d{2}-\d{2}(?:-preview)?|v1|preview)$/.test(version)) {
      throw new Error('Enter an Azure API version such as 2024-12-01-preview, or leave it blank.');
    }
    if (!apiKey) throw new Error('Enter the API key for this Azure deployment.');
  }

  const prior = match(config.providers, type, baseUrl, deployment);
  // A project override may hide a different machine-wide endpoint. Saving
  // the project also writes to this store, so check both before editing.
  const shared = match(loadGlobalCredentials(globalDir()), type, baseUrl, deployment);
  if (shared && !prior) throw new Error('The provider settings changed elsewhere. Reload Cascade and try again.');
  if (prior && !apiKey) return; // A blank compatible key keeps the exact endpoint's key.
  const next: ProviderConfig = { ...prior, type, baseUrl };
  if (type === 'azure') {
    next.deploymentName = deployment;
    if (version) next.apiVersion = version;
  }
  if (apiKey) {
    // The shared writer targets the first row by type. Give it only the
    // selected copy, so a sibling deployment can never receive this key.
    applyProviderCredential([next], type, apiKey, { kind: 'at', baseUrl });
    delete next.credentialSource;
  }
  config.providers = prior ? config.providers.map((p) => p === prior ? next : p) : [...config.providers, next];
}
