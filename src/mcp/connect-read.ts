import { workApp } from '../connections/catalog.js';
import { startWorkHere } from '../connections/native.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { CascadeConfig } from '../types.js';
import { uniqueMcpServerName, removeMcpServerDenials } from '../tools/tool-name.js';
import { readConnection } from './directory.js';
import { connectMcpWithLoopbackOAuth, FileMcpOAuthStore } from './oauth.js';

/** One named read connection per app in this workspace. The storage key
 * belongs to this grant, independent of display names and other workspaces. */
export async function connectReadApp(
  config: CascadeConfig, id: string, directory: string, openUrl: (url: string) => void | Promise<void>,
  save: () => Promise<void>, signal?: AbortSignal,
): Promise<string> {
  const preset = readConnection(id);
  if (!preset) throw new Error('Unknown app.');
  const { tools } = config;
  const previous = tools.mcpServers?.find(s => s.readOnlyPreset === id);
  const oauthStore = join(directory, 'connections', randomUUID() + '.json');
  const store = new FileMcpOAuthStore(oauthStore);
  const app = workApp(id);
  if (app) {
    const result = await startWorkHere(app, openUrl, signal);
    if (!('grant' in result)) throw new Error('Missing app consent.');
    store.save({ readOnlyPreset: id, grantId: result.grant.id, work: result.grant });
  } else {
    await connectMcpWithLoopbackOAuth({
      serverUrl: preset.url, readOnlyPreset: id, store, signal, openUrl, clientName: 'Cascade AI',
    });
  }
  const servers = tools.mcpServers ?? [];
  const name = previous?.name ?? uniqueMcpServerName(preset.id, servers.map(s => s.name));
  const entry = { name, url: preset.url, readOnlyPreset: id, oauthStore };
  const oldTrust = tools.mcpTrusted;
  try {
    if (signal?.aborted || servers.find(s => s.readOnlyPreset === id) !== previous) throw new Error('App connection changed.');
    tools.mcpServers = previous ? servers.map(s => s === previous ? entry : s) : [...servers, entry];
    tools.mcpTrusted = [...new Set([...(oldTrust ?? []), name])];
    await save();
  } catch (err) {
    tools.mcpServers = servers;
    tools.mcpTrusted = oldTrust;
    store.clear();
    throw err;
  }
  if (previous?.oauthStore) clearReadGrant(previous.oauthStore, id);
  return name;
}

export function clearReadGrant(file: string, expected: string) {
  const store = new FileMcpOAuthStore(file);
  if (store.load()?.readOnlyPreset === expected) store.clear();
}

export async function removeReadApp(config: CascadeConfig, id: string, save: () => Promise<void>) {
  const { tools } = config;
  const match = tools.mcpServers?.find(s => s.readOnlyPreset === id);
  if (!match) return false;
  tools.mcpServers = tools.mcpServers!.filter(s => s !== match);
  tools.mcpTrusted = tools.mcpTrusted?.filter(n => n !== match.name);
  tools.disabledTools = removeMcpServerDenials(tools.disabledTools, match.name);
  await save();
  if (match.oauthStore) clearReadGrant(match.oauthStore, id);
  return true;
}
