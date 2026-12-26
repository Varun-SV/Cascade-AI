// `cascade copilot`: use your own GitHub Copilot plan. Also behind /settings and the setup.

import chalk from 'chalk';
import { askForDeviceCode, awaitDevice, copilotClientId, copilotReady, copilotSignIn, readCopilotAccount } from '../../auth/copilot/index.js';
import { openSystemBrowser } from '../../auth/chatgpt/index.js';
import { COPILOT_USAGE_URL } from '../../providers/copilot/errors.js';
import { copilotHost } from '../../providers/copilot/host.js';
import { fetchCopilotKit, isCopilotKitHere, kitBytes, removeCopilotKit } from '../../providers/copilot/kit.js';
import type { CopilotQuota } from '../../providers/copilot/kit-types.js';

/** Said before somebody connects: where what they send goes, and what it counts against. */
export const COPILOT_NOTICE = 'What you ask is sent to GitHub and counts against your Copilot plan. On a plan of your own (not one from a company), '
  + `GitHub may use it to train its models unless you switch that off: ${COPILOT_USAGE_URL}`;

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Signs in with a code at github.com, and fetches GitHub's kit. Returns what to show; what worked begins with ✓. */
export async function connectCopilot(show: (text: string) => void, signal?: AbortSignal): Promise<string> {
  const clientId = copilotClientId();
  if (!clientId) return "Couldn't connect GitHub Copilot: this build of Cascade is not registered with GitHub. Set CASCADE_COPILOT_CLIENT_ID to the client ID of your own GitHub App.";
  try {
    show(COPILOT_NOTICE);
    let login = copilotReady() ? readCopilotAccount()?.login : undefined;
    if (!login) {
      const code = await askForDeviceCode(clientId, undefined, signal);
      openSystemBrowser(code.url);
      show(`Type this code at ${code.url}\n\n    ${code.userCode}\n\nCascade waits here until you have.`);
      login = await copilotSignIn().signIn(clientId, await awaitDevice(clientId, code, signal ? { signal } : {}));
    }
    if (!(await isCopilotKitHere())) {
      show(`Signed in as ${login}. Fetching GitHub's Copilot kit once (${Math.round(kitBytes() / 1e6)} MB)…`);
      await fetchCopilotKit(undefined, signal);
    }
    return `✓ GitHub Copilot is connected as ${login}. Cascade can now use the models of your Copilot plan.`;
  } catch (e) {
    return `Couldn't connect GitHub Copilot: ${said(e)}`;
  }
}

/** Signs out here, and removes the kit. */
export async function disconnectCopilot(): Promise<string> {
  try {
    await copilotHost().stop();
    const was = copilotSignIn().signOut();
    await removeCopilotKit();
    return was ? '✓ GitHub Copilot is disconnected on this computer. To take back Cascade\'s access at GitHub as well: https://github.com/settings/apps/authorizations'
      : 'GitHub Copilot was not connected.';
  } catch (e) {
    return `Couldn't disconnect GitHub Copilot: ${said(e)}`;
  }
}

/** What is left of one allowance of a plan, in words. */
export function quotaText(name: string, quota: CopilotQuota): string {
  const what = name.replace(/_/g, ' ');
  if (quota.isUnlimitedEntitlement || quota.entitlementRequests < 0) return `${what}: no limit`;
  const again = quota.resetDate && !Number.isNaN(Date.parse(quota.resetDate)) ? `, new on ${new Date(quota.resetDate).toISOString().slice(0, 10)}` : '';
  const after = quota.overageAllowedWithExhaustedQuota ? '. After that GitHub goes on and bills you for it' : '';
  return `${what}: ${Math.max(0, Math.round(quota.remainingPercentage))} % left${again}${after}`;
}

export async function copilotStatusText(): Promise<string> {
  const account = readCopilotAccount();
  if (!account) return 'GitHub Copilot: not connected. Connect it: cascade copilot signin';
  if (!copilotReady()) return `GitHub Copilot: the sign-in as ${account.login} has run out. Connect again: cascade copilot signin`;
  const lines = [`GitHub Copilot: connected as ${account.login}`];
  if (!(await isCopilotKitHere())) return [...lines, "  GitHub's kit is missing on this computer. Fetch it: cascade copilot signin"].join('\n');
  try {
    const { accessToken } = await copilotSignIn().token();
    const { quotaSnapshots } = await (await copilotHost().client()).rpc.account.getQuota({ gitHubToken: accessToken });
    lines.push(...Object.entries(quotaSnapshots).map(([name, quota]) => `  ${quotaText(name, quota)}`));
  } catch (e) {
    lines.push(`  What is left of the plan could not be read: ${said(e)}`);
  }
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
