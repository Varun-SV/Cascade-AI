import fs from 'node:fs';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { PLAYWRIGHT_VERSION, browserInstallCommand, installedPlaywright } from './playwright.js';
import { versionProblem } from './relay/launch.js';

const json = (file: string) => JSON.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf-8')) as Record<string, Record<string, string>>;

it('is pinned to one version, the same everywhere, so nobody gets a browser the relay refuses', () => {
  // A range gave everybody who installed the package the newest Playwright, and with it a Chromium the relay does not take.
  expect(json('../../package.json')['optionalDependencies']!['playwright']).toBe(PLAYWRIGHT_VERSION);
  expect(json('../../cloud/web/package.json')['devDependencies']!['@playwright/test']).toBe(PLAYWRIGHT_VERSION);
  expect(installedPlaywright()).toBe(PLAYWRIGHT_VERSION);
});

it('brings a Chromium the relay has been tested with', () => {
  const require = createRequire(import.meta.url);
  const core = createRequire(require.resolve('playwright/package.json')).resolve('playwright-core/package.json');
  const { browsers } = JSON.parse(fs.readFileSync(core.replace(/package\.json$/, 'browsers.json'), 'utf-8')) as { browsers: { name: string; browserVersion: string }[] };
  const chromium = browsers.find((b) => b.name === 'chromium')!.browserVersion;
  expect(versionProblem(`Chrome/${chromium}`), 'see PLAYWRIGHT_VERSION before adding it to TESTED_CHROMIUM_MAJORS').toBeNull();
});

it('names the version in the command that fetches the browser', () => {
  expect(browserInstallCommand()).toBe(`npx playwright@${PLAYWRIGHT_VERSION} install chromium`);
  expect(browserInstallCommand('1.70.0')).toBe('npx playwright@1.70.0 install chromium');
});
