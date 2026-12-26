// ─────────────────────────────────────────────
//  Cascade AI — The Proxy setting for server-only commands
// ─────────────────────────────────────────────
//
//  A run loads the project's config, and with it the Proxy setting. Commands that only
//  talk to a server (Cascade Cloud, ChatGPT, the update check) never did, so a proxy saved
//  in /settings or the config file was not in force for them, and on a proxy-only network
//  their first request failed.

import type { Command } from 'commander';
import { ConfigManager } from '../config/index.js';
import { applyProxyConfig } from '../utils/proxy.js';

/** Top-level commands that reach a server without loading the config for a run. */
export const SERVER_COMMANDS: ReadonlySet<string> = new Set(['login', 'logout', 'whoami', 'chatgpt', 'copilot', 'openrouter', 'relay', 'workspace', 'sessions', 'sync', 'update']);

/** Puts the saved Proxy setting in force; failing that, the proxy environment. */
export async function activateSavedProxy(workspace = process.cwd()): Promise<void> {
  try { await new ConfigManager(workspace).load(); } catch { applyProxyConfig(undefined); }
}

/** Before any server-only command (or one of its subcommands) runs, activate the proxy. */
export function installServerProxyHook(program: Command, activate: () => Promise<void> = activateSavedProxy): void {
  program.hook('preAction', async (_root, action) => {
    let top: Command = action;
    while (top.parent && top.parent !== program) top = top.parent;
    if (SERVER_COMMANDS.has(top.name())) await activate();
  });
}
