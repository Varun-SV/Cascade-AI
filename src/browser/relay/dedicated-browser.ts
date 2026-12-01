// ─────────────────────────────────────────────
//  Cascade AI — A browser launched for one lease
// ─────────────────────────────────────────────
//
//  The CLI's source: a browser of the run's own, behind the mandatory proxy, with the
//  request policy on before anything can leave it. One launch serves one lease, and
//  everything it started goes when the lease does.

import { type EgressProxy, type ProxyNetwork, startEgressProxy } from './egress-proxy.js';
import type { Consent } from './egress-rules.js';
import type { LeasedBrowser } from './device.js';
import { type LaunchedBrowser, launchBehindProxy } from './launch.js';
import { startRequestPolicy } from './request-enforcer.js';
import { upstreamProxyFor } from '../../utils/proxy.js';

export interface DedicatedBrowserOptions {
  consent: Consent;
  chromiumPath: string;
  /** Test seams only: the proxy's network, and the launch itself. */
  network?: ProxyNetwork;
  launch?: (proxy: EgressProxy) => Promise<LaunchedBrowser>;
  /** Where the proxy's own connections go out: the user's proxy setting, or direct. */
  upstream?: typeof upstreamProxyFor;
}

/** Proxy, then browser, then policy. A failure at any step takes down what came before it. */
export async function startDedicatedBrowser(opts: DedicatedBrowserOptions): Promise<LeasedBrowser> {
  // The run's browser goes out the way the rest of Cascade does: through the configured
  // proxy. A test that brings its own network gets no upstream unless it asks for one.
  const upstream = opts.upstream ?? (opts.network ? undefined : upstreamProxyFor);
  const proxy = await startEgressProxy({
    consent: opts.consent,
    ...(upstream ? { upstream } : {}),
    ...(opts.network ? { network: opts.network } : {}),
  });
  let browser: LaunchedBrowser | null = null;
  try {
    browser = await (opts.launch ? opts.launch(proxy) : launchBehindProxy({ chromiumPath: opts.chromiumPath, proxy }));
    const enforcer = await startRequestPolicy({ browser, consent: opts.consent });
    const launched = browser;
    let closed = false;
    return {
      tabWs: launched.tabWs, tabTargetId: launched.tabTargetId, enforcer,
      // The tab is the run's own, so it's closed, not left on about:blank.
      pageEnd: 'close',
      onEgressDown: (fn) => proxy.onClose(fn),
      async close() {
        if (closed) return;
        closed = true;
        enforcer.close();
        await launched.close().catch(() => {});
        await proxy.close().catch(() => {});
      },
    };
  } catch (e) {
    await browser?.close().catch(() => {});
    await proxy.close().catch(() => {});
    throw e;
  }
}
