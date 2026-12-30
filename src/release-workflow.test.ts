import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

// The scripts of release.yml, run as they stand there, with a stand-in for `gh`. What a restart by
// hand does can't be tried otherwise: it would touch a public release.
const root = fileURLToPath(new URL('..', import.meta.url));
const read = (name: string) => fs.readFileSync(path.join(root, '.github/workflows', name), 'utf-8').replaceAll('\r\n', '\n');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** The `run: |` of a step. */
function script(step: string): string {
  const lines = read('release.yml').split('\n');
  const start = lines.findIndex((l, i) => i > lines.findIndex((x) => x.trim() === `- name: ${step}`) && l.trim() === 'run: |');
  const deep = lines[start]!.indexOf('run:');
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.trim() !== '' && l.search(/\S/) <= deep);
  return rest.slice(0, end === -1 ? undefined : end).map((l) => l.slice(deep + 2)).join('\n');
}

let n = 0;
/** Runs a step for v1.8.0. `gh` notes its calls, and answers with the tag's commit and the files of the release. */
function run(step: string, env: Record<string, string>, attached: string[] = []) {
  const at = path.join(dir, String(++n));
  fs.mkdirSync(path.join(at, 'bin'), { recursive: true });
  const file = 'cascade-ai-vscode-1.8.0.vsix';
  const stand = `#!/bin/bash
echo "${'$'}(basename "$0") $*" >> "$CALLS"
case "$(basename "$0") $*" in
  "gh api repos/me/it/commits/tags/v1.8.0 "*) echo "$TAGGED";;
  "gh release view "*) printf '%s\\n' $ATTACHED;;
  "gh run download "*) mkdir -p vsix; echo rebuilt > vsix/${file};;
  "gh release download "*) mkdir -p vsix; echo released > vsix/${file};;
  "npx "*) echo "published $(cat vsix/${file})" >> "$CALLS";;
esac`;
  for (const name of ['gh', 'npx']) fs.writeFileSync(path.join(at, 'bin', name), stand, { mode: 0o755 });
  const calls = path.join(at, 'calls');
  const output = path.join(at, 'output');
  fs.writeFileSync(calls, ''); fs.writeFileSync(output, '');
  let ok = true;
  try {
    execFileSync('bash', ['-e', '-c', script(step)], { cwd: at, stdio: 'pipe', env: {
      PATH: `${path.join(at, 'bin')}:${process.env['PATH']}`, CALLS: calls, GITHUB_OUTPUT: output, GH_REPO: 'me/it', VERSION: '1.8.0', GITHUB_RUN_ID: '1', ATTACHED: attached.join(' '), ...env,
    } });
  } catch { ok = false; }
  return { ok, calls: fs.readFileSync(calls, 'utf-8'), output: fs.readFileSync(output, 'utf-8').trim() };
}

const tagged = 'a'.repeat(40);
const later = 'b'.repeat(40);

describe.skipIf(process.platform === 'win32')('a release that is started again by hand', () => {
  const which = 'Which commit the release is of';
  it('is built from the commit of its tag, also when main has moved on under the same version', () => {
    expect(run(which, { EXISTS: 'true', GITHUB_SHA: later, TAGGED: tagged }).output).toBe(`commit=${tagged}`);
    expect(run(which, { EXISTS: 'true', GITHUB_SHA: tagged, TAGGED: tagged }).output).toBe(`commit=${tagged}`);
  });

  it('a new one is built from the commit that brought it, and none at all where the tag can\'t be read', () => {
    const made = run(which, { EXISTS: 'false', GITHUB_SHA: later, TAGGED: tagged });
    expect([made.output, made.calls]).toEqual([`commit=${later}`, '']);
    const unread = run(which, { EXISTS: 'true', GITHUB_SHA: later, TAGGED: '{"message":"Not Found"}' });
    expect([unread.ok, unread.output]).toEqual([false, '']);
  });

  it('every job that builds takes that commit', () => {
    const release = read('release.yml');
    const calls = release.match(/uses: \.\/\.github\/workflows\/\S+\n(?: {4}with:\n(?: {6}.*\n)+)?/g) ?? [];
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call).toContain('      ref: ${{ needs.release.outputs.commit }}\n');
    for (const name of ['installers.yml', 'vscode-preview.yml']) {
      const checkouts = read(name).match(/uses: actions\/checkout@.*\n +with:\n +ref: \$\{\{ inputs\.ref \}\}\n/g) ?? [];
      expect(checkouts.length, name).toBe(read(name).match(/uses: actions\/checkout@/g)!.length);
    }
  });

  it('leaves the extension that is attached as it is, and attaches one that is missing', () => {
    const attach = 'Attach the VSIX to the release';
    const again = run(attach, {}, ['latest.yml', 'cascade-ai-vscode-1.8.0.vsix']);
    expect([again.ok, again.calls.includes('upload')]).toEqual([true, false]);
    const missing = run(attach, {}, ['latest.yml', 'cascade-ai-vscode-1.8.0.vsix.old']);
    expect(missing.calls).toContain('gh release upload v1.8.0 vsix/cascade-ai-vscode-1.8.0.vsix\n');
    expect(missing.calls).not.toContain('--clobber');
  });

  it('gives the Marketplace the file of the release, not one that was packed again', () => {
    const { calls } = run('Publish the VSIX', {});
    expect(calls).toContain('published released');
    expect(calls).not.toContain('gh run download');
    expect(read('release.yml')).toMatch(/name: Publish the VS Code extension\n {4}needs: \[release, attach-vscode-extension\]/);
  });
});
