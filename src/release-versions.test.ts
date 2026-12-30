import fs from 'node:fs';
import { expect, it } from 'vitest';

// One release, one number: release.yml reads the root's, the installers carry the app's, and the
// VS Code extension is attached under its own. The Marketplace never takes a lower number, or the same again.
it('the desktop app and the VS Code extension have the version of the release', () => {
  const version = (file: string) => (JSON.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf-8')) as { version: string }).version;
  const release = version('../package.json');
  expect({ app: version('../app/package.json'), vscode: version('../vscode/package.json') }).toEqual({ app: release, vscode: release });
});
