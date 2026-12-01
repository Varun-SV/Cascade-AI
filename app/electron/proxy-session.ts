// ─────────────────────────────────────────────
//  Cascade Desktop — the Proxy setting on Electron's own sessions
// ─────────────────────────────────────────────
//
// Node-side requests (providers, web tools, plain fetch) follow the SDK's proxy
// (src/utils/proxy.ts). Chromium's requests (the main window, the built-in browser)
// are separate: they follow whatever `session.setProxy` says, so the same setting
// is applied to those sessions here, and the proxy's login is answered from the
// app's `login` event, since Chromium's proxy rules carry no credentials.
//
// NOT touched: a run's window. Its session already points at Cascade's own egress
// proxy, which polices every request; that proxy chains through the user's proxy
// itself (relay-device.ts, `upstream`).

/** What `chromiumProxyConfig` returns, the slice used. */
export interface ChromiumProxy {
  /** Everything is excluded: direct, not the system's proxy. */
  direct?: true;
  proxyRules: string;
  proxyBypassRules: string;
  logins: Array<{ host: string; port: number; username: string; password: string }>;
}

export interface ProxyableSession {
  setProxy(config: { mode?: 'system' | 'direct'; proxyRules?: string; proxyBypassRules?: string }): Promise<void>;
}

/** Point every session at the proxy, or back at the system's own when there is none. */
export async function applyChromiumProxy(sessions: readonly ProxyableSession[], proxy: ChromiumProxy | null): Promise<void> {
  const config = proxy?.direct ? { mode: 'direct' as const } : proxy ? { proxyRules: proxy.proxyRules, proxyBypassRules: proxy.proxyBypassRules } : { mode: 'system' as const };
  await Promise.all(sessions.map((s) => s.setProxy(config)));
}

/**
 * The answer to Chromium asking for a proxy's login. Only the configured proxy's
 * own challenge is answered, with only its credentials: a page's HTTP auth prompt,
 * or some other proxy, falls through to the default (a prompt, or a refusal).
 */
export function proxyLoginAnswer(
  current: () => ChromiumProxy | null,
  authInfo: { isProxy: boolean; host: string; port: number },
): { username: string; password: string } | null {
  const proxy = current();
  if (!proxy || !authInfo.isProxy) return null;
  const login = proxy.logins.find((l) => l.host.toLowerCase() === authInfo.host.toLowerCase() && l.port === authInfo.port);
  return login ? { username: login.username, password: login.password } : null;
}
