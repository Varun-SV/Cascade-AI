// ─────────────────────────────────────────────
//  Cascade AI — `cascade update` Command
// ─────────────────────────────────────────────

import { exec } from 'node:child_process';
import readline from 'node:readline';
import { promisify } from 'node:util';
import ora from 'ora';
import chalk from 'chalk';
import { CASCADE_VERSION } from '../../constants.js';

const execAsync = promisify(exec);

/** "1.2.3-beta.4" → its numbers and prerelease tag; null for anything that isn't a version. */
export function parseVersion(v: string): { nums: [number, number, number]; pre: string | null } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null };
}

/**
 * Semver order: -1, 0 or 1. Numbers compare as numbers (0.99.14 < 0.100.0, which
 * a string comparison gets backwards); a prerelease comes before its release.
 * Null when either isn't a version.
 */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | null {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) {
    if (x.nums[i]! !== y.nums[i]!) return x.nums[i]! < y.nums[i]! ? -1 : 1;
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  const xs = x.pre.split('.');
  const ys = y.pre.split('.');
  for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
    const p = xs[i];
    const q = ys[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** What to do, given the version running and the newest on npm. */
export function updatePlan(current: string, latest: string): 'up-to-date' | 'newer-here' | 'update' | 'unknown' {
  const c = compareVersions(current, latest);
  if (c === null) return 'unknown';
  if (c === 0) return 'up-to-date';
  // Never "update" a newer build (a dev checkout, a prerelease) down to the npm release.
  return c > 0 ? 'newer-here' : 'update';
}

function ask(question: string): Promise<boolean> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => { rl.close(); resolve(/^y(es)?$/i.test(answer.trim())); });
  });
}

export async function updateCommand(opts: { check?: boolean; yes?: boolean } = {}): Promise<void> {
  const spin = ora({ text: 'Checking for updates…', color: 'magenta' }).start();

  let latest: string;
  try {
    const { stdout } = await execAsync('npm show cascade-ai version', { timeout: 10_000 });
    // npm may prepend deprecation warnings or notices; the actual semver is always the last line.
    latest = stdout.trim().split('\n').filter(Boolean).pop()?.trim() ?? '';
  } catch (err) {
    spin.fail(chalk.red(`Couldn't check for updates: ${err instanceof Error ? err.message : String(err)}`));
    process.exitCode = 1;
    return;
  }

  const plan = updatePlan(CASCADE_VERSION, latest);
  if (plan === 'unknown') {
    spin.fail(chalk.red(`Couldn't compare versions: this is v${CASCADE_VERSION}, npm says "${latest}".`));
    process.exitCode = 1;
    return;
  }
  if (plan === 'up-to-date') {
    spin.succeed(chalk.green(`Already up to date (v${CASCADE_VERSION})`));
    return;
  }
  if (plan === 'newer-here') {
    spin.succeed(chalk.green(`This build (v${CASCADE_VERSION}) is newer than the npm release (v${latest}); nothing to update.`));
    return;
  }

  spin.info(`cascade-ai v${latest} is available (this is v${CASCADE_VERSION}).`);
  if (opts.check) {
    console.log(chalk.gray('  To install it: cascade update'));
    return;
  }
  if (!opts.yes) {
    if (!process.stdin.isTTY) {
      console.log(chalk.yellow('  Not installing without a yes: run `cascade update --yes` to install it from a script.'));
      process.exitCode = 1;
      return;
    }
    if (!(await ask(`  Install it now with npm install -g cascade-ai@${latest}? [y/N] `))) {
      console.log(chalk.gray('  Not installed.'));
      return;
    }
  }

  const install = ora({ text: `Updating cascade-ai ${CASCADE_VERSION} → ${latest}…`, color: 'magenta' }).start();
  try {
    // The version checked, not @latest: the tag could move between the check and the install.
    await execAsync(`npm install -g cascade-ai@${latest}`, { timeout: 120_000 });
    install.succeed(chalk.green(`Updated to v${latest}! Restart your terminal.`));
  } catch (err) {
    install.fail(chalk.red(`Update failed: ${err instanceof Error ? err.message : String(err)}`));
    process.exitCode = 1;
  }
}
