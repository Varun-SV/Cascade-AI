// ─────────────────────────────────────────────
//  Cascade AI — The Playwright this package uses
// ─────────────────────────────────────────────
//
//  Each Playwright brings one Chromium and runs no other by itself. The browser relay
//  takes only a Chromium its containment tests have run on (relay/launch.ts), so the
//  version is pinned, to the digit, and what tells people to fetch the browser names it:
//  `npx playwright install` on its own takes the newest Playwright, and its browser.

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/**
 * The version in package.json. Moving it is a change of its own: every test in
 * relay/relay.browser.test.ts has to pass with the Chromium it brings. The relay runs on
 * people's devices, and one from before 1.7.2 leaves a page's service worker paused when
 * a client from 1.66 on steers it: the server moves there after the devices have.
 */
export const PLAYWRIGHT_VERSION = '1.64.1';

/**
 * The version of the Playwright this package would load, or undefined when
 * there is none it can find. Read from its package.json, resolved from here
 * the way `import('playwright')` resolves it, in the CommonJS builds as well
 * as the ES module ones.
 */
export function installedPlaywright(): string | undefined {
  try {
    const from = typeof __filename === 'string' ? __filename : fileURLToPath(import.meta.url);
    const version = (createRequire(from)('playwright/package.json') as { version?: unknown }).version;
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

/** The command that fetches the browser of the Playwright that is installed, or of the one to install. */
export function browserInstallCommand(version = installedPlaywright() ?? PLAYWRIGHT_VERSION): string {
  return `npx playwright@${version} install chromium`;
}
