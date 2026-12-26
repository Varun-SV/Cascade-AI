import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

// The tests run against what goes live: the built server, which serves the built app. Build both first,
// at the repository's root:
//   npm run build -w cascade-cloud-server && npm run build -w cascade-cloud-web
const cloud = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const file of ['server/dist/index.js', 'web/dist/index.html']) {
  if (!fs.existsSync(path.join(cloud, file))) {
    throw new Error(`cloud/${file} is missing. Build first, at the repository's root: npm run build -w cascade-cloud-server && npm run build -w cascade-cloud-web`);
  }
}

// The browser: the one Playwright installs (npx playwright install chromium), or the one CHROMIUM names, as for
// the relay's tests, or the one that is there already where this repository is worked on in the cloud.
const chromium = [process.env.CHROMIUM, '/opt/pw-browsers/chromium'].find((file) => file && fs.existsSync(file));

// A port of its own, so that a server somebody has running for development is neither used nor in the way.
const origin = 'http://127.0.0.1:18787';

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  use: { baseURL: origin, ...(chromium ? { launchOptions: { executablePath: chromium } } : {}) },
  webServer: {
    command: 'node dist/index.js',
    cwd: path.join(cloud, 'server'),
    env: {
      CLOUD_DEV_BYPASS: '1',
      SESSION_SECRET: 'e2e-test-session-secret-value',
      PORT: new URL(origin).port,
      WEB_ORIGIN: origin,
      DATA_DIR: './e2e-data',
    },
    url: `${origin}/health`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
