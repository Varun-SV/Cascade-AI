// A server has many people's sign-ins and one core. For a run it lends the sign-in of the person
// whose run it is, under a name that is made up for it and that nobody else has: the run's settings
// carry only that name. When the run is over, the name is worth nothing.

import { randomUUID } from 'node:crypto';
import type { CopilotSignIn } from '../../providers/copilot.js';
import { CopilotError } from '../../providers/copilot/errors.js';
import type { ProviderConfig } from '../../types.js';
import { copilotSignIn } from './account.js';

const lent = new Map<string, CopilotSignIn>();

/** The provider row for a run of this person's, and how to end it. */
export function lendCopilot(signIn: CopilotSignIn): { row: ProviderConfig; takeBack: () => void } {
  const name = `lent-${randomUUID()}`;
  lent.set(name, signIn);
  return { row: { type: 'copilot', label: 'GitHub Copilot', authToken: name }, takeBack: () => { lent.delete(name); } };
}

const OVER: CopilotSignIn = {
  ready: () => false,
  token: () => Promise.reject(new CopilotError('GitHub Copilot is not connected for this run.', 'sign_in_required')),
};

/** Whose sign-in a provider row stands for: the lent one it names, or else the one of this computer. */
export const copilotSignInFor = (row: Pick<ProviderConfig, 'authToken'>): CopilotSignIn => (row.authToken === undefined ? copilotSignIn() : lent.get(row.authToken) ?? OVER);

/**
 * What the runs of one router go with, one run after the other: each keeps to the sign-in that was
 * there when it began. Another account that is connected meanwhile is for the next one.
 */
export class CopilotOfRun implements CopilotSignIn {
  private now: CopilotSignIn | undefined;
  constructor(private readonly row: Pick<ProviderConfig, 'authToken'>) {}
  begin(): void { const signIn = copilotSignInFor(this.row); this.now = signIn.hold?.() ?? signIn; }
  hold(): CopilotSignIn { if (!this.now) this.begin(); return this.now!; }
  ready(): boolean { return this.hold().ready(); }
  token(): ReturnType<CopilotSignIn['token']> { return this.hold().token(); }
}
