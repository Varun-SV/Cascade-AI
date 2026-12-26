// `cascade copilot`: use your own GitHub Copilot plan. Also behind /settings and the setup.

import chalk from 'chalk';
import { openSystemBrowser } from '../../auth/chatgpt/index.js';
import { COPILOT_CONSENT_URL, COPILOT_NOTICE, connectCopilotHere, copilotQuotas, copilotReady, disconnectCopilotHere, readCopilotAccount } from '../../auth/copilot/index.js';
import { COPILOT_USAGE_URL } from '../../providers/copilot/errors.js';
import { copilotHost } from '../../providers/copilot/host.js';
import { isCopilotKitHere, kitBytes } from '../../providers/copilot/kit.js';

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Connects, telling each step. Returns what to show at the end; what worked begins with ✓. */
export async function connectCopilot(show: (text: string) => void, signal?: AbortSignal): Promise<string> {
  try {
    show(COPILOT_NOTICE);
    let fetching = false;
    const login = await connectCopilotHere((step) => {
      if ('code' in step) {
        openSystemBrowser(step.url);
        show(`Type this code at ${step.url}\n\n    ${step.code}\n\nCascade waits here until you have.`);
      } else if ('signedInAs' in step) show(`Signed in as ${step.signedInAs}.`);
      else if (!fetching) { fetching = true; show(`Fetching GitHub's Copilot kit once (${Math.round(kitBytes() / 1e6)} MB)…`); }
    }, signal);
    return `✓ GitHub Copilot is connected as ${login}. Cascade can now use the models of your Copilot plan.`;
  } catch (e) {
    return `Couldn't connect GitHub Copilot: ${said(e)}`;
  }
}

export async function disconnectCopilot(): Promise<string> {
  try {
    return await disconnectCopilotHere() ? `✓ GitHub Copilot is disconnected on this computer. To take back Cascade's access at GitHub as well: ${COPILOT_CONSENT_URL}` : 'GitHub Copilot was not connected.';
  } catch (e) {
    return `Couldn't disconnect GitHub Copilot: ${said(e)}`;
  }
}

export async function copilotStatusText(): Promise<string> {
  const account = readCopilotAccount();
  if (!account) return 'GitHub Copilot: not connected. Connect it: cascade copilot signin';
  if (!copilotReady()) return `GitHub Copilot: the sign-in as ${account.login} has run out. Connect again: cascade copilot signin`;
  const lines = [`GitHub Copilot: connected as ${account.login}`];
  if (!(await isCopilotKitHere())) return [...lines, "  GitHub's kit is missing on this computer. Fetch it: cascade copilot signin"].join('\n');
  lines.push(...await copilotQuotas().catch((e: unknown) => [`What is left of the plan could not be read: ${said(e)}`]).then((all) => all.map((line) => `  ${line}`)));
  return [...lines, `  Your plan: ${COPILOT_USAGE_URL}`].join('\n');
}

const print = (text: string): void => { console.log(`\n${text.split('\n').map((line) => `  ${line}`).join('\n')}\n`); if (text.startsWith("Couldn't")) process.exitCode = 1; };

export async function copilotSigninCommand(): Promise<void> {
  console.log(chalk.magenta('\n  ◈ Continue with GitHub Copilot\n'));
  print(await connectCopilot((text) => console.log(chalk.dim(text.split('\n').map((line) => `  ${line}`).join('\n')))));
}
export const copilotSignoutCommand = async (): Promise<void> => print(await disconnectCopilot());
export async function copilotStatusCommand(): Promise<void> {
  print(await copilotStatusText());
  await copilotHost().stop();
}
