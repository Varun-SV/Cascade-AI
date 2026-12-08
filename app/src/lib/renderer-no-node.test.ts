import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The desktop renderer runs with no Node: `process` does not exist there, and
 * reading it throws (even as `process?.env`, since the name itself is
 * undeclared). Onboarding's "Use home directory" read `process.env.HOME` and
 * did nothing but throw on click, in every build. What only Node knows comes
 * from the main process, through the preload bridge (window.cascade).
 */
describe('the desktop renderer', () => {
  it('reads nothing from Node\'s process object', () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
        fs.readFileSync(full, 'utf8').split('\n').forEach((line, i) => {
          const code = line.replace(/\/\/.*$/, '');
          if (/(^|[^.\w])process(\?)?\.(env|platform|cwd|versions|argv|arch)\b/.test(code)) offenders.push(`${path.relative(src, full)}:${i + 1}`);
        });
      }
    };
    walk(src);
    expect(offenders).toEqual([]);
  });
});
