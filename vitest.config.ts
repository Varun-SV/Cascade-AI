import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // Strips provider credentials from the environment before each test — see
    // vitest.setup.ts. Without it the suite can read keys and endpoints the
    // developer happens to have exported, and pass for reasons CI will not
    // reproduce.
    setupFiles: ['./vitest.setup.ts'],
    // Builds the WebAssembly sandbox's worker for the run (see the file).
    globalSetup: ['./vitest.global-setup.ts'],
    // app/electron and app/src/lib hold a little pure logic (address-bar
    // parsing, the endpoint-payload rule) that is worth testing; the rest of
    // those directories imports electron or React and is not.
    include: [
      'src/**/*.test.ts', 'src/**/*.spec.ts', 'scripts/**/*.test.mjs',
      'app/electron/**/*.test.ts', 'app/src/lib/**/*.test.ts',
      // The whole window, in a browser.
      'app/src/*.browser.test.ts',
      'extension/**/*.test.ts',
    ],
    exclude: ['**/node_modules/**', 'extension/dist/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/**/*.spec.ts',
        'src/cli/**/*.tsx',
        'src/types.ts',        // pure type file
        'src/constants.ts',    // constants only
      ],
      thresholds: {
        branches: 70,
        functions: 75,
        lines: 80,
        statements: 80,
      },
    },
  },
  resolve: {
    extensions: ['.ts', '.tsx', '.js', '.jsx'],
    alias: {
      // Allow importing .js extensions in tests (ESM compat)
      '#cascade': new URL('./src', import.meta.url).pathname,
      // app/src/lib imports the shared Markdown step under the name the
      // desktop and cloud bundlers give it.
      '@cascade/markdown': new URL('./src/core/markdown/index.ts', import.meta.url).pathname,
      '@cascade/steering': new URL('./src/core/steering/standing.ts', import.meta.url).pathname,
    },
  },
});

