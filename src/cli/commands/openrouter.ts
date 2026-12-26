// `cascade openrouter`: sign in to OpenRouter instead of copying a key. Also behind /settings and the setup.

import { createInterface } from 'node:readline/promises';
import chalk from 'chalk';
import { openSystemBrowser } from '../../auth/chatgpt/index.js';
import { beginOpenRouterSignIn, openRouterAccount, openRouterAccountLines, openRouterKeyFor, OPENROUTER_KEYS_URL, OPENROUTER_NOTICE, signInToOpenRouterHere } from '../../auth/openrouter/index.js';
import { applyProviderCredential } from '../../config/credential-write.js';
import { ConfigManager } from '../../config/index.js';

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Whether a browser on this computer would be the person's own: not when they came in over SSH. */
export const browserIsHere = (env: NodeJS.ProcessEnv = process.env): boolean => !env['SSH_CONNECTION'] && !env['SSH_TTY'];

/** A new key of the person's account. `askForCode` where the browser is on another computer: OpenRouter shows a code there. */
export async function openRouterKey(show: (text: string) => void, how: { askForCode?: () => Promise<string>; signal?: AbortSignal } = {}): Promise<string> {
  show(OPENROUTER_NOTICE);
  if (how.askForCode) {
    const { url, verifier } = await beginOpenRouterSignIn();
    show(`Open this page, allow Cascade, and copy the code it shows:\n\n    ${url}`);
    return openRouterKeyFor(await how.askForCode(), verifier, how.signal);
  }
  const { url, key } = await signInToOpenRouterHere(how.signal);
  openSystemBrowser(url);
  show(`Allow Cascade in your browser. If no page has opened:\n\n    ${url}`);
  return key;
}

/** Saves the key beside the others, as one typed into /settings is, and says what the account can do. */
export async function keepOpenRouterKey(key: string, workspacePath: string): Promise<string> {
  const cm = new ConfigManager(workspacePath);
  await cm.load();
  const providers = cm.getConfig().providers.map((p) => ({ ...p }));
  applyProviderCredential(providers, 'openrouter', key, { kind: 'cleared' });
  await cm.updateConfig({ providers });
  const account = await openRouterAccount(key).catch(() => null);
  return ['✓ OpenRouter is connected.', ...(account ? openRouterAccountLines(account) : [])].join('\n  ');
}

export async function signInOpenRouter(show: (text: string) => void, workspacePath: string, how: Parameters<typeof openRouterKey>[1] = {}): Promise<string> {
  try {
    return await keepOpenRouterKey(await openRouterKey(show, how), workspacePath);
  } catch (e) {
    return `Couldn't connect OpenRouter: ${said(e)}`;
  }
}

export async function signOutOpenRouter(workspacePath: string): Promise<string> {
  try {
    const cm = new ConfigManager(workspacePath);
    await cm.load();
    const { providers } = cm.getConfig();
    if (!providers.some((p) => p.type === 'openrouter')) return 'OpenRouter was not connected.';
    await cm.updateConfig({ providers: providers.filter((p) => p.type !== 'openrouter') });
    return `✓ OpenRouter is disconnected on this computer. The key itself is still valid until you delete it at ${OPENROUTER_KEYS_URL}`;
  } catch (e) {
    return `Couldn't disconnect OpenRouter: ${said(e)}`;
  }
}

export async function openRouterStatusText(workspacePath: string): Promise<string> {
  const cm = new ConfigManager(workspacePath);
  await cm.load();
  const key = cm.getApiKey('openrouter');
  if (!key) return 'OpenRouter: not connected. Connect it: cascade openrouter signin';
  try {
    const account = await openRouterAccount(key);
    if (!account) return 'OpenRouter: the key is not accepted any more. Connect again: cascade openrouter signin';
    return ['OpenRouter: connected', ...openRouterAccountLines(account), `Your keys: ${OPENROUTER_KEYS_URL}`].join('\n  ');
  } catch (e) {
    return `OpenRouter: connected. What is left could not be read: ${said(e)}`;
  }
}

const print = (text: string): void => { console.log(`\n${text.split('\n').map((line) => `  ${line}`).join('\n')}\n`); if (text.startsWith("Couldn't")) process.exitCode = 1; };

async function typedCode(): Promise<string> {
  const line = createInterface({ input: process.stdin, output: process.stdout });
  try { return await line.question('  Code: '); } finally { line.close(); }
}

export async function openRouterSigninCommand(options: { code?: boolean } = {}): Promise<void> {
  console.log(chalk.magenta('\n  ◈ Sign in with OpenRouter\n'));
  // The address, which is set in, is for reading and copying. The rest steps back.
  const show = (text: string): void => console.log(`${text.split('\n').map((line) => (line.startsWith('    ') ? line : chalk.dim(`  ${line}`))).join('\n')}\n`);
  print(await signInOpenRouter(show, process.cwd(), options.code || !browserIsHere() ? { askForCode: typedCode } : {}));
}
export const openRouterSignoutCommand = async (): Promise<void> => print(await signOutOpenRouter(process.cwd()));
export const openRouterStatusCommand = async (): Promise<void> => print(await openRouterStatusText(process.cwd()));
