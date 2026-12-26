// What can go wrong on a Copilot plan, in words for the person whose plan it is.

export type CopilotErrorKind =
  /** The plan's requests are used up, or the account has no Copilot. Never moved to another provider: that would bill the person. */
  | 'usage_limit'
  | 'not_eligible'
  | 'sign_in_required'
  | 'rate_limit'
  | 'context_limit'
  | 'cancelled'
  | 'unavailable'
  | 'failed';

export const COPILOT_USAGE_URL = 'https://github.com/settings/copilot';

export class CopilotError extends Error {
  readonly status?: number;
  constructor(message: string, readonly kind: CopilotErrorKind, status?: number) {
    super(message);
    this.name = 'CopilotError';
    if (status !== undefined) this.status = status;
  }
}

/** GitHub lists no model for the account and doesn't allow it `auto` either. It says so while a conversation is opened, or during the first turn. */
export function noModelFor(said: unknown): CopilotError | null {
  if (typeof said !== 'string' || !/Auto is unavailable for this account|No models are available/i.test(said)) return null;
  return new CopilotError(`GitHub Copilot is connected, but GitHub gives this account no model to use in other apps, not even its own choice (Auto). See what your plan includes at ${COPILOT_USAGE_URL}, or use another provider. The reason given: ${said.slice(0, 300)}`, 'not_eligible');
}

/** An error as the kit reports it: a category, an HTTP status where there was one, and its own words. */
export function copilotErrorFrom(data: { errorType?: unknown; errorCode?: unknown; statusCode?: unknown; message?: unknown }): CopilotError {
  const type = String(data.errorType ?? '');
  const status = typeof data.statusCode === 'number' ? data.statusCode : undefined;
  const said = typeof data.message === 'string' && data.message ? ` The reason given: ${data.message.slice(0, 300)}` : '';
  if (type === 'quota' || status === 402) {
    return new CopilotError(`What your GitHub Copilot plan includes is used up. See ${COPILOT_USAGE_URL}. Cascade did not switch to another way of paying.${said}`, 'usage_limit', status);
  }
  if (type === 'authentication' || status === 401) return new CopilotError(`GitHub did not accept the Copilot sign-in. Connect GitHub Copilot again.${said}`, 'sign_in_required', status);
  if (type === 'authorization' || type === 'policy' || status === 403) {
    return new CopilotError(`This GitHub account can't use Copilot here: it has no Copilot plan, or its organization doesn't allow it. See ${COPILOT_USAGE_URL}.${said}`, 'not_eligible', status);
  }
  const none = noModelFor(data.message);
  if (none) return none;
  if (type === 'rate_limit' || status === 429) return new CopilotError(`GitHub Copilot takes no more requests for the moment. Try again shortly.${said}`, 'rate_limit', status ?? 429);
  if (type === 'context_limit') return new CopilotError(`This is more than the model on GitHub Copilot can take in at once.${said}`, 'context_limit', status);
  if (type === 'capacity' || (status !== undefined && status >= 500)) return new CopilotError(`GitHub Copilot is not available just now.${said}`, 'unavailable', status ?? 503);
  return new CopilotError(`The request to GitHub Copilot failed.${said}`, 'failed', status);
}
