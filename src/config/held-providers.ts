// ─────────────────────────────────────────────
//  Cascade AI — Providers that came with a project, until the user says yes
// ─────────────────────────────────────────────
//
//  A provider in a legacy `.cascade/` says where prompts, files and keys go.
//  A cloned repository can ship that folder (imported-state.ts), so its author
//  may have said it: a key in the environment would be sent to the endpoint it
//  names, and a key it carries would become every project's.
//
//  Taking the endpoint off instead would only point the same leak the other
//  way — a key exported for the user's gateway would go to the provider's
//  public host. So the whole row is set aside, in a file of its own in the
//  state folder, and neither it nor an environment key of its type is used
//  until the user has said yes or no (ConfigManager.answerHeldProviders).

import fs from 'node:fs';
import type { ProviderConfig } from '../types.js';
import { printable } from '../utils/printable.js';
import { isLoopbackHost } from '../utils/proxy.js';
import { credentialEndpointIdentity, hasDefaultEndpoint } from './endpoint-identity.js';
import { stripRevokedCredentials } from './revoked-credentials.js';
import { ProviderConfigSchema } from './schema.js';

/** Whether an address is this machine's own, where nothing sent leaves it. */
export function isThisMachine(url: string): boolean {
  try { return isLoopbackHost(new URL(url).hostname); } catch { return false; }
}

/** Whether a row that came with a project has to wait for the user, given the machine-wide providers. */
function needsAnswer(row: ProviderConfig, known: ProviderConfig[]): boolean {
  // A dead subscription token is taken off by the load that follows.
  const [live] = stripRevokedCredentials([row]).kept;
  if (!live) return false;
  const url = live.baseUrl?.trim();
  // A model server on this computer, as Ollama or LM Studio. Not one that
  // takes a key: the user's would go to whatever listens there, or the
  // project's become every project's.
  if (url && isThisMachine(url) && (live.type === 'ollama' || live.type === 'openai-compatible') && !live.apiKey && !live.authToken) return false;
  const endpoint = credentialEndpointIdentity(live.type, url);
  const publicHost = hasDefaultEndpoint(live.type) && endpoint === credentialEndpointIdentity(live.type);
  const asks = (!!url && !publicHost) || !!live.apiKey || !!live.authToken || live.privateNetwork === true;
  if (!asks) return false;
  // One the user already has says nothing new: earlier versions kept every
  // key and endpoint machine-wide too, so most upgraders are not asked.
  return !known.some((k) => k.type === live.type
    && credentialEndpointIdentity(k.type, k.baseUrl) === endpoint
    && (!live.apiKey || live.apiKey === k.apiKey)
    && (!live.authToken || live.authToken === k.authToken)
    && (live.privateNetwork !== true || k.privateNetwork === true)
    // Said to be free, a paid endpoint would run past the user's budget.
    && (live.local !== true || k.local === true));
}

/** Take the rows that wait for the user out of a config, as parsed from its file, and return them. */
export function takeHeldProviders(config: unknown, known: ProviderConfig[]): ProviderConfig[] {
  const rows = (config as { providers?: unknown } | null | undefined)?.providers;
  if (!Array.isArray(rows)) return [];
  // One the schema refuses is a retired type, which the load takes out: cleanImportedConfig drops the rest.
  const held = rows.filter((row) => ProviderConfigSchema.safeParse(row).success && needsAnswer(row as ProviderConfig, known)) as ProviderConfig[];
  if (held.length) (config as { providers: unknown[] }).providers = rows.filter((row) => !held.includes(row as ProviderConfig));
  return held;
}

/** The rows waiting in `file`. */
export function heldProviders(file: string): ProviderConfig[] {
  let rows: unknown;
  try { rows = JSON.parse(fs.readFileSync(file, 'utf-8')); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`Could not read the providers waiting for your answer in ${file} (${(err as Error).message}). Fix that, or delete the file to do without them.`);
  }
  return Array.isArray(rows) ? rows.filter((r) => ProviderConfigSchema.safeParse(r).success) as ProviderConfig[] : [];
}

/** What is waiting, and how to answer. */
export function waitingNotice(held: ProviderConfig[]): string {
  return `This project's .cascade/ folder came with model providers that are not used until you allow them, because a cloned project can ship them: ${held.map(describeProvider).join('; ')}. `
    + 'Answer when Cascade asks as it starts, or with: cascade providers allow (or remove).';
}

/** Providers wait for the user, and there is nobody to ask: a run without them would not be the one that was meant. */
export class ProvidersWaitingError extends Error {
  constructor(held: ProviderConfig[]) {
    super(`Cascade did not run. ${waitingNotice(held)}`);
    this.name = 'ProvidersWaitingError';
  }
}

/** Put the rows the user said yes to into a config, in place of its own rows of the same types. */
export function acceptProviders(config: Record<string, unknown>, held: ProviderConfig[]): void {
  const types = new Set(held.map((p) => p.type));
  const own = Array.isArray(config['providers']) ? config['providers'] as ProviderConfig[] : [];
  // Azure has a row for each deployment, so others may stand beside these.
  config['providers'] = [...held, ...own.filter((p) => p?.type === 'azure'
    ? !held.some((h) => h.type === 'azure' && h.deploymentName === p.deploymentName)
    : !types.has(p?.type))];
}

/** Take out the model pins that name a provider the user said no to, which would fail every run. */
export function dropPinsOf(config: Record<string, unknown>, held: ProviderConfig[]): void {
  const models = config['models'];
  if (typeof models !== 'object' || models === null) return;
  const own = Array.isArray(config['providers']) ? config['providers'] as ProviderConfig[] : [];
  const gone = held.map((p) => p.type).filter((type) => !own.some((p) => p?.type === type));
  for (const [tier, pin] of Object.entries(models)) {
    if (typeof pin === 'string' && gone.some((type) => pin.startsWith(`${type}:`))) delete (models as Record<string, unknown>)[tier];
  }
}

/** A row in the words of the question: where it sends, and what else there is to know. Never its key. */
export function describeProvider(p: ProviderConfig): string {
  let at = p.baseUrl?.trim() ?? '';
  try {
    const url = new URL(at);
    url.username = ''; url.password = '';
    at = url.href.replace(/^([^?#]*)[?#].*$/, '$1');
  } catch { /* shown as it is */ }
  return [
    `${p.type}${p.deploymentName ? ` (${printable(p.deploymentName)})` : ''}${at ? ` at ${printable(at, 300)}` : ''}`,
    ...(p.apiKey || p.authToken ? ['with a key of its own'] : []),
    ...(p.privateNetwork ? ['said to be on your private network'] : []),
  ].join(', ');
}
