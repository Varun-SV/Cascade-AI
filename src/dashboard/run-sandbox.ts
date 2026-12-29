// ─────────────────────────────────────────────
//  Cascade AI — a desktop run that works in a sandbox instead of on this computer
// ─────────────────────────────────────────────
//
//  The person can let a run work in a sandbox in the app's own window (Python, or a small
//  Linux) rather than in the open folder. Such a run has no tool that reaches this
//  computer: not its files, not its shell, no connector, none of the person's scripts.
//  What it has is the sandbox's tools, and the web.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { globalDir } from '../config/project-state.js';
import type { CascadeConfig } from '../types.js';
import { type SandboxRuntime } from '../workspace/page-sandbox.js';

const RUNTIMES: readonly SandboxRuntime[] = ['python', 'linux'];

/** The sandbox a request asks for. Throws on one there is none of: it must never run on the computer instead. */
export function sandboxFrom(value: unknown): SandboxRuntime | undefined {
  if (value === undefined || value === null) return undefined;
  const known = RUNTIMES.find((r) => r === value);
  if (!known) throw new Error('This version of Cascade does not have the sandbox that was asked for, so nothing was run.');
  return known;
}

/** The settings of such a run: the person's own, without anything that acts on this computer. */
export function forSandbox(config: CascadeConfig): CascadeConfig {
  return {
    ...config,
    hooks: {},
    // A tool an agent writes for itself would run here, in a process of the app's.
    enableToolCreation: false,
    // The index can be a file of the project's: searched, it gives its text away, and refreshed from an empty folder, it is emptied.
    codeIndex: { enabled: false },
    // Code of the person's own, which would run here. (The tools below have a list of their own.)
    plugins: [],
    tools: {
      ...config.tools,
      enabledTools: ['web_search', 'web_fetch'].filter((name) => config.tools.enabledTools?.includes(name) ?? true),
      // Documents are made in the sandbox: that one would write them here. So would the next two, and
      // only pictures are copied into the sandbox, so what was paid for could not be had.
      // The last would look for a recording here, where the sandbox's are not.
      disabledTools: [...new Set([...(config.tools.disabledTools ?? []), 'generate_document', 'generate_speech', 'generate_video', 'transcribe_audio'])],
      browserEnabled: false,
      agentBrowserControl: false,
      mcpServers: [],
      plugins: [],
    },
  } as CascadeConfig;
}

/**
 * The folder the engine calls its own meanwhile, never the open project: one for each chat, in
 * Cascade's own directory. Pictures a run makes are kept there, and copied into the sandbox.
 */
export function sandboxFolder(chat: string): string {
  const dir = folderOf(chat);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
/** Named by a digest of the chat's id, which comes from the window: no part of it is ever a path. */
const folderOf = (chat: string): string => path.join(globalDir(), 'sandbox', createHash('sha256').update(chat).digest('hex').slice(0, 32));

/** After a run: gone where nothing was put in it. */
export function tidySandboxFolder(chat: string): void {
  try { fs.rmdirSync(folderOf(chat)); } catch { /* something is in it, or it is gone */ }
}
/** What is kept there goes with its chat; without one, that of every chat. */
export function dropSandboxFolder(chat?: string): void {
  try { fs.rmSync(chat === undefined ? path.join(globalDir(), 'sandbox') : folderOf(chat), { recursive: true, force: true }); } catch { /* in use: it goes with the next clearing */ }
}

/** How a file made there reaches the person. */
export const DELIVERY_IN_APP =
  'To give the user a file, save it in the sandbox under a name that fits it and name it in your reply by its exact path in backticks, '
  + 'for example `report.pdf`. The app lists every file of the sandbox under your reply, with a button to save it to the computer. '
  + 'Do not write a markdown link to it. Save each file once, under one name. Pictures you generate or find are also copied into the sandbox under images/ '
  + '(the tool says where). Look at what you made before you deliver it: view_image shows a picture in the sandbox by its path, and a page of a PDF with page.';
