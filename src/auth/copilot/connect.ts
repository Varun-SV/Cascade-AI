// Connecting and disconnecting GitHub Copilot on this computer, for the terminal and the desktop app.

import { copilotHost } from '../../providers/copilot/host.js';
import { COPILOT_USAGE_URL } from '../../providers/copilot/errors.js';
import { fetchCopilotKit, isCopilotKitHere, removeCopilotKit } from '../../providers/copilot/kit.js';
import type { CopilotQuota } from '../../providers/copilot/kit-types.js';
import { copilotClientId, copilotReady, copilotSignIn, readCopilotAccount } from './account.js';
import { askForDeviceCode, awaitDevice } from './github.js';

/** Said before somebody connects: where what they ask goes, and what it counts against. */
export const COPILOT_NOTICE = 'What you ask is sent to GitHub and counts against your Copilot plan. On a plan of your own (not one from a company), '
  + `GitHub may use it to train its models unless you switch that off: ${COPILOT_USAGE_URL}`;
/** Where somebody takes back at GitHub what they allowed Cascade. */
export const COPILOT_CONSENT_URL = 'https://github.com/settings/apps/authorizations';

export type CopilotStep =
  /** To be typed in at `url`. */
  | { code: string; url: string }
  | { signedInAs: string }
  /** How much of GitHub's kit has arrived, from 0 to 1. */
  | { fetched: number };

/** Signs in with a code, unless somebody is, and fetches GitHub's kit, unless it is there. Gives whose account it is. */
export async function connectCopilotHere(onStep: (step: CopilotStep) => void, signal?: AbortSignal): Promise<string> {
  const clientId = copilotClientId();
  if (!clientId) throw new Error('This build of Cascade is not registered with GitHub. Set CASCADE_COPILOT_CLIENT_ID to the client ID of your own GitHub App.');
  let login = copilotReady() ? readCopilotAccount()?.login : undefined;
  if (!login) {
    const code = await askForDeviceCode(clientId, undefined, signal);
    onStep({ code: code.userCode, url: code.url });
    login = await copilotSignIn().signIn(clientId, await awaitDevice(clientId, code, signal ? { signal } : {}));
  }
  onStep({ signedInAs: login });
  if (!(await isCopilotKitHere())) await fetchCopilotKit((fetched) => onStep({ fetched }), signal);
  return login;
}

/** Signs out here, and removes the kit. Whether anybody was signed in. */
export async function disconnectCopilotHere(): Promise<boolean> {
  await copilotHost().stop();
  const was = await copilotSignIn().signOut();
  await removeCopilotKit();
  return was;
}

/** What is left of one allowance of a plan, in words. */
export function quotaText(name: string, quota: CopilotQuota): string {
  const what = name.replace(/_/g, ' ');
  if (quota.isUnlimitedEntitlement || quota.entitlementRequests < 0) return `${what}: no limit`;
  const again = quota.resetDate && !Number.isNaN(Date.parse(quota.resetDate)) ? `, new on ${new Date(quota.resetDate).toISOString().slice(0, 10)}` : '';
  const after = quota.overageAllowedWithExhaustedQuota ? '. After that GitHub goes on and bills you for it' : '';
  return `${what}: ${Math.max(0, Math.round(quota.remainingPercentage))} % left${again}${after}`;
}

/** What is left of the plan, a line for each allowance. */
export async function copilotQuotas(): Promise<string[]> {
  const { accessToken } = await copilotSignIn().token();
  const { quotaSnapshots } = await copilotHost().use((client) => client.rpc.account.getQuota({ gitHubToken: accessToken }));
  return Object.entries(quotaSnapshots).map(([name, quota]) => quotaText(name, quota));
}
