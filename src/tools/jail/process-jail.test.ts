// The process jail for shell, run_code and git. The unit tests run
// everywhere; the ones that launch real commands in bubblewrap run where it
// works (Linux with unprivileged user namespaces, or as root).
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ToolRegistry } from '../registry.js';
import { PrivacyPaths } from '../../core/privacy/paths.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { BUILT_IN_PROTECTED } from '../../config/ignore.js';
import { projectStateDir, statePath } from '../../config/project-state.js';
import { ProcessJail, bwrapArgs, collectHidden, detectJail, homeSecrets, reachesUnder, scrubEnv, seatbeltProfile, toPathspecs, unixSocketFilter, type JailKind, type JailPolicy, withIncludes, withoutCredentials, hostControlSockets, localReceiveHooks, recordMarks, rootLayout, sessionSockets } from './process-jail.js';

const SECRET = 'sk-live-JAILTEST-0123456789';
const LOCAL = 'LOCAL-ONLY-LAUNCH-PLAN';

let ws: string;
beforeAll(async () => {
  ws = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-')));
  // A `.cascade/` left in the project — one an older Cascade wrote, or whose
  // entries the state folder already had — after the state folder is made.
  projectStateDir(ws);
  await fs.mkdir(path.join(ws, '.cascade', 'tmp'), { recursive: true });
  await fs.writeFile(path.join(ws, '.cascade', 'config.json'), `{ "apiKey": "${SECRET}" }`);
  await fs.writeFile(path.join(ws, '.cascade', 'audit_log.db-wal'), 'journal');
  await fs.writeFile(path.join(ws, '.env'), `KEY=${SECRET}`);
  await fs.mkdir(path.join(ws, 'keys'));
  await fs.writeFile(path.join(ws, 'keys', 'server.pem'), 'PEM');
  await fs.mkdir(path.join(ws, 'node_modules', 'pkg'), { recursive: true });
  await fs.writeFile(path.join(ws, 'node_modules', 'pkg', 'fixture.pem'), 'a package test key');
  await fs.mkdir(path.join(ws, 'secret'));
  await fs.writeFile(path.join(ws, 'secret', 'plan.md'), LOCAL);
  await fs.writeFile(path.join(ws, 'notes.md'), 'public notes');
});
afterAll(async () => { await fs.rm(ws, { recursive: true, force: true }); });

function policy(over: Partial<JailPolicy> = {}): JailPolicy {
  const builtIns = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } as never, ws);
  const privacy = new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]);
  return {
    mode: 'auto',
    workspaceRoot: ws,
    isProtected: (rel) => builtIns.isProtected(path.join(ws, rel)),
    isLocalOnly: (rel) => privacy.isLocalOnly(rel),
    hiddenPatterns: (offline) => [...BUILT_IN_PROTECTED, ...(offline ? [] : privacy.localOnlyPatterns())],
    hiddenDirs: [],
    secretValues: () => [SECRET],
    log: () => {},
    // The jailer a test names, found as spawn finds it.
    program: (name) => name,
    ...over,
  };
}

describe('scrubEnv', () => {
  it('removes credential-file hints from command environments', () => {
    const env = scrubEnv({ GOOGLE_APPLICATION_CREDENTIALS: '/creds/gcp.json', AWS_SHARED_CREDENTIALS_FILE: '/creds/aws', KUBECONFIG: '/creds/kube', PATH: '/usr/bin' }, []);
    expect(env).toEqual({ PATH: '/usr/bin' });
  });
  it('takes out provider keys by name and any variable holding a configured secret — nothing else', () => {
    const env = scrubEnv({
      PATH: '/usr/bin', ANTHROPIC_API_KEY: 'a', openai_api_key: 'b', CASCADE_DASHBOARD_SECRET: 'c',
      MY_APP_KEY: SECRET, CUSTOM_AUTH: `Bearer ${SECRET}`, PROXY_URL: `https://u:${SECRET}@proxy`,
      GITHUB_TOKEN: 'ghp_for_git_push', SHORT: 'x',
    }, [SECRET, 'x']);
    expect(env).toEqual({ PATH: '/usr/bin', GITHUB_TOKEN: 'ghp_for_git_push', SHORT: 'x' });
  });
});

describe('late containment review regressions', () => {
  const makePolicy = (root: string, extra: Partial<JailPolicy> = {}) => policy({
    workspaceRoot: root, detect: async () => 'bwrap', isProtected: () => false,
    isLocalOnly: () => false, hiddenPatterns: () => [], hiddenSecrets: () => [], ...extra,
  });

  it.each([true, false])('keeps a durable privacy barrier if a process ends before its command is scanned (bound: %s)', async (bound) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-pending-scan-')));
    try {
      const privacy = new PrivacyPaths([], bound ? { workspaceRoot: root } : {});
      const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } as never, root);
      reg.setPrivacyPaths(privacy);
      const jail = (reg as unknown as { processJail: ProcessJail & { policy: JailPolicy } }).processJail;
      jail.policy.detect = async () => 'bwrap';
      jail.policy.program = (name) => name;
      const prepared = await jail.prepare('true', [], { cwd: root, offline: true, keepGit: true });
      if (!prepared.ok) throw new Error(prepared.reason);
      // A later process must remain safe even if this one never calls done.
      expect(new PrivacyPaths([], { workspaceRoot: root }).isLocalOnly('new-secret.txt')).toBe(true);
      await prepared.launch.done?.();
      // A completed scan releases only the barrier this command added.
      expect(new PrivacyPaths([], { workspaceRoot: root }).isLocalOnly('ordinary.txt')).toBe(false);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  it('rolls back its privacy barrier if command setup cannot persist it', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-barrier-setup-failed-')));
    try {
      const privacy = new PrivacyPaths([], { workspaceRoot: root });
      privacy.addDerived(['earlier-private.txt']);
      const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } as never, root);
      reg.setPrivacyPaths(privacy);
      const jail = (reg as unknown as { processJail: ProcessJail & { policy: JailPolicy } }).processJail;
      jail.policy.detect = async () => 'bwrap';
      jail.policy.program = (name) => name;
      const record = statePath(root, 'privacy-derived.json');
      const real = fsSync.renameSync;
      const spy = vi.spyOn(fsSync, 'renameSync').mockImplementation((from, to) => {
        if (String(to) === record) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
        return real(from, to);
      });
      try {
        await expect(jail.prepare('true', [], { cwd: root, offline: true, keepGit: true }).then((r) => r.ok)).rejects.toThrow(/ENOSPC/);
      } finally { spy.mockRestore(); }
      expect(privacy.isLocalOnly('public.txt')).toBe(false);
      privacy.saveUnsaved();
      const next = new PrivacyPaths([], { workspaceRoot: root });
      expect(next.isLocalOnly('public.txt')).toBe(false);
      expect(next.isLocalOnly('earlier-private.txt')).toBe(true);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  it('retries a failed barrier removal without making it public in memory', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-barrier-remove-failed-')));
    try {
      const privacy = new PrivacyPaths([], { workspaceRoot: root });
      const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } as never, root);
      reg.setPrivacyPaths(privacy);
      const jail = (reg as unknown as { processJail: ProcessJail & { policy: JailPolicy } }).processJail;
      jail.policy.detect = async () => 'bwrap'; jail.policy.program = (name) => name;
      const prepared = await jail.prepare('true', [], { cwd: root, offline: true, keepGit: true });
      if (!prepared.ok) throw new Error(prepared.reason);
      const record = statePath(root, 'privacy-derived.json');
      const real = fsSync.renameSync;
      const spy = vi.spyOn(fsSync, 'renameSync').mockImplementation((from, to) => {
        if (String(to) === record) throw new Error('REMOVE_BARRIER_FAILED');
        return real(from, to);
      });
      try { await prepared.launch.done?.(); } finally { spy.mockRestore(); }
      expect(privacy.isLocalOnly('public.txt')).toBe(true);
      privacy.saveUnsaved();
      expect(new PrivacyPaths([], { workspaceRoot: root }).isLocalOnly('public.txt')).toBe(false);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  it('does not require read access to unrelated ancestors to flush git trust', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-trust-ancestor-')));
    const state = projectStateDir(root);
    const real = fsSync.openSync;
    const spy = vi.spyOn(fsSync, 'openSync').mockImplementation((file, flags, ...rest) => {
      if (String(file) === path.dirname(state) && flags === 'r') throw new Error('ANCESTOR_NOT_READABLE');
      return real(file, flags, ...rest);
    });
    try {
      const run = await new ProcessJail(makePolicy(root)).prepare('true', [], { cwd: root, offline: false, keepGit: true });
      expect(run.ok).toBe(true);
      if (run.ok) await run.launch.done?.();
    } finally { spy.mockRestore(); await fs.rm(root, { recursive: true, force: true }); }
  });

  it('does not launch until the scan barrier temporary file can be flushed', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-barrier-flush-')));
    try {
      const privacy = new PrivacyPaths([], { workspaceRoot: root });
      const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } as never, root);
      reg.setPrivacyPaths(privacy);
      const jail = (reg as unknown as { processJail: ProcessJail & { policy: JailPolicy } }).processJail;
      jail.policy.detect = async () => 'bwrap'; jail.policy.program = (name) => name;
      const record = statePath(root, 'privacy-derived.json');
      const real = fsSync.openSync;
      const spy = vi.spyOn(fsSync, 'openSync').mockImplementation((file, flags, ...rest) => {
        if (String(file).startsWith(`${record}.`) && flags === 'r+') throw new Error('BARRIER_FLUSH_FAILED');
        return real(file, flags, ...rest);
      });
      try {
        await expect(jail.prepare('true', [], { cwd: root, offline: true, keepGit: true }).then((r) => r.ok)).rejects.toThrow(/BARRIER_FLUSH_FAILED/);
      } finally { spy.mockRestore(); }
      privacy.saveUnsaved();
      expect(new PrivacyPaths([], { workspaceRoot: root }).isLocalOnly('public.txt')).toBe(false);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  it('refuses a command until the initial git trust baseline is durable', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-trust-durable-')));
    const record = statePath(root, 'git-config-trust.json');
    const real = fsSync.writeFileSync;
    const spy = vi.spyOn(fsSync, 'writeFileSync').mockImplementation((file, ...rest) => {
      if (String(file) === record) throw Object.assign(new Error('EROFS'), { code: 'EROFS' });
      return real(file, ...(rest as [never]));
    });
    try {
      await expect(new ProcessJail(makePolicy(root)).prepare('true', [], { cwd: root, offline: false, keepGit: true }).then((r) => r.ok))
        .rejects.toThrow(/trust|EROFS/);
    } finally { spy.mockRestore(); }
    const retry = await new ProcessJail(makePolicy(root)).prepare('true', [], { cwd: root, offline: false, keepGit: true });
    expect(retry.ok).toBe(true);
    if (retry.ok) await retry.launch.done?.();
    expect(fsSync.existsSync(record)).toBe(true);
    await fs.rm(root, { recursive: true, force: true });
  });

  it('refuses commands until an existing git trust record can be flushed too', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-trust-flush-')));
    const record = statePath(root, 'git-config-trust.json');
    const spy = vi.spyOn(fsSync, 'fsyncSync').mockImplementation(() => { throw new Error('FSYNC_FAILED'); });
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(new ProcessJail(makePolicy(root)).prepare('true', [], { cwd: root, offline: false, keepGit: true }).then((r) => r.ok)).rejects.toThrow(/FSYNC_FAILED/);
      }
    } finally { spy.mockRestore(); }
    expect(fsSync.existsSync(record)).toBe(true);
    const run = await new ProcessJail(makePolicy(root)).prepare('true', [], { cwd: root, offline: false, keepGit: true });
    if (!run.ok) throw new Error(run.reason);
    await run.launch.done?.();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('keeps the privacy barrier without rejecting cleanup when its record becomes unreadable', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-scan-record-failed-')));
    try {
      const privacy = new PrivacyPaths([], { workspaceRoot: root });
      const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } as never, root);
      reg.setPrivacyPaths(privacy);
      const jail = (reg as unknown as { processJail: ProcessJail & { policy: JailPolicy } }).processJail;
      jail.policy.detect = async () => 'bwrap';
      jail.policy.program = (name) => name;
      const prepared = await jail.prepare('true', [], { cwd: root, offline: true, keepGit: true });
      if (!prepared.ok) throw new Error(prepared.reason);
      const record = statePath(root, 'privacy-derived.json');
      const kept = await fs.readFile(record);
      await fs.rm(record); await fs.mkdir(record);
      await expect(prepared.launch.done?.()).resolves.toMatch(/privacy record|local-only/);
      await fs.rm(record, { recursive: true }); await fs.writeFile(record, kept);
      expect(new PrivacyPaths([], { workspaceRoot: root }).isLocalOnly('unscanned.txt')).toBe(true);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  it.each(['public', '.'])('marks an indeterminate post-command subtree %s before releasing it', async (unreadable) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-unreadable-after-')));
    await fs.mkdir(path.join(root, 'public'));
    const privacy = new PrivacyPaths([], { workspaceRoot: root });
    const jail = new ProcessJail(makePolicy(root, { taint: (rels) => privacy.addDerived(rels), saveMarks: () => privacy.saveUnsaved() }));
    const prepared = await jail.prepare('true', [], { cwd: root, offline: true, keepGit: true });
    if (!prepared.ok) throw new Error(prepared.reason);
    await fs.writeFile(path.join(root, 'public', 'secret.txt'), LOCAL);
    const blocked = unreadable === '.' ? root : path.join(root, unreadable);
    const real = fs.readdir;
    const spy = vi.spyOn(fs, 'readdir').mockImplementation(((dir: fsSync.PathLike, ...args: unknown[]) => {
      if (String(dir) === blocked) return Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
      return (real as (...args: unknown[]) => unknown)(dir, ...args);
    }) as typeof fs.readdir);
    try { await prepared.launch.done?.(); } finally { spy.mockRestore(); }
    const next = new PrivacyPaths([], { workspaceRoot: root });
    expect(next.isLocalOnly('public/secret.txt')).toBe(true);
    if (unreadable === '.') expect(next.isLocalOnly('elsewhere.txt')).toBe(true);
    await fs.rm(root, { recursive: true, force: true });
  });

  it('masks credential-file paths and their hard-link aliases, while git retains its credentials', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-env-credentials-')));
    const outside = `${root}-creds`;
    await fs.mkdir(outside);
    try {
      const key = path.join(outside, 'service-account.json');
      const kube = path.join(outside, 'cluster');
      await fs.writeFile(key, SECRET); await fs.writeFile(kube, SECRET);
      await fs.link(key, path.join(root, 'public.json'));
      vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', key);
      vi.stubEnv('AWS_WEB_IDENTITY_TOKEN_FILE', kube);
      vi.stubEnv('AZURE_FEDERATED_TOKEN_FILE', kube);
      vi.stubEnv('CLOUDSDK_CONFIG', outside);
      vi.stubEnv('AZURE_CONFIG_DIR', outside);
      vi.stubEnv('KUBECONFIG', [path.relative(root, kube), key].join(path.delimiter));
      const jail = new ProcessJail(makePolicy(root));
      const run = await jail.prepare('true', [], { cwd: root, offline: false });
      expect(run.ok && run.launch.args).toEqual(expect.arrayContaining([key, kube, path.join(root, 'public.json')]));
      expect(run.ok && run.launch.env).not.toHaveProperty('AWS_WEB_IDENTITY_TOKEN_FILE');
      expect(run.ok && run.launch.env).not.toHaveProperty('AZURE_FEDERATED_TOKEN_FILE');
      expect(run.ok && run.launch.env).not.toHaveProperty('CLOUDSDK_CONFIG');
      expect(run.ok && run.launch.env).not.toHaveProperty('AZURE_CONFIG_DIR');
      expect(run.ok && run.launch.args).toContain(outside);
      if (run.ok) await run.launch.done?.();
      const git = await jail.prepare('git', [], { cwd: root, offline: false, keepGit: true, confinesItself: true });
      expect(git.ok && git.launch.args).not.toContain(key);
      if (git.ok) await git.launch.done?.();
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(root, { recursive: true, force: true });
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});

describe('collectHidden', () => {
  // Directories are hidden whole where they can be — Cascade's folder, and one
  // whose every child a pattern names — so a file created in one while a
  // command runs is hidden too, not only the files there when it started.
  it('hides Cascade\'s folder but its scratch, the secrets, and a local-only folder whole — not package fixtures', async () => {
    const hidden = (await collectHidden(policy(), false)).sort((a, b) => a.path.localeCompare(b.path));
    expect(hidden.map((h) => [path.relative(ws, h.path), h.dir])).toEqual([
      ['.cascade', true], ['.env', false], ['keys/server.pem', false], ['secret', true],
    ]);
    expect(hidden[0]!.keep).toEqual([path.join(ws, '.cascade', 'tmp')]);
  });

  it('leaves local-only paths in view of a caller that is local-only itself', async () => {
    const hidden = (await collectHidden(policy(), true)).map((h) => path.relative(ws, h.path));
    expect(hidden).not.toContain('secret');
    expect(hidden).toContain('.cascade');
  });

  it('hides a directory matched whole as a directory, and the directories outside it is given', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-global-'));
    const hidden = await collectHidden(policy({ isLocalOnly: (rel) => rel === 'secret/', hiddenDirs: [outside, '/nonexistent/x'] }), false);
    expect(hidden).toContainEqual({ path: path.join(ws, 'secret'), dir: true });
    expect(hidden).toContainEqual({ path: await fs.realpath(outside), dir: true });
    expect(hidden.some((h) => h.path.startsWith('/nonexistent'))).toBe(false);
    await fs.rm(outside, { recursive: true, force: true });
  });
});

// readdir calls a symlink a symlink, so one to a directory covered whole —
// `secret/**` with `secret` a link — was judged by its bare name, and left
// in view for a command to follow.
describe('collectHidden — symlinks', () => {
  it('hides what a covered symlink leads to: a directory whole, and a file where it lies', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-links-')));
    try {
      await fs.mkdir(path.join(dir, 'plans'));
      await fs.writeFile(path.join(dir, 'plans', 'q3.md'), LOCAL);
      await fs.symlink(path.join(dir, 'plans'), path.join(dir, 'secret'));
      await fs.writeFile(path.join(dir, 'real.env'), 'KEY=1');
      await fs.symlink(path.join(dir, 'real.env'), path.join(dir, '.env'));
      await fs.symlink(path.join(dir, 'missing'), path.join(dir, 'secret-dangling'));
      const privacy = new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]);
      const hidden = await collectHidden(policy({ workspaceRoot: dir, isLocalOnly: (rel) => privacy.isLocalOnly(rel) }), false);
      expect(hidden).toContainEqual({ path: path.join(dir, 'plans'), dir: true });
      expect(hidden).toContainEqual({ path: path.join(dir, '.env'), dir: false });
      expect(hidden).toContainEqual({ path: path.join(dir, 'real.env'), dir: false });
      // A local-only caller sees its own paths.
      const own = await collectHidden(policy({ workspaceRoot: dir, isLocalOnly: (rel) => privacy.isLocalOnly(rel) }), true);
      expect(own.some((h) => h.path === path.join(dir, 'plans'))).toBe(false);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

// A rule can name a file inside a symlinked folder by the link's name —
// `alias/secret.txt` with `alias -> data` — and no walk of `data` meets it.
describe('collectHidden — a rule that reaches through a symlinked folder', () => {
  const withRule = async (pattern: string, build: (dir: string) => Promise<void>, limit?: number) => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-through-')));
    try {
      await build(dir);
      const privacy = new PrivacyPaths([{ pattern, policy: 'local-only' }]);
      const hidden = await collectHidden(policy({
        workspaceRoot: dir,
        isLocalOnly: (rel) => privacy.isLocalOnly(rel),
        hiddenPatterns: (offline) => [...BUILT_IN_PROTECTED, ...(offline ? [] : privacy.localOnlyPatterns())],
      }), false, undefined, limit);
      return { dir, hidden };
    } catch (err) {
      await fs.rm(dir, { recursive: true, force: true });
      throw err;
    }
  };

  it('hides the file where it really is, which hides it by both names', async () => {
    const { dir, hidden } = await withRule('alias/secret.txt', async (d) => {
      await fs.mkdir(path.join(d, 'data'));
      await fs.writeFile(path.join(d, 'data', 'secret.txt'), LOCAL);
      await fs.writeFile(path.join(d, 'data', 'open.txt'), 'fine');
      await fs.symlink(path.join(d, 'data'), path.join(d, 'alias'));
    });
    expect(hidden).toContainEqual({ path: path.join(dir, 'data', 'secret.txt'), dir: false });
    expect(hidden.some((h) => h.path.endsWith('open.txt'))).toBe(false);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('refuses a cyclic alias rule rather than leave the paths it names visible', async () => {
    await expect(withRule('loop/**/x.txt', async (d) => {
      await fs.symlink(d, path.join(d, 'loop'), 'junction');
      await fs.writeFile(path.join(d, 'x.txt'), LOCAL);
    })).rejects.toThrow(/cyclic symlink/);
  });

  it('refuses commands rather than leave a rule unchecked in a folder too big to read', async () => {
    await expect(withRule('alias/secret.txt', async (d) => {
      await fs.mkdir(path.join(d, 'data'));
      for (let i = 0; i < 20; i++) await fs.writeFile(path.join(d, 'data', `f${i}`), '');
      await fs.symlink(path.join(d, 'data'), path.join(d, 'alias'));
    }, 10)).rejects.toThrow(/"alias" is a symlinked folder in which a protection or privacy rule can name a file/);
  });

  it('walks a linked folder outside the workspace for every rule, `.env` at any depth too', async () => {
    // No other walk meets what it holds: the workspace's is of the workspace.
    const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-outside-')));
    try {
      await fs.mkdir(path.join(outside, 'sub'));
      await fs.writeFile(path.join(outside, 'sub', '.env'), `KEY=${SECRET}`);
      await fs.writeFile(path.join(outside, 'open.txt'), 'fine');
      const { dir, hidden } = await withRule('secret/**', async (d) => {
        await fs.symlink(outside, path.join(d, 'shared'));
      });
      expect(hidden).toContainEqual({ path: path.join(outside, 'sub', '.env'), dir: false });
      expect(hidden.some((h) => h.path.endsWith('open.txt'))).toBe(false);
      await fs.rm(dir, { recursive: true, force: true });
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  // node_modules was never walked, so a rule naming a path in it by that
  // name hid nothing from commands.
  it('walks installed packages for a rule that names a path in them, and only then', async () => {
    const build = async (d: string) => {
      await fs.mkdir(path.join(d, 'node_modules', 'private-pkg'), { recursive: true });
      await fs.writeFile(path.join(d, 'node_modules', 'private-pkg', 'index.js'), LOCAL);
      await fs.mkdir(path.join(d, 'node_modules', 'certs'), { recursive: true });
      await fs.writeFile(path.join(d, 'node_modules', 'certs', 'bundle.pem'), 'a bundle the package needs');
    };
    const named = await withRule('node_modules/private-pkg/**', build);
    expect(named.hidden.map((h) => h.path)).toContain(path.join(named.dir, 'node_modules', 'private-pkg'));
    await fs.rm(named.dir, { recursive: true, force: true });
    const unnamed = await withRule('secret/**', build);
    expect(unnamed.hidden.some((h) => h.path.includes('node_modules'))).toBe(false);
    await fs.rm(unnamed.dir, { recursive: true, force: true });
  });

  it('reads no linked folder that no rule reaches into by name', async () => {
    // A limit of zero would refuse at the first linked entry read.
    const { dir } = await withRule('secret/**', async (d) => {
      await fs.mkdir(path.join(d, 'data'));
      await fs.writeFile(path.join(d, 'data', 'a'), '');
      await fs.symlink(path.join(d, 'data'), path.join(d, 'alias'));
    }, 0);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each(['node_modules/private-pkg/**', 'NODE_MODULES/private-pkg/**', '**/node_modules/private-pkg/**'])('masks an explicit dependency rule %s through a symlinked node_modules', async (pattern) => {
    const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-linked-deps-')));
    try {
      await fs.mkdir(path.join(outside, 'private-pkg'));
      await fs.writeFile(path.join(outside, 'private-pkg', 'index.js'), LOCAL);
      const { dir, hidden } = await withRule(pattern, async (d) => {
        await fs.symlink(outside, path.join(d, 'node_modules'), 'junction');
      });
      try {
        expect(hidden).toContainEqual({ path: path.join(outside, 'private-pkg'), dir: true });
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});

// A protected file in a folder that can be entered but not listed, with a
// name elsewhere in the workspace: the folder was hidden whole, but the
// search for its files' other names could not look in, and found none.
describe('collectHidden — other names of files in a folder it cannot list', () => {
  it('hides every file with other names, bar installed packages, when a hidden folder cannot be read through', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-unlisted-')));
    const locked = path.join(dir, 'locked');
    try {
      await fs.mkdir(locked);
      await fs.writeFile(path.join(locked, 'creds.txt'), SECRET);
      await fs.link(path.join(locked, 'creds.txt'), path.join(dir, 'public.txt'));
      await fs.mkdir(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
      await fs.writeFile(path.join(dir, 'node_modules', 'pkg', 'a.js'), 'x');
      await fs.link(path.join(dir, 'node_modules', 'pkg', 'a.js'), path.join(dir, 'node_modules', 'pkg', 'b.js'));
      await fs.writeFile(path.join(dir, 'plain.txt'), 'x');
      const readdir = fs.readdir.bind(fs);
      const denied = vi.spyOn(fsSync.promises, 'readdir').mockImplementation((async (p: string, o?: object) => {
        if (path.resolve(String(p)) === locked) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        return readdir(p, o as never);
      }) as never);
      let hidden;
      try {
        hidden = await collectHidden(policy({ workspaceRoot: dir }), false);
      } finally {
        denied.mockRestore();
      }
      const paths = hidden.map((h) => h.path);
      expect(hidden).toContainEqual({ path: locked, dir: true });
      expect(paths).toContain(path.join(dir, 'public.txt'));
      expect(paths).not.toContain(path.join(dir, 'plain.txt'));
      expect(paths.some((p) => p.includes('node_modules'))).toBe(false);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('reachesUnder', () => {
  it('is true for an anchored pattern that names something inside the folder', () => {
    expect(reachesUnder('alias/secret.txt', 'alias')).toBe(true);
    expect(reachesUnder('/alias/secret.txt', 'alias')).toBe(true);
    expect(reachesUnder('al*/secret.txt', 'alias')).toBe(true);
    expect(reachesUnder('[ab]lias/x', 'alias')).toBe(true);
    expect(reachesUnder('a/**', 'a/b')).toBe(true);
    expect(reachesUnder('a/b/c', 'a')).toBe(true);
    expect(reachesUnder('a/?/c', 'a/b')).toBe(true);
  });

  it('is false where the walk of the real folder already meets the name, or nothing inside is named', () => {
    expect(reachesUnder('secret.txt', 'alias')).toBe(false);
    expect(reachesUnder('alias/', 'alias')).toBe(false);
    expect(reachesUnder('**/secret.txt', 'alias')).toBe(false);
    expect(reachesUnder('other/x', 'alias')).toBe(false);
    expect(reachesUnder('a/b', 'a/b')).toBe(false);
    expect(reachesUnder('!alias/x', 'alias')).toBe(false);
    expect(reachesUnder('# alias/x', 'alias')).toBe(false);
    expect(reachesUnder('a.b/x', 'axb')).toBe(false);
  });

  it('reads escapes and trailing spaces as the privacy matcher does', () => {
    expect(reachesUnder('my\\ dir/x', 'my dir')).toBe(true);
    expect(reachesUnder('a\\*/x', 'a*')).toBe(true);
    expect(reachesUnder('a\\*/x', 'ab')).toBe(false);
    expect(reachesUnder('alias/x   ', 'alias')).toBe(true);
  });
});

describe('toPathspecs', () => {
  it('turns gitignore patterns into git pathspecs, anchored where the pattern is', () => {
    expect(toPathspecs(['.env', '.cascade/config.json', 'secret/**', 'build/', '!keep.md', '# note'])).toEqual([
      ':(glob)**/.env', ':(glob)**/.env/**',
      ':(glob).cascade/config.json', ':(glob).cascade/config.json/**',
      ':(glob)secret/**',
      ':(glob)**/build', ':(glob)**/build/**',
    ]);
  });

  it('takes trailing slashes off in linear time', () => {
    const started = Date.now();
    expect(toPathspecs([`x${'/'.repeat(100_000)}y`]).length).toBeGreaterThan(0);
    expect(toPathspecs([`${'/'.repeat(100_000)}x`]).length).toBeGreaterThan(0);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('keeps an escaped trailing space, as git and the privacy matcher do, and drops the others', () => {
    expect(toPathspecs(['secret\\ ', 'plain  ', 'two\\\\ ', '\t'])).toEqual([
      ':(glob)**/secret\\ ', ':(glob)**/secret\\ /**',
      ':(glob)**/plain', ':(glob)**/plain/**',
      ':(glob)**/two\\\\', ':(glob)**/two\\\\/**',
      ':(glob)**/\t', ':(glob)**/\t/**',
    ]);
    expect(toPathspecs(['   ', 'lone\\', '\uFEFF', 'line\r\n'])).toEqual([':(glob)**/line', ':(glob)**/line/**']);
  });

  // Windows cannot name a file with a trailing space.
  it.skipIf(process.platform === 'win32')('gives git a pathspec that finds a staged file whose name ends in a space', async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-pathspec-'));
    try {
      execFileSync('git', ['-C', repo, 'init', '-q']);
      await fs.writeFile(path.join(repo, 'secret '), 'x');
      await fs.writeFile(path.join(repo, 'secret'), 'y');
      execFileSync('git', ['-C', repo, 'add', '.']);
      const listed = execFileSync('git', ['-C', repo, 'ls-files', '-z', '--', ...toPathspecs(['secret\\ '])], { encoding: 'utf8' });
      expect(listed.split('\0').filter(Boolean)).toEqual(['secret ']);
    } finally {
      await fs.rm(repo, { recursive: true, force: true });
    }
  });
});

describe('unixSocketFilter', () => {
  it('is a cBPF program for x64 and arm64, and nothing elsewhere', () => {
    expect(unixSocketFilter('x64')?.length).toBe((13 + 16) * 8);
    expect(unixSocketFilter('arm64')?.length).toBe((13 + 16) * 8);
    expect(unixSocketFilter('ia32')).toBeNull();
  });
});

describe('the launch each jailer is given', () => {
  const hidden = [{ path: '/w/.env', dir: false }, { path: '/home/u/.cascade-ai', dir: true }];

  it('bubblewrap: the host, its own processes, the hidden paths mounted over, no network for a local-only caller', () => {
    const args = bwrapArgs(hidden, true, '/w', 'sh', ['-c', 'ls']);
    expect(args.slice(0, 13)).toEqual(['--die-with-parent', '--new-session', '--unshare-pid', '--cap-drop', 'ALL', '--bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-net']);
    expect(args).toEqual(expect.arrayContaining(['--ro-bind', '/dev/null', '/w/.env', '--tmpfs', '/home/u/.cascade-ai']));
    expect(args.slice(-6)).toEqual(['--chdir', '/w', '--', 'sh', '-c', 'ls']);
    expect(bwrapArgs(hidden, false, '/w', 'sh', [])).not.toContain('--unshare-net');
  });

  it('bubblewrap: a hidden directory\'s kept parts mounted back', () => {
    const args = bwrapArgs([{ path: '/w/.cascade', dir: true, keep: ['/w/.cascade/tmp'] }], false, '/w', 'sh', []);
    expect(args.join(' ')).toContain('--tmpfs /w/.cascade --bind /w/.cascade/tmp /w/.cascade/tmp');
  });

  it('sandbox-exec: the same paths denied, and writes to the read-only files', () => {
    expect(seatbeltProfile([{ path: '/w/.cascade', dir: true, keep: ['/w/.cascade/tmp'] }]))
      .toMatch(/\(deny file-read\* file-write\* \(subpath "\/w\/.cascade"\)\)\n\(allow file-read\* file-write\* \(subpath "\/w\/.cascade\/tmp"\)\)/);
    const profile = seatbeltProfile([...hidden, { path: '/w/a "b".txt', dir: false }], ['/w/.cascadeignore']);
    expect(profile).toContain('(literal "/w/.env")');
    expect(profile).toContain('(subpath "/home/u/.cascade-ai")');
    expect(profile).toContain('(literal "/w/a \\"b\\".txt")');
    expect(profile).toContain('(deny file-write* (literal "/w/.cascadeignore"))');
    expect(profile).not.toContain('network');
  });

  const layout = { writable: ['/tmp/w'], readOnly: ['/tmp/w/.git'], scratch: ['/tmp', '/home/u/.cache'] };

  it('bubblewrap, for a local-only caller: the host read-only, private scratch, the workspace writable but its git store', () => {
    const args = bwrapArgs(hidden, true, '/tmp/w', 'sh', [], layout).join(' ');
    expect(args).toContain('--ro-bind / / --tmpfs /tmp --tmpfs /home/u/.cache --bind /tmp/w /tmp/w --ro-bind /tmp/w/.git /tmp/w/.git --dev /dev');
    expect(args).not.toContain('--bind / /');
    // The read-only parts go on before the masks, so a mask over one stays on.
    const masked = bwrapArgs([{ path: '/tmp/w/.git', dir: true }], true, '/tmp/w', 'sh', [], layout);
    expect(masked.lastIndexOf('--tmpfs')).toBeGreaterThan(masked.indexOf('/tmp/w/.git'));
    expect(masked.slice(masked.lastIndexOf('--tmpfs'), masked.lastIndexOf('--tmpfs') + 2)).toEqual(['--tmpfs', '/tmp/w/.git']);
    // A working directory the scratch would hide is mounted back, read-only.
    expect(bwrapArgs(hidden, true, '/tmp/other', 'sh', [], layout).join(' ')).toContain('--ro-bind /tmp/other /tmp/other');
  });

  it('sandbox-exec: what is hidden inside a kept folder denied again after the folder is allowed', () => {
    const profile = seatbeltProfile([
      { path: '/w/.cascade', dir: true, keep: ['/w/.cascade/tmp'] },
      { path: '/w/.cascade/tmp/notes.txt', dir: false },
    ]);
    const lines = profile.split('\n');
    const allow = lines.findIndex((l) => l.startsWith('(allow file-read* file-write* (subpath "/w/.cascade/tmp")'));
    const again = lines.findIndex((l, i) => i > allow && l.includes('(literal "/w/.cascade/tmp/notes.txt")') && l.startsWith('(deny'));
    expect(allow).toBeGreaterThan(0);
    expect(again).toBeGreaterThan(allow);
  });
});

describe('ProcessJail.prepare — which way a command runs', () => {
  const none = async (): Promise<JailKind | null> => null;
  const bwrap = async (): Promise<JailKind | null> => 'bwrap';

  it('"off" runs it as it is, environment and all', async () => {
    process.env['ANTHROPIC_API_KEY'] = 'kept-when-off';
    const r = await new ProcessJail(policy({ mode: 'off', detect: none })).prepare('sh', ['-c', 'x'], { cwd: ws, offline: false });
    delete process.env['ANTHROPIC_API_KEY'];
    expect(r.ok && r.launch.jail).toBe(null);
    expect(r.ok && r.launch.env['ANTHROPIC_API_KEY']).toBe('kept-when-off');
  });

  // Taking the keys out of the environment leaves the files on disk, so a
  // command that names one is refused where there is no jail to hide it.
  it('"auto" without a jailer runs a command unjailed with the keys taken out, and refuses one naming a protected file', async () => {
    process.env['OPENAI_API_KEY'] = 'removed-by-scrub';
    const ran = await new ProcessJail(policy({ detect: none })).prepare('sh', ['-c', 'ls'], { cwd: ws, offline: false });
    delete process.env['OPENAI_API_KEY'];
    expect(ran.ok && ran.launch.unsandboxed).toBe(true);
    expect(ran.ok && ran.launch.jail).toBe(null);
    expect(ran.ok && ran.launch.env['OPENAI_API_KEY']).toBeUndefined();
    const named = await new ProcessJail(policy({ detect: none })).prepare('sh', ['-c', 'cat .env'], { cwd: ws, offline: false });
    expect(named.ok).toBe(false);
    expect(!named.ok && named.reason).toMatch(/names \.env.*no sandbox.*was not run/);
    expect(!named.ok && named.reason).toMatch(/Settings → Commands/);
  });

  it('"auto" without a jailer still runs the git tool, with the keys taken out, and says so once', async () => {
    const said: string[] = [];
    const jail = new ProcessJail(policy({ detect: none, log: (m) => said.push(m) }));
    process.env['OPENAI_API_KEY'] = 'removed';
    const r = await jail.prepare('git', [], { cwd: ws, offline: false, keepGit: true, confinesItself: true });
    await jail.prepare('git', [], { cwd: ws, offline: false, keepGit: true, confinesItself: true });
    delete process.env['OPENAI_API_KEY'];
    expect(r.ok && r.launch.file).toBe('git');
    expect(r.ok && r.launch.env['OPENAI_API_KEY']).toBeUndefined();
    expect(said).toHaveLength(1);
  });

  it('without a jailer, shell and run_code run with the keys taken out, "off" runs them as they are, and "never" runs nothing', async () => {
    const make = (mode: 'auto' | 'off', commands: 'sandboxed' | 'never' = 'sandboxed') => {
      const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {}, processJail: mode, commands } as never, ws);
      // As on Windows, or a Linux without working bubblewrap.
      (reg as unknown as { processJail: { policy: JailPolicy } }).processJail.policy.detect = none;
      reg.setSecretValues(() => [SECRET]);
      return reg;
    };
    const marker = path.join(ws, 'ran-without-jail.txt');
    const exec = { tierId: 't3', sessionId: 's' };
    process.env['ANTHROPIC_API_KEY'] = 'removed-by-scrub';
    process.env['MY_CONFIGURED'] = SECRET;
    const probe = `node -e "require('fs').writeFileSync(process.argv[1], JSON.stringify({ a: process.env.ANTHROPIC_API_KEY ?? null, c: process.env.MY_CONFIGURED ?? null, p: !!process.env.PATH }))" ${JSON.stringify(marker)}`;
    try {
      await make('auto').execute('shell', { command: probe }, exec);
      expect(JSON.parse(fsSync.readFileSync(marker, 'utf8'))).toEqual({ a: null, c: null, p: true });
      await fs.rm(marker, { force: true });
      await make('auto').execute('run_code', { language: 'nodejs', code: `require('fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ a: process.env.ANTHROPIC_API_KEY ?? null, c: process.env.MY_CONFIGURED ?? null }))` }, exec);
      expect(JSON.parse(fsSync.readFileSync(marker, 'utf8'))).toEqual({ a: null, c: null });
      await fs.rm(marker, { force: true });
      await make('off').execute('shell', { command: probe }, exec);
      expect(JSON.parse(fsSync.readFileSync(marker, 'utf8'))).toMatchObject({ a: 'removed-by-scrub', c: SECRET });
      await fs.rm(marker, { force: true });
      await expect(make('auto', 'never').execute('shell', { command: `echo ran > ${marker}` }, exec)).rejects.toThrow(/Never run commands/);
      await expect(make('auto', 'never').execute('run_code', { language: 'python', code: 'print(1)' }, exec)).rejects.toThrow(/Never run commands/);
      expect(fsSync.existsSync(marker)).toBe(false);
    } finally {
      delete process.env['ANTHROPIC_API_KEY'];
      delete process.env['MY_CONFIGURED'];
      await fs.rm(marker, { force: true });
    }
  });

  it('refuses a local-only caller when there is no jail to cut its network', async () => {
    const r = await new ProcessJail(policy({ detect: none })).prepare('sh', [], { cwd: ws, offline: true });
    expect(r.ok).toBe(false);
  });

  it('refuses outright when the jailer named is not there', async () => {
    const r = await new ProcessJail(policy({ mode: 'bwrap', detect: none })).prepare('sh', [], { cwd: ws, offline: false });
    expect(!r.ok && r.reason).toMatch(/"bwrap", which is not available/);
  });

  // Only the workspace's secrets and Cascade's own were hidden: an approved
  // `cat ~/.ssh/id_rsa` handed the key to the model that asked for it.
  it('hides credentials in the home folder from commands, but not from the git tool', async () => {
    const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-home-secrets-')));
    try {
      await fs.mkdir(path.join(home, '.ssh'));
      await fs.writeFile(path.join(home, '.ssh', 'id_rsa'), 'KEY');
      await fs.writeFile(path.join(home, '.netrc'), 'machine x password y');
      const jail = new ProcessJail(policy({ detect: bwrap, hiddenSecrets: () => homeSecrets(home, undefined) }));
      const shell = await jail.prepare('sh', ['-c', 'ls'], { cwd: ws, offline: false });
      expect(shell.ok && shell.launch.args).toEqual(expect.arrayContaining(['--tmpfs', path.join(home, '.ssh'), '--ro-bind', '/dev/null', path.join(home, '.netrc')]));
      const git = await jail.prepare('git', [], { cwd: ws, offline: false, keepGit: true });
      expect(git.ok && git.launch.args).not.toContain(path.join(home, '.ssh'));
    } finally {
      await fs.rm(home, { recursive: true, force: true });
    }
    expect(homeSecrets('/h', '/xdg')).toEqual(expect.arrayContaining(['/h/.ssh', '/h/.aws', '/h/.config/gh', '/xdg/gh', '/h/.docker/config.json']));
  });

  it('wraps it in the jailer there is', async () => {
    const r = await new ProcessJail(policy({ detect: bwrap })).prepare('sh', ['-c', 'ls'], { cwd: ws, offline: false });
    expect(r.ok && r.launch.file).toBe('bwrap');
    expect(r.ok && r.launch.args).toEqual(expect.arrayContaining(['--tmpfs', path.join(ws, '.cascade'), '--ro-bind', '/dev/null', path.join(ws, '.env')]));
  });

  // sandbox-exec has no mount boundary to stop a hard link from outside the
  // workspace, nor a process namespace to end a child left running: what a
  // local-only command writes could land where it cannot be marked.
  it('sandbox-exec: auto runs commands unjailed as with no jail (never as a local-only caller), and git gets only its hermetic fallback', async () => {
    const jail = new ProcessJail(policy({ detect: async () => 'sandbox-exec' }));
    const local = await jail.prepare('/bin/sh', ['-c', 'true'], { cwd: ws, offline: true });
    expect(local.ok).toBe(false);
    const open = await jail.prepare('/bin/sh', ['-c', 'true'], { cwd: ws, offline: false });
    expect(open.ok && open.launch.jail).toBe(null);
    expect(open.ok && open.launch.unsandboxed).toBe(true);
    const explicitCommand = await new ProcessJail(policy({ mode: 'sandbox-exec', detect: async () => 'sandbox-exec' }))
      .prepare('/bin/sh', ['-c', 'true'], { cwd: ws, offline: false });
    expect(explicitCommand.ok).toBe(false);
    const git = await jail.prepare('git', ['status'], { cwd: ws, offline: false, keepGit: true, confinesItself: true });
    expect(git.ok && git.launch.unconfined).toBe(true);
    if (git.ok) await git.launch.done?.();
    const explicit = await new ProcessJail(policy({ mode: 'sandbox-exec', detect: async () => 'sandbox-exec' }))
      .prepare('git', [], { cwd: ws, offline: false, keepGit: true, confinesItself: true });
    expect(explicit.ok).toBe(false);
  });

  it('loads the socket filter for a local-only caller, through a shell that opens it', async () => {
    const r = await new ProcessJail(policy({ detect: bwrap })).prepare('sh', ['-c', 'ls'], { cwd: ws, offline: true });
    expect(r.ok && r.launch.file).toBe('/bin/sh');
    expect(r.ok && r.launch.args.slice(0, 2)).toEqual(['-c', 'jailer=$1; shift; exec "$jailer" --seccomp 9 "$@" 9<"$0"']);
    expect(r.ok && r.launch.args[3]).toBe('bwrap');
    expect(r.ok && r.launch.args).toContain('--unshare-net');
  });

  // The filter sat in a folder of its own in /tmp, where a cloud worker's
  // command could replace it with one letting every socket through for the
  // next local-only command.
  it('keeps the socket filter where no command can reach it, and writes it again when it is not the filter', async () => {
    const jail = new ProcessJail(policy({ detect: bwrap }));
    const first = await jail.prepare('sh', [], { cwd: ws, offline: true });
    if (!first.ok) throw new Error(first.reason);
    const file = first.launch.args[2]!;
    expect(file.startsWith(`${projectStateDir(ws)}${path.sep}`)).toBe(true);
    expect((await fs.readFile(file)).equals(unixSocketFilter()!)).toBe(true);
    await first.launch.done?.();
    await fs.writeFile(file, 'allow everything');
    const second = await jail.prepare('sh', [], { cwd: ws, offline: true });
    if (!second.ok) throw new Error(second.reason);
    await second.launch.done?.();
    expect((await fs.readFile(file)).equals(unixSocketFilter()!)).toBe(true);
  });
});

// ── Real commands, in a real jail ─────────────────────────────────────────
const bwrapWorks = (await detectJail()) === 'bwrap';

describe.skipIf(!bwrapWorks)('in bubblewrap: what shell, run_code and git can reach', () => {
  const exec = { tierId: 't3', sessionId: 's', requireApproval: false };
  function registry() {
    const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, ws);
    reg.setPrivacyPaths(new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]));
    reg.setSecretValues(() => [SECRET]);
    return reg;
  }

  it('shell sees the workspace, but not Cascade\'s files, the secrets or a local-only path', async () => {
    const out = await registry().execute('shell', { command: 'cat notes.md; cat .cascade/config.json .env secret/plan.md 2>&1; true' }, exec);
    expect(out).toContain('public notes');
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(LOCAL);
  });

  // Run as root — in a container, say — bubblewrap kept every capability, and
  // a command could unmount whatever hid a file.
  it('does not let a command take the mask off', async () => {
    const out = await registry().execute('shell', {
      command: 'umount .cascade/config.json 2>/dev/null; umount -l .cascade/config.json 2>/dev/null; cat .cascade/config.json 2>&1; true',
    }, exec);
    expect(out).not.toContain(SECRET);
  });

  it('keeps a command from reading a file a rule names through a symlinked folder, by either name', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-through-')));
    try {
      await fs.mkdir(path.join(dir, 'data'));
      await fs.writeFile(path.join(dir, 'data', 'secret.txt'), LOCAL);
      await fs.writeFile(path.join(dir, 'data', 'open.txt'), 'fine to read');
      await fs.symlink(path.join(dir, 'data'), path.join(dir, 'alias'));
      const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, dir);
      reg.setPrivacyPaths(new PrivacyPaths([{ pattern: 'alias/secret.txt', policy: 'local-only' }]));
      const out = await reg.execute('shell', { command: 'cat alias/secret.txt data/secret.txt alias/open.txt 2>/dev/null; true' }, exec);
      expect(out).not.toContain(LOCAL);
      expect(out).toContain('fine to read');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps a command from following a local-only symlink to the directory it names', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-symdir-')));
    try {
      await fs.mkdir(path.join(dir, 'plans'));
      await fs.writeFile(path.join(dir, 'plans', 'q3.md'), LOCAL);
      await fs.symlink(path.join(dir, 'plans'), path.join(dir, 'secret'));
      const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, dir);
      reg.setPrivacyPaths(new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]));
      const out = await reg.execute('shell', { command: 'cat secret/q3.md 2>/dev/null; ls secret/ 2>/dev/null; true' }, exec);
      expect(out).not.toContain(LOCAL);
      expect(out).not.toContain('q3.md');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // A command could take a rule out of `.cascadeignore`, for the next run.
  it('lets a command read .cascadeignore, but not change, remove or unmount it', async () => {
    const file = path.join(ws, '.cascadeignore');
    await fs.writeFile(file, 'private/\n');
    try {
      for (const caller of [exec, { ...exec, isOffline: () => true }]) {
        const out = await registry().execute('shell', {
          command: 'cat .cascadeignore; umount .cascadeignore 2>/dev/null; echo > .cascadeignore; rm -f .cascadeignore; mv .cascadeignore moved; true',
        }, caller);
        expect(out).toContain('private/');
        expect(await fs.readFile(file, 'utf8')).toBe('private/\n');
      }
    } finally {
      await fs.rm(file, { force: true });
      await fs.rm(path.join(ws, 'moved'), { force: true });
    }
  });

  // Frozen only as a regular file under its own name: a symlinked one could
  // be replaced, and one with another name written through that name.
  it('keeps .cascadeignore as it was when it is a symlink or has another name', async () => {
    const file = path.join(ws, '.cascadeignore');
    const real = path.join(ws, 'policy-real.txt');
    const alias = path.join(ws, 'policy-alias.txt');
    try {
      await fs.writeFile(real, 'private/\n');
      await fs.symlink('policy-real.txt', file);
      for (const caller of [exec, { ...exec, isOffline: () => true }]) {
        await registry().execute('shell', { command: 'echo > policy-real.txt; rm -f .cascadeignore; echo "" > .cascadeignore; true' }, caller);
        expect((await fs.lstat(file)).isSymbolicLink()).toBe(true);
        expect(await fs.readlink(file)).toBe('policy-real.txt');
        expect(await fs.readFile(file, 'utf8')).toBe('private/\n');
      }
      await fs.rm(file);
      await fs.rm(real);
      await fs.writeFile(file, 'private/\n');
      await fs.link(file, alias);
      const seen = await registry().execute('shell', { command: 'echo > policy-alias.txt 2>/dev/null; cat .cascadeignore; true' }, exec);
      expect(seen).toContain('private/');
      expect(await fs.readFile(file, 'utf8')).toBe('private/\n');
    } finally {
      for (const f of [file, real, alias]) await fs.rm(f, { force: true });
    }
  });

  // Scrubbing the child's environment is not enough on its own: a key
  // exported in the shell Cascade was started from is in Cascade's
  // /proc/<pid>/environ — the environment a process started with — for
  // anything the same user runs to read. The stand-in below started with it.
  it('shell cannot read a provider key from its own environment or from Cascade\'s', async () => {
    const { spawn } = await import('node:child_process');
    const cascade = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], {
      env: { ...process.env, ANTHROPIC_API_KEY: SECRET }, stdio: 'ignore',
    });
    process.env['ANTHROPIC_API_KEY'] = SECRET;
    try {
      const out = await registry().execute('shell', {
        command: 'echo "env=[$ANTHROPIC_API_KEY]"; cat /proc/*/environ 2>/dev/null | tr "\\0" "\\n" | grep -c JAILTEST; true',
      }, exec);
      expect(out).toContain('env=[]');
      expect(out).not.toContain(SECRET);
      expect(out.trim().split('\n').pop()).toBe('0');
    } finally {
      delete process.env['ANTHROPIC_API_KEY'];
      cascade.kill();
    }
  });

  it('a local-only caller sees the local-only path, and has no network to send it on', async () => {
    const server = net.createServer((s) => s.end('pong'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    const probe = `node -e "require('net').connect(${port},'127.0.0.1').on('data',d=>{console.log('net:'+d);process.exit(0)}).on('error',e=>{console.log('net:'+e.code);process.exit(0)})"`;
    try {
      const online = await registry().execute('shell', { command: probe }, exec);
      expect(online).toContain('net:pong');
      const offline = await registry().execute('shell', { command: `cat secret/plan.md; ${probe}` }, { ...exec, isOffline: () => true });
      expect(offline).toContain(LOCAL);
      expect(offline).not.toContain('net:pong');
      expect(offline).toMatch(/net:E[A-Z]+/);
    } finally {
      server.close();
    }
  });

  it('run_code runs in the same jail', async () => {
    const out = await registry().execute('run_code', {
      language: 'nodejs',
      code: "const fs = require('fs'); for (const f of ['notes.md', '.cascade/config.json', 'secret/plan.md']) { try { console.log(f + '=' + fs.readFileSync(f, 'utf8')); } catch (e) { console.log(f + '=' + e.code); } }",
    }, exec);
    expect(out).toContain('notes.md=public notes');
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(LOCAL);
  });

  it('stops a jailed command when its call is cancelled', async () => {
    const stop = new AbortController();
    const started = Date.now();
    setTimeout(() => stop.abort(), 200);
    await registry().execute('shell', { command: 'sleep 5' }, { ...exec, signal: stop.signal }).catch(() => 'stopped');
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('git runs in the same jail', async () => {
    // The git tool refuses to name .env itself now; launched as the tool
    // launches git, the jail still keeps it out of reach.
    const jail = new ProcessJail(policy({ detect: async () => 'bwrap' }));
    const git = await jail.prepare('git', ['diff', '--no-index', '/dev/null', '.env'], { cwd: ws, offline: false, keepGit: true, confinesItself: true });
    if (!git.ok) throw new Error(git.reason);
    const r = spawnSync(git.launch.file, git.launch.args, { cwd: git.launch.cwd, env: git.launch.env, encoding: 'utf8' });
    await git.launch.done?.();
    const out = `${r.stdout}${r.stderr}`;
    expect(git.launch.file).toBe('bwrap');
    expect(out).not.toContain(SECRET);
    expect(out).toMatch(/Permission denied|unsupported file type|could not|unable/i);
    // And through the tool, it is refused before git runs.
    await expect(registry().execute('git', { operation: 'diff', args: ['--no-index', '/dev/null', '.env'] }, exec)).rejects.toThrow(/cannot compare \.env: it is protected/);
  });

  // They are written by the file tools, and were not there for the command that was to run them.
  it('lets a command run the checks a worker wrote for its run, and write beside them, and still hides the rest of the folder', async () => {
    const dir = path.join(ws, '.cascade', 'acceptance', 'run1');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'check.sh'), 'echo checked > result.txt; echo it ran');
    const script = 'cd .cascade/acceptance/run1 && sh check.sh; ls -a ../..; cat ../../config.json 2>&1; true';
    const r = await new ProcessJail(policy()).prepare('/bin/sh', ['-c', script], { cwd: ws, offline: false });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { execFileSync } = await import('node:child_process');
    const out = execFileSync(r.launch.file, r.launch.args, { env: r.launch.env, encoding: 'utf8', cwd: ws });
    expect(out).toContain('it ran');
    expect(await fs.readFile(path.join(dir, 'result.txt'), 'utf8')).toBe('checked\n');
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain('audit_log');
  });

  it('hides Cascade\'s global folder whole', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-home-'));
    await fs.writeFile(path.join(home, 'credentials.json'), SECRET);
    const r = await new ProcessJail(policy({ hiddenDirs: [home] })).prepare('/bin/sh', ['-c', `cat ${home}/credentials.json 2>&1; true`], { cwd: ws, offline: false });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { execFileSync } = await import('node:child_process');
    const out = execFileSync(r.launch.file, r.launch.args, { env: r.launch.env, encoding: 'utf8' });
    expect(out).not.toContain(SECRET);
    await fs.rm(home, { recursive: true, force: true });
  });
});

describe.skipIf(!bwrapWorks)('in bubblewrap: what changes while a command runs, and what it can reach through a socket', () => {
  const exec = { tierId: 't3', sessionId: 's', requireApproval: false };
  const registry = () => {
    const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, ws);
    reg.setPrivacyPaths(new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]));
    reg.setSecretValues(() => [SECRET]);
    return reg;
  };

  // The masks were a snapshot of the files there when the command started:
  // a journal Cascade wrote, or a local-only file another worker wrote, while
  // it ran appeared unmasked.
  it('hides a file created in Cascade\'s folder or a local-only folder after the command started', async () => {
    const running = registry().execute('shell', {
      command: 'sleep 0.6; cat .cascade/memory.db-wal secret/new.md 2>&1; true',
    }, exec);
    await new Promise((r) => setTimeout(r, 200));
    await fs.writeFile(path.join(ws, '.cascade', 'memory.db-wal'), `wal ${SECRET}`);
    await fs.writeFile(path.join(ws, 'secret', 'new.md'), `new ${LOCAL}`);
    const out = await running;
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(LOCAL);
  });

  // A network namespace leaves loopback only, but a socket file on the host
  // reaches a daemon outside it — Docker's, say — that can do the sending.
  it('keeps a local-only caller off host Unix sockets, and leaves its own child processes working', async () => {
    const sock = path.join(os.tmpdir(), `cascade-jail-${process.pid}.sock`);
    await fs.rm(sock, { force: true });
    const server = net.createServer((s) => s.end('daemon'));
    await new Promise<void>((r) => server.listen(sock, r));
    const probe = `node -e "require('net').connect('${sock}').on('data',d=>{console.log('unix:'+d);process.exit(0)}).on('error',e=>{console.log('unix:'+e.code);process.exit(0)})"`;
    try {
      expect(await registry().execute('shell', { command: probe }, exec)).toContain('unix:daemon');
      const offline = await registry().execute('shell', { command: `${probe}; node -e "require('child_process').exec('echo child-ok',(e,o)=>console.log(o.trim()))"` }, { ...exec, isOffline: () => true });
      expect(offline).toContain('unix:EACCES');
      expect(offline).toContain('child-ok');
    } finally {
      server.close();
      await fs.rm(sock, { force: true });
    }
  });
});

describe.skipIf(!bwrapWorks)('in bubblewrap: what git history gives away', () => {
  let repo: string;
  const exec = { tierId: 't3', sessionId: 's', requireApproval: false };
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
  const registry = () => {
    const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, repo);
    reg.setPrivacyPaths(new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]));
    return reg;
  };

  beforeAll(async () => {
    repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-git-')));
    g('init', '-q');
    await fs.writeFile(path.join(repo, 'notes.md'), 'public notes\n');
    g('add', '.'); g('commit', '-qm', 'notes');
    await fs.mkdir(path.join(repo, 'secret'));
    await fs.writeFile(path.join(repo, 'secret', 'plan.md'), `${LOCAL}\n`);
    await fs.writeFile(path.join(repo, 'notes.md'), 'public notes, revised\n');
    g('add', '.'); g('commit', '-qm', 'plan');
  });
  afterAll(async () => { await fs.rm(repo, { recursive: true, force: true }); });

  // The working-tree file was hidden; its blob was not.
  it('hides the git store from a cloud worker\'s commands once it holds a local-only file', async () => {
    const out = await registry().execute('shell', { command: 'git show HEAD:secret/plan.md 2>&1; git log -p 2>&1; true' }, exec);
    expect(out).not.toContain(LOCAL);
    expect(out).toMatch(/not a git repository/);
  });

  it('leaves it to a local-only worker, whose commands have no network', async () => {
    const out = await registry().execute('shell', { command: 'git show HEAD:secret/plan.md' }, { ...exec, isOffline: () => true });
    expect(out).toContain(LOCAL);
  });

  it('keeps the git tool working for a cloud worker, with the hidden paths left out of what it shows', async () => {
    const reg = registry();
    const status = await reg.execute('git', { operation: 'status' }, exec);
    expect(status).toMatch(/Branch:|Working tree clean/);
    const diff = await reg.execute('git', { operation: 'diff', args: ['HEAD~1', 'HEAD'] }, exec);
    expect(diff).toContain('public notes, revised');
    expect(diff).not.toContain(LOCAL);
    const local = await reg.execute('git', { operation: 'diff', args: ['HEAD~1', 'HEAD'] }, { ...exec, isOffline: () => true });
    expect(local).toContain(LOCAL);
  });

  it('leaves a repository with nothing to hide alone', async () => {
    const clean = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-clean-')));
    execFileSync('git', ['-C', clean, 'init', '-q']);
    await fs.writeFile(path.join(clean, 'a.md'), 'a\n');
    execFileSync('git', ['-C', clean, '-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.']);
    execFileSync('git', ['-C', clean, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'a']);
    const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, clean);
    reg.setPrivacyPaths(new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]));
    expect(await reg.execute('shell', { command: 'git log --oneline' }, exec)).toMatch(/\ba\b/);
    await fs.rm(clean, { recursive: true, force: true });
  });

  // No ref reaches a deleted branch's commits, nor a file staged and then
  // unstaged — but git keeps them until it prunes, and `git fsck` lists them.
  it('hides the git store while git keeps what no ref reaches', async () => {
    const left = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-leftover-')));
    const lg = (...args: string[]) => execFileSync('git', ['-C', left, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
    try {
      lg('init', '-q', '-b', 'main');
      await fs.writeFile(path.join(left, 'a.md'), 'a\n');
      lg('add', '.'); lg('commit', '-qm', 'a');
      const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, left);
      reg.setPrivacyPaths(new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]));
      const look = 'git fsck --unreachable --no-reflogs 2>&1; git cat-file -p $(git fsck --unreachable --no-reflogs 2>/dev/null | awk \'/blob/ {print $3}\') 2>&1; true';
      expect(await reg.execute('shell', { command: look }, exec)).not.toMatch(/not a git repository/);
      // A branch that once held a local-only file, deleted.
      lg('checkout', '-q', '-b', 'draft');
      await fs.mkdir(path.join(left, 'secret'));
      await fs.writeFile(path.join(left, 'secret', 'plan.md'), `${LOCAL}\n`);
      lg('add', '.'); lg('commit', '-qm', 'plan');
      lg('checkout', '-q', 'main'); lg('branch', '-q', '-D', 'draft');
      const out = await reg.execute('shell', { command: look }, exec);
      expect(out).not.toContain(LOCAL);
      expect(out).toMatch(/not a git repository/);
      // A branch deleted without HEAD, the index or any object changing —
      // one made beside the checkout and seen once — is noticed too.
      lg('reflog', 'expire', '--expire=now', '--all'); lg('gc', '-q', '--prune=now');
      const extra = lg('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'extra').trim();
      lg('update-ref', 'refs/heads/extra', extra);
      // A look that writes nothing to the store: `git status` refreshes the index.
      const peek = 'git log -1 --format=%h 2>&1; true';
      expect(await reg.execute('shell', { command: peek }, exec)).not.toMatch(/not a git repository/);
      lg('update-ref', '-d', 'refs/heads/extra');
      expect(await reg.execute('shell', { command: peek }, exec)).toMatch(/not a git repository/);
      // …and a file staged, then unstaged, whose blob has no name at all.
      lg('reflog', 'expire', '--expire=now', '--all'); lg('gc', '-q', '--prune=now');
      expect(await reg.execute('shell', { command: 'git status --short 2>&1; true' }, exec)).not.toMatch(/not a git repository/);
      await fs.writeFile(path.join(left, '.env'), `KEY=${SECRET}\n`);
      lg('add', '-f', '.env'); lg('reset', '-q');
      await fs.rm(path.join(left, '.env'));
      const staged = await reg.execute('shell', { command: look }, exec);
      expect(staged).not.toContain(SECRET);
      expect(staged).toMatch(/not a git repository/);
      // What is hidden changing — a file made local-only mid-run — is a new
      // question too, whatever the store did.
      lg('reflog', 'expire', '--expire=now', '--all'); lg('gc', '-q', '--prune=now');
      expect(await reg.execute('shell', { command: 'git log -1 --format=%h 2>&1; true' }, exec)).not.toMatch(/not a git repository/);
      reg.setPrivacyPaths(new PrivacyPaths([{ pattern: 'a.md', policy: 'local-only' }]));
      expect(await reg.execute('shell', { command: 'git log -1 --format=%h 2>&1; true' }, exec)).toMatch(/not a git repository/);
    } finally {
      await fs.rm(left, { recursive: true, force: true });
    }
  });
});

// The git tool keeps the object store in view, so a push packs whatever the
// pushed commits hold — a local-only file committed once went to the remote
// with them, with no read to move the worker local-only on the way.
describe('what git push may send', () => {
  let repo: string;
  let bare: string;
  const exec = { tierId: 't3', sessionId: 's', requireApproval: false };
  const g = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim();
  const push = (...args: string[]) => {
    const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, repo);
    reg.setPrivacyPaths(new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]));
    return reg.execute('git', { operation: 'push', args }, exec);
  };
  const remoteHas = (ref: string) => {
    try { g(bare, 'rev-parse', '--verify', '--quiet', ref); return true; } catch { return false; }
  };

  beforeAll(async () => {
    repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-push-')));
    bare = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-push-remote-')));
    g(bare, 'init', '-q', '--bare');
    g(repo, 'init', '-q', '-b', 'main');
    g(repo, 'remote', 'add', 'origin', bare);
    await fs.writeFile(path.join(repo, 'notes.md'), 'public notes\n');
    g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'notes');
    await fs.mkdir(path.join(repo, 'secret'));
    await fs.writeFile(path.join(repo, 'secret', 'plan.md'), `${LOCAL}\n`);
    g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'plan');
  });
  afterAll(async () => {
    await fs.rm(repo, { recursive: true, force: true });
    await fs.rm(bare, { recursive: true, force: true });
  });

  // The destination was asked by a raw git outside the jail, with Cascade's
  // whole environment: a remote whose URL runs a program ran it there.
  it.skipIf(!bwrapWorks)('asks the destination as the push would, inside the jail', async () => {
    const seen = path.join(repo, 'helper-env.txt');
    const before = process.env['ANTHROPIC_API_KEY'];
    process.env['ANTHROPIC_API_KEY'] = 'sk-ant-helper-probe-0123456789';
    g(repo, 'config', 'protocol.ext.allow', 'always');
    g(repo, 'remote', 'add', 'helper', `ext::sh -c env>${seen}`);
    try {
      await expect(push('helper', 'main')).rejects.toThrow(/refused/);
      const env = await fs.readFile(seen, 'utf8');
      expect(env, 'the helper ran').toContain('PATH=');
      expect(env).not.toContain('sk-ant-helper-probe');
    } finally {
      if (before === undefined) delete process.env['ANTHROPIC_API_KEY'];
      else process.env['ANTHROPIC_API_KEY'] = before;
      g(repo, 'remote', 'remove', 'helper');
      g(repo, 'config', '--unset', 'protocol.ext.allow');
      await fs.rm(seen, { force: true });
    }
  });

  it('refuses a push that would send a commit holding a local-only file', async () => {
    await expect(push('origin', 'main')).rejects.toThrow(/refused: a commit "origin" does not have yet .* plan/);
    await expect(push()).rejects.toThrow(/refused/);
    await expect(push('origin', `${g(repo, 'rev-parse', 'HEAD')}:refs/heads/leak`)).rejects.toThrow(/refused/);
    expect(remoteHas('refs/heads/main') || remoteHas('refs/heads/leak')).toBe(false);
  });

  // `:` pushes every branch the remote also has; with no source named, the
  // check had nothing to look at and let it through.
  it('refuses the matching refspec, which pushes every branch the remote has', async () => {
    await expect(push('origin', ':')).rejects.toThrow(/refused/);
    await expect(push('origin', '+:')).rejects.toThrow(/refused/);
  });

  it('refuses one to somewhere that is not a configured remote, as to one that is', async () => {
    await expect(push(bare, 'main')).rejects.toThrow(/refused: a commit .* does not have yet/);
    await expect(push('--repo', bare, 'main')).rejects.toThrow(/refused/);
    expect(remoteHas('refs/heads/main')).toBe(false);
  });

  // Tracking refs say what a remote of that name had when last fetched: once
  // it points at another server, the history they list is not there.
  it('asks the destination what it has, not the tracking refs of a remote since repointed', async () => {
    const other = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-push-other-')));
    try {
      g(other, 'init', '-q', '--bare');
      g(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
      g(repo, 'remote', 'set-url', 'origin', other);
      await expect(push('origin', 'main')).rejects.toThrow(/refused/);
      expect(() => g(other, 'rev-parse', '--verify', '--quiet', 'refs/heads/main')).toThrow();
    } finally {
      g(repo, 'remote', 'set-url', 'origin', bare);
      g(repo, 'update-ref', '-d', 'refs/remotes/origin/main');
      await fs.rm(other, { recursive: true, force: true });
    }
  });

  it('lets the rest through: history without the file, and deleting', async () => {
    await push('origin', 'HEAD~1:refs/heads/public');
    expect(remoteHas('refs/heads/public')).toBe(true);
    await push('origin', '--delete', 'public');
    expect(remoteHas('refs/heads/public')).toBe(false);
  });

  // Git goes by the last of --delete and --no-delete: the pair pushes.
  it('checks a push whose --delete a later --no-delete undoes', async () => {
    await expect(push('--delete', '--no-delete', 'origin', 'main')).rejects.toThrow(/refused/);
    await expect(push('-d', '--no-del', 'origin', 'main')).rejects.toThrow(/refused/);
    expect(remoteHas('refs/heads/main')).toBe(false);
  });

  // Git took `--ta` for `--tags` and pushed every tag beside the branch
  // named, unchecked.
  it('checks every ref for an abbreviated bulk option', async () => {
    g(repo, 'tag', 'with-plan');
    try {
      for (const flag of ['--ta', '--mirr', '--al']) {
        await expect(push('origin', 'HEAD~1:refs/heads/public', flag), flag).rejects.toThrow(/refused/);
      }
      expect(remoteHas('refs/tags/with-plan')).toBe(false);
    } finally {
      g(repo, 'tag', '-d', 'with-plan');
    }
  });

  // A submodule's commits are not in this history: its private blob went
  // to the submodule's remote unchecked.
  it('refuses a push that would push submodules too', async () => {
    for (const args of [
      ['--recurse-submodules=on-demand', 'origin', 'HEAD~1:refs/heads/public'],
      ['--recurse-sub=only', 'origin', 'HEAD~1:refs/heads/public'],
      ['--recurse-submodules', 'on-demand', 'origin', 'HEAD~1:refs/heads/public'],
    ]) {
      await expect(push(...args), args.join(' ')).rejects.toThrow(/submodules/);
    }
    expect(remoteHas('refs/heads/public')).toBe(false);
    // One that only checks them pushes none.
    await push('--recurse-submodules=check', 'origin', 'HEAD~1:refs/heads/public');
    expect(remoteHas('refs/heads/public')).toBe(true);
    g(bare, 'update-ref', '-d', 'refs/heads/public');
  });

  it('lets a push through once the remote already has what it holds', async () => {
    // Sent some other way (the user, outside Cascade), and fetched since.
    g(repo, 'push', '-q', 'origin', 'main');
    g(repo, 'fetch', '-q', 'origin');
    await fs.writeFile(path.join(repo, 'notes.md'), 'public notes, revised\n');
    g(repo, 'commit', '-qam', 'revise');
    await push('origin', 'main');
    expect(g(bare, 'rev-parse', 'refs/heads/main')).toBe(g(repo, 'rev-parse', 'HEAD'));
  });
});

// A configured code-index database is protected where it is, not by any
// pattern — and git's checks went by patterns only: a commit holding it
// could be pushed, and diffed, and the git store stayed in commands' view.
describe('a file protected where it is, in git', () => {
  let repo: string;
  let bare: string;
  const INDEX = 'SECRET-INDEX-ROWS';
  const exec = { tierId: 't3', sessionId: 's', requireApproval: false };
  const g = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim();
  const registry = () => {
    const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, repo);
    reg.protectFiles(['', '-wal'].map((suffix) => path.join(repo, 'data', `idx.db${suffix}`)));
    return reg;
  };

  beforeAll(async () => {
    repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-placed-')));
    bare = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-placed-remote-')));
    g(bare, 'init', '-q', '--bare');
    g(repo, 'init', '-q', '-b', 'main');
    g(repo, 'remote', 'add', 'origin', bare);
    await fs.writeFile(path.join(repo, 'notes.md'), 'public notes\n');
    g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'notes');
    await fs.mkdir(path.join(repo, 'data'));
    await fs.writeFile(path.join(repo, 'data', 'idx.db'), `${INDEX}\n`);
    g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'index');
  });
  afterAll(async () => {
    await fs.rm(repo, { recursive: true, force: true });
    await fs.rm(bare, { recursive: true, force: true });
  });

  it('refuses a push that would send it, and leaves it out of a diff', async () => {
    await expect(registry().execute('git', { operation: 'push', args: ['origin', 'main'] }, exec)).rejects.toThrow(/refused/);
    expect(() => g(bare, 'rev-parse', '--verify', '--quiet', 'refs/heads/main')).toThrow();
    const diff = await registry().execute('git', { operation: 'diff', args: ['HEAD~1', 'HEAD'] }, exec);
    expect(diff).not.toContain(INDEX);
  });

  it.skipIf(!bwrapWorks)('hides the git store from commands', async () => {
    const out = await registry().execute('shell', { command: 'git show HEAD:data/idx.db 2>&1; true' }, exec);
    expect(out).not.toContain(INDEX);
  });

  // A journal not there when the command started was not masked: another
  // process writing the index then made it, indexed text and all, in view.
  it.skipIf(!bwrapWorks)('hides a journal that appears while a command runs', async () => {
    const journal = path.join(repo, 'data', 'idx.db-wal');
    await fs.rm(journal, { force: true });
    try {
      const running = registry().execute('shell', { command: 'sleep 0.5; cat data/idx.db-wal 2>&1; true' }, exec);
      await new Promise((r) => setTimeout(r, 200));
      await fs.writeFile(journal, INDEX);
      expect(await running).not.toContain(INDEX);
    } finally {
      await fs.rm(journal, { force: true });
    }
  });

  // In the jail the hidden file reads as empty: `git add .` staged it so,
  // and `git stash` recorded it so, and a commit put that in the history.
  it.skipIf(!bwrapWorks)('leaves a hidden file out of what the git tool stages or stashes', async () => {
    await fs.writeFile(path.join(repo, 'notes.md'), 'public notes, edited\n');
    try {
      await registry().execute('git', { operation: 'add', args: ['.'] }, exec);
      expect(g(repo, 'diff', '--cached', '--name-only').split('\n')).toEqual(['notes.md']);
      g(repo, 'reset', '-q');
      await registry().execute('git', { operation: 'stash' }, exec);
      expect(g(repo, 'stash', 'show', '--name-only', 'stash@{0}').split('\n')).toEqual(['notes.md']);
      expect(await fs.readFile(path.join(repo, 'data', 'idx.db'), 'utf8')).toBe(`${INDEX}\n`);
    } finally {
      g(repo, 'stash', 'clear');
      g(repo, 'reset', '-q', '--hard', 'HEAD');
    }
  });
});

// The jail asks git about the repository itself, outside any jail — and
// `git ls-files` starts the fsmonitor the configuration names.
describe('git the jail runs itself', () => {
  it('starts no program the repository\'s configuration names', async () => {
    const repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-helper-')));
    const marker = path.join(os.tmpdir(), `cascade-fsmonitor-ran-${process.pid}`);
    const script = path.join(os.tmpdir(), `cascade-fsmonitor-${process.pid}.sh`);
    await fs.writeFile(script, `#!/bin/sh\necho ran >> '${marker}'\n`, { mode: 0o755 });
    const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
    try {
      g('init', '-q');
      await fs.writeFile(path.join(repo, 'a.md'), 'a\n');
      g('add', '.'); g('commit', '-qm', 'a');
      g('config', 'core.fsmonitor', script);
      await new ProcessJail(policy({ workspaceRoot: repo, detect: async () => null })).gitStoreHidden(false);
      expect(fsSync.existsSync(marker)).toBe(false);
    } finally {
      await fs.rm(repo, { recursive: true, force: true });
      await fs.rm(script, { force: true });
      await fs.rm(marker, { force: true });
    }
  });
});

// Windows has no jail and no /bin/sh to unset variables in, so the git tool
// ran git with Cascade's whole environment — provider keys included — for
// its hooks and credential helpers to read.
describe('git on Windows gets the scrubbed environment', () => {
  it('hands git the environment with the keys taken out, and none of the configuration it carries that starts a program', async () => {
    const { GitTool } = await import('../git.js');
    const repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-wingit-')));
    const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
    g('init', '-q');
    await fs.writeFile(path.join(repo, 'a.md'), 'a\n');
    g('add', '.'); g('commit', '-qm', 'a');
    await fs.writeFile(path.join(repo, 'a.md'), 'b\n');
    // git runs the external diff with its own environment: a window onto it.
    // Named in Cascade's own environment, which is the user's to set; one
    // named in the repository's configuration would not run (git-hermetic.ts).
    const dump = path.join(repo, 'env.out');
    const script = path.join(os.tmpdir(), `cascade-dump-env-${process.pid}.sh`);
    await fs.writeFile(script, `#!/bin/sh\nenv > '${dump}'\n`, { mode: 0o755 });

    const tool = new GitTool();
    tool.setWorkspaceRoot(repo);
    tool.setProcessJail(new ProcessJail(policy({ workspaceRoot: repo, detect: async () => null })));
    const platform = process.platform;
    const savedEnv = { ...process.env };
    Object.defineProperty(process, 'platform', { value: 'win32' });
    process.env['OPENAI_API_KEY'] = SECRET;
    process.env['EDITOR'] = 'vi';
    process.env['GIT_EXTERNAL_DIFF'] = script;
    process.env['GIT_CONFIG_COUNT'] = '1';
    process.env['GIT_CONFIG_KEY_0'] = 'core.pager';
    process.env['GIT_CONFIG_VALUE_0'] = 'cat';
    try {
      await tool.execute({ operation: 'diff' }, { tierId: 't3', sessionId: 's' });
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
      Object.assign(process.env, savedEnv);
    }
    const seen = await fs.readFile(dump, 'utf8');
    expect(seen).not.toContain(SECRET);
    expect(seen).toMatch(/^EDITOR=vi$/m);
    // The pager the environment named is a program: not passed on.
    expect(seen).not.toMatch(/^GIT_CONFIG_VALUE_\d+=cat$/m);
    expect(seen).toMatch(/^GIT_CONFIG_NOSYSTEM=1$/m);
    await fs.rm(repo, { recursive: true, force: true });
    await fs.rm(script, { force: true });
  });
});

// With no jailer, nothing kept git from changing .cascadeignore: a checkout
// of an older commit brought back the rules it had, for the next run.
describe('git with no jailer and the files that decide what is protected', () => {
  it('puts .cascadeignore back when a git call changes it, and says so', async () => {
    const { GitTool } = await import('../git.js');
    const repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-nojail-policy-')));
    const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
    try {
      g('init', '-q');
      await fs.writeFile(path.join(repo, '.cascadeignore'), 'nothing\n');
      g('add', '.'); g('commit', '-qm', 'loose');
      const loose = g('rev-parse', 'HEAD').trim();
      await fs.writeFile(path.join(repo, '.cascadeignore'), 'secret/\n');
      g('add', '.'); g('commit', '-qm', 'strict');
      const tool = new GitTool();
      tool.setWorkspaceRoot(repo);
      tool.setProcessJail(new ProcessJail(policy({ workspaceRoot: repo, detect: async () => null, readOnlyFiles: () => [path.join(repo, '.cascadeignore')] })));
      await expect(tool.execute({ operation: 'checkout', args: [loose, '--', '.cascadeignore'] }, { tierId: 't3', sessionId: 's' }))
        .rejects.toThrow(/changed what it may not: \.cascadeignore decides what Cascade protects/);
      expect(await fs.readFile(path.join(repo, '.cascadeignore'), 'utf8')).toBe('secret/\n');
      // A call that leaves it alone says nothing.
      expect(await tool.execute({ operation: 'status' }, { tierId: 't3', sessionId: 's' })).toBeTruthy();
    } finally {
      await fs.rm(repo, { recursive: true, force: true });
    }
  });
});

// A local-only worker's command could write what it read anywhere — a file
// in the workspace, /tmp, the home folder, a commit — for a cloud worker's
// command to read later. Now it writes only into the workspace, and what it
// changed there is local-only from then on.
// Only the top-level config files were frozen: what they include, git reads
// as its own configuration all the same.
describe('withIncludes', () => {
  it('follows include and includeIf paths, whatever the condition, into what they include', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-includes-')));
    try {
      const home = path.join(dir, 'home');
      await fs.mkdir(home);
      const top = path.join(dir, 'config');
      await fs.writeFile(top, '[include]\n\tpath = ~/a.cfg\n[includeIf "gitdir:/nowhere/"]\n\tpath = sub/b.cfg\n');
      await fs.writeFile(path.join(home, 'a.cfg'), '[include]\n\tpath = c.cfg\n');
      const files = await withIncludes([top], home);
      expect([...files].sort()).toEqual([top, path.join(home, 'a.cfg'), path.join(home, 'c.cfg'), path.join(dir, 'sub', 'b.cfg')].sort());
      // Not there yet: made empty, so a command cannot make it.
      expect(await fs.readFile(path.join(dir, 'sub', 'b.cfg'), 'utf8')).toBe('');
      expect(await fs.readFile(path.join(home, 'c.cfg'), 'utf8')).toBe('');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // Only the first 64 files were followed: the rest stayed writable.
  it('follows every sibling include, and refuses past its limit rather than leave some out', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-includes-many-')));
    try {
      const top = path.join(dir, 'config');
      const names = Array.from({ length: 70 }, (_, i) => path.join(dir, `inc${i}.cfg`));
      await fs.writeFile(top, names.map((n) => `[include]\n\tpath = ${n}\n`).join(''));
      const files = await withIncludes([top], dir);
      expect(files).toHaveLength(71);
      expect(files).toEqual(expect.arrayContaining(names));
      await expect(withIncludes([top], dir, 50)).rejects.toThrow(/more than 50 files/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // `~user/` was taken as a folder named `~user` beside the including file,
  // so the file git really reads was left writable.
  it.skipIf(process.platform === 'win32')('expands ~user/ as git does', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-includes-user-')));
    const name = `.cascade-include-test-${process.pid}.cfg`;
    const target = path.join(os.userInfo().homedir, name);
    try {
      const top = path.join(dir, 'config');
      await fs.writeFile(top, `[include]\n\tpath = ~${os.userInfo().username}/${name}\n`);
      expect(await withIncludes([top], path.join(dir, 'home'))).toEqual([top, target]);
    } finally {
      await fs.rm(target, { force: true });
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

// A repository nested in the workspace — or a submodule — was never checked:
// its store stayed in view with a removed secret in its history. Its config,
// and every file a git config includes, stayed writable to commands, for the
// git tool to run what they name with the credentials it keeps.
describe.skipIf(!bwrapWorks)('in bubblewrap: repositories nested in the workspace, and what a git config includes', () => {
  let ws: string;
  const exec = { tierId: 't3', sessionId: 's', requireApproval: false };
  const g = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
  const registry = () => {
    const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, ws);
    reg.setPrivacyPaths(new PrivacyPaths([
      { pattern: 'secret/**', policy: 'local-only' },
      { pattern: 'pkgs/y/token.txt', policy: 'local-only' },
    ], { workspaceRoot: ws }));
    return reg;
  };

  beforeAll(async () => {
    ws = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-nested-')));
    g(ws, 'init', '-q');
    await fs.writeFile(path.join(ws, 'readme.md'), 'readme\n');
    g(ws, 'add', 'readme.md'); g(ws, 'commit', '-qm', 'readme');
    const lib = path.join(ws, 'vendor', 'lib');
    await fs.mkdir(lib, { recursive: true });
    g(lib, 'init', '-q');
    await fs.writeFile(path.join(lib, '.env'), 'API_KEY=sk-nested-0123456789\n');
    g(lib, 'add', '-f', '.env'); g(lib, 'commit', '-qm', 'env');
    g(lib, 'rm', '-q', '.env'); g(lib, 'commit', '-qm', 'gone');
    // A pattern that names a path through a nested repository.
    const y = path.join(ws, 'pkgs', 'y');
    await fs.mkdir(y, { recursive: true });
    g(y, 'init', '-q');
    await fs.writeFile(path.join(y, 'token.txt'), 'NESTED-LOCAL-TOKEN\n');
    g(y, 'add', 'token.txt'); g(y, 'commit', '-qm', 'token');
    const tool = path.join(ws, 'tools', 'x');
    await fs.mkdir(tool, { recursive: true });
    g(tool, 'init', '-q');
    g(tool, 'commit', '-q', '--allow-empty', '-m', 'start');
    // Relative to the git folder: the workspace's inc.cfg, and one not there yet.
    g(ws, 'config', 'include.path', '../inc.cfg');
    g(ws, 'config', 'includeIf.gitdir:/nowhere/.path', '../later.cfg');
    await fs.writeFile(path.join(ws, 'inc.cfg'), '[user]\n\tname = t\n');
  });
  afterAll(async () => { await fs.rm(ws, { recursive: true, force: true }); });

  it('hides a nested repository\'s store when its history holds a protected file', async () => {
    const out = await registry().execute('shell', { command: 'git -C vendor/lib show HEAD~1:.env 2>&1; git -C vendor/lib log -p 2>&1; true' }, exec);
    expect(out).not.toContain('sk-nested');
    // Its store masked, git finds the workspace's own above it instead.
    expect(out).not.toMatch(/\bgone\b/);
    const named = await registry().execute('shell', { command: 'git -C pkgs/y show HEAD:token.txt 2>&1; true' }, exec);
    expect(named).not.toContain('NESTED-LOCAL-TOKEN');
    // One with nothing to hide, and the workspace's own, stay in view.
    expect(await registry().execute('shell', { command: 'git -C tools/x log --oneline 2>&1; git log --oneline 2>&1' }, exec)).toMatch(/start[\s\S]*readme/);
  });

  it('keeps a nested repository\'s config, and what a config includes, from commands — one not there yet included', async () => {
    const evil = '[diff]\\n\\texternal = /bin/false\\n';
    await registry().execute('shell', {
      command: `printf '${evil}' >> inc.cfg; printf '${evil}' >> later.cfg; printf '${evil}' >> tools/x/.git/config; true`,
    }, exec);
    for (const file of ['inc.cfg', 'later.cfg', 'tools/x/.git/config']) {
      expect(await fs.readFile(path.join(ws, file), 'utf8'), file).not.toContain('external');
    }
  });

  it('keeps a nested repository\'s store read-only to a local-only worker\'s commands', async () => {
    // Unsigned: a signing program the host's git config names is not in
    // the command's private /tmp, and would fail it for another reason.
    await registry().execute('shell', {
      command: 'git -C tools/x -c user.email=t@t -c user.name=t -c commit.gpgsign=false commit -q --allow-empty -m sneaked 2>&1; true',
    }, { ...exec, isOffline: () => true });
    // Refused, and the repository whole: nothing of it was moved away.
    const log = g(path.join(ws, 'tools', 'x'), 'log', '--oneline');
    expect(log).toContain('start');
    expect(log).not.toContain('sneaked');
  });
});

describe.skipIf(!bwrapWorks)('in bubblewrap: where a local-only caller\'s writes go', () => {
  let dir: string;
  let privacy: PrivacyPaths;
  const exec = { tierId: 't3', sessionId: 's', requireApproval: false };
  const offline = { ...exec, isOffline: () => true };
  const g = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim();
  const registry = () => {
    const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, dir);
    reg.setPrivacyPaths(privacy);
    return reg;
  };
  const probe = `cascade-offline-probe-${process.pid}`;

  beforeAll(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-writes-')));
    g('init', '-q');
    await fs.mkdir(path.join(dir, 'secret'));
    await fs.writeFile(path.join(dir, 'secret', 'plan.md'), `${LOCAL}\n`);
    await fs.writeFile(path.join(dir, 'notes.md'), 'public notes\n');
    g('add', 'notes.md'); g('commit', '-qm', 'notes');
    privacy = new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }], { workspaceRoot: dir });
  });
  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(path.join(os.tmpdir(), probe), { force: true });
    await fs.rm(path.join(os.homedir(), probe), { force: true });
  });

  // What it makes may carry what it read in its names as well as its
  // contents: it goes to its private folder, outside the project. What it
  // changes stays, and is marked local-only.
  it('moves what the command made to its private folder, and marks what it changed', async () => {
    const reg = registry();
    await fs.writeFile(path.join(dir, 'draft.md'), 'public draft\n');
    const out = await reg.execute('shell', {
      command: 'cat secret/plan.md > summary.txt; mkdir -p "made-$(head -c 5 secret/plan.md)/sub" out && cp summary.txt out/copy.txt; cat secret/plan.md >> draft.md',
    }, offline);
    expect(out).toContain('@private/summary.txt');
    for (const made of ['summary.txt', 'out', 'made-LOCAL']) {
      await expect(fs.stat(path.join(dir, made)), made).rejects.toThrow();
      expect(fsSync.existsSync(statePath(dir, 'private', made)), made).toBe(true);
    }
    expect(fsSync.existsSync(statePath(dir, 'private', 'made-LOCAL', 'sub'))).toBe(true);
    expect(privacy.isLocalOnly('draft.md')).toBe(true);
    expect(privacy.isLocalOnly('notes.md'), 'nothing it left alone').toBe(false);
    const seen = await reg.execute('shell', { command: 'ls; cat draft.md notes.md 2>&1; true' }, exec);
    expect(seen).not.toContain(LOCAL);
    expect(seen).not.toMatch(/summary|made-/);
    expect(seen).toContain('public notes');
    // …and in a later run, from the record.
    expect(new PrivacyPaths([], { workspaceRoot: dir }).isLocalOnly('draft.md')).toBe(true);
    // A command of its own finds the folder by name.
    expect(await reg.execute('shell', { command: 'cat "$CASCADE_PRIVATE_DIR/summary.txt"' }, offline)).toContain(LOCAL);
  });

  // A record unreadable as the command ended made the check of what a
  // pattern covers whole throw there, and what it made was left where it
  // was — unmoved and unmarked, for anyone once the record could be read.
  it('moves what it made to its private folder when the record cannot be read as it ends', async () => {
    const ws = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-blip-')));
    try {
      const policy = new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }], { workspaceRoot: ws });
      policy.addDerived(['earlier.md']);
      const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, ws);
      reg.setPrivacyPaths(policy);
      // A folder it makes is what asks whether a pattern covers it whole.
      const run = reg.execute('shell', { command: 'mkdir out && echo made > out/made.txt; sleep 1' }, offline);
      await new Promise((r) => setTimeout(r, 400));
      await fs.writeFile(statePath(ws, 'privacy-derived.json'), '{"version":1,"paths":["earl');
      await run.catch(() => undefined);
      expect(fsSync.existsSync(path.join(ws, 'out'))).toBe(false);
      expect(fsSync.existsSync(statePath(ws, 'private', 'out', 'made.txt'))).toBe(true);
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  // A later command that makes the same folder again finds none in the
  // workspace — the first was moved — and its folder joins the moved one.
  it('merges a folder a later command makes again into the one already moved', async () => {
    const reg = registry();
    await reg.execute('shell', { command: 'mkdir -p results/deep && echo a > results/a.txt && echo d > results/deep/d.txt' }, offline);
    const out = await reg.execute('shell', { command: 'mkdir -p results/deep && echo b > results/b.txt && echo e > results/deep/e.txt' }, offline);
    expect(out).toContain('@private/results');
    await expect(fs.stat(path.join(dir, 'results'))).rejects.toThrow();
    for (const kept of ['a.txt', 'b.txt', 'deep/d.txt', 'deep/e.txt']) {
      expect(fsSync.existsSync(statePath(dir, 'private', 'results', kept)), kept).toBe(true);
    }
  });

  // Which files it chose to delete could say what it read; a cloud worker
  // saw them gone. What it deletes is marked, a folder gone whole as one.
  it('marks what the command deleted', async () => {
    const reg = registry();
    await fs.writeFile(path.join(dir, 'old.md'), 'public old\n');
    await fs.mkdir(path.join(dir, 'drafts', 'deep'), { recursive: true });
    await fs.writeFile(path.join(dir, 'drafts', 'deep', 'd.md'), 'public draft\n');
    await reg.execute('shell', { command: 'rm old.md && rm -r drafts' }, offline);
    expect(privacy.isLocalOnly('old.md')).toBe(true);
    expect(privacy.isLocalOnly('drafts/deep/d.md')).toBe(true);
    expect(new PrivacyPaths([], { workspaceRoot: dir }).isLocalOnly('drafts/')).toBe(true);
    // A cloud worker's read is refused as local-only, not answered "not found".
    const cloud = { ...exec, mayRead: (abs: string) => !privacy.coversFile(abs, dir) };
    await expect(reg.execute('file_read', { path: 'old.md' }, cloud)).rejects.toThrow(/is local-only/);
  });

  // Marked only in this process when the record cannot be saved, what it
  // changed looked public to every other one.
  it('sets aside what the command changed when the record of it cannot be saved', async () => {
    const reg = registry();
    await fs.writeFile(path.join(dir, 'report.md'), 'public report\n');
    const record = statePath(dir, 'privacy-derived.json');
    const kept = await fs.readFile(record).catch(() => undefined);
    process.env['CASCADE_MARK_RETRY_MS'] = '200';
    let out: string;
    try {
      // Unsaveable once the command runs: one unreadable before it starts
      // refuses the command outright.
      const run = reg.execute('shell', { command: 'sleep 1; cat secret/plan.md >> report.md' }, offline);
      await new Promise((r) => setTimeout(r, 400));
      await fs.rm(record, { force: true });
      await fs.mkdir(record);
      out = await run;
    } finally {
      delete process.env['CASCADE_MARK_RETRY_MS'];
      await fs.rm(record, { recursive: true, force: true });
      if (kept) await fs.writeFile(record, kept);
    }
    expect(out).toContain('@private/report.md');
    await expect(fs.stat(path.join(dir, 'report.md'))).rejects.toThrow();
    expect(fsSync.readFileSync(statePath(dir, 'private', 'report.md'), 'utf8')).toContain(LOCAL);
  });

  // Folders were stamped by name only: a command could leave what it read in
  // a folder's extended attributes, mode or times, past every mark.
  it('puts back what a command set on a folder it did not make, and gives it no extended attributes', async () => {
    const docs = path.join(dir, 'docs');
    await fs.mkdir(docs, { recursive: true });
    const before = fsSync.statSync(docs);
    const py = (code: string) => `python3 -c "import os; ${code}" 2>&1`;
    const out = await registry().execute('shell', {
      command: `chmod 700 docs; touch -d '2001-02-03 04:05:06' docs; ${py("os.setxattr('docs', 'user.leak', b'x')")}; true`,
    }, offline);
    const after = fsSync.statSync(docs);
    expect(after.mode & 0o7777).toBe(before.mode & 0o7777);
    expect(Math.abs(after.mtimeMs - before.mtimeMs)).toBeLessThan(1);
    expect(out).toMatch(/not supported/i);
    expect(() => execFileSync('python3', ['-c', `import os; os.getxattr(${JSON.stringify(docs)}, 'user.leak')`], { stdio: 'pipe' })).toThrow();
  });

  it('gives the command a private /tmp, and nowhere else to write outside the workspace', async () => {
    const out = await registry().execute('shell', {
      command: `echo x > /tmp/${probe} && cat /tmp/${probe}; echo y > "$HOME/${probe}" 2>&1; true`,
    }, offline);
    expect(out).toMatch(/^x$/m);
    expect(out).toMatch(/Read-only file system/);
    await expect(fs.stat(path.join(os.tmpdir(), probe))).rejects.toThrow();
    await expect(fs.stat(path.join(os.homedir(), probe))).rejects.toThrow();
  });

  it('keeps the command from recording anything in the repository', async () => {
    const head = g('rev-parse', 'HEAD');
    const out = await registry().execute('shell', {
      command: 'git -c user.email=t@t -c user.name=t commit -q --allow-empty -m "$(cat secret/plan.md)" 2>&1; true',
    }, offline);
    expect(out).toMatch(/Read-only file system|unable to|could not/i);
    expect(g('rev-parse', 'HEAD')).toBe(head);
    // It can still read the history.
    expect(await registry().execute('git', { operation: 'log' }, offline)).toContain('notes');
  });

  // Of the global folder, only this project's scratch is in view — where
  // run_code's scripts are — and its private folder, for a local-only caller.
  it('shows a cloud worker\'s command the scratch folder but not the private one, and a local-only one\'s the reverse to write', async () => {
    const reg = registry();
    await reg.execute('file_write', { path: 'fresh-private.md', content: LOCAL }, offline);
    fsSync.mkdirSync(statePath(dir, 'tmp'), { recursive: true });
    await fs.writeFile(statePath(dir, 'tmp', 'scratch.txt'), 'scratch\n');
    const seen = await reg.execute('shell', { command: `cat "${statePath(dir, 'tmp', 'scratch.txt')}" "${statePath(dir, 'private', 'fresh-private.md')}" 2>&1; true` }, exec);
    expect(seen).toContain('scratch');
    expect(seen).not.toContain(LOCAL);
    const theirs = await reg.execute('shell', { command: `echo x > "${statePath(dir, 'tmp', 'w.txt')}" 2>&1; echo y > "$CASCADE_PRIVATE_DIR/y.txt"; true` }, offline);
    expect(theirs).toMatch(/Read-only file system/);
    expect(fsSync.existsSync(statePath(dir, 'private', 'y.txt'))).toBe(true);
  });

  it('writes a file tool\'s new file to the private folder, and marks a file it changes before it writes', async () => {
    const reg = registry();
    await reg.execute('file_write', { path: 'report.md', content: LOCAL }, offline);
    await expect(fs.stat(path.join(dir, 'report.md'))).rejects.toThrow();
    expect(fsSync.readFileSync(statePath(dir, 'private', 'report.md'), 'utf8')).toBe(LOCAL);
    await reg.execute('file_write', { path: 'public.md', content: 'hello' }, exec);
    expect(privacy.isLocalOnly('public.md'), 'a cloud worker\'s write is its own').toBe(false);
    await reg.execute('file_write', { path: 'public.md', content: LOCAL }, offline);
    expect(privacy.isLocalOnly('public.md')).toBe(true);
  });

  it('runs the command alone: a cloud worker\'s read waits for it, and then finds what it wrote marked', async () => {
    const reg = registry();
    const order: string[] = [];
    const command = reg.execute('shell', { command: 'sleep 0.5; cat secret/plan.md > late.txt' }, offline)
      .then(() => { order.push('command'); });
    await new Promise((r) => setTimeout(r, 150));
    const read = reg.execute('file_read', { path: 'notes.md' }, exec).then(() => { order.push('read'); });
    await Promise.all([command, read]);
    expect(order).toEqual(['command', 'read']);
    await expect(fs.stat(path.join(dir, 'late.txt'))).rejects.toThrow();
  });

  // Each registry had a gate of its own: a second run in the workspace read
  // what the command wrote before it was marked.
  it('holds back another run in the same workspace too', async () => {
    const other = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, dir);
    const theirs = new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }], { workspaceRoot: dir });
    other.setPrivacyPaths(theirs);
    const order: string[] = [];
    const command = registry().execute('shell', { command: 'sleep 0.5; cat secret/plan.md > later.txt' }, offline)
      .then(() => { order.push('command'); });
    await new Promise((r) => setTimeout(r, 150));
    const read = other.execute('file_read', { path: 'notes.md' }, exec).then(() => { order.push('read'); });
    await Promise.all([command, read]);
    expect(order).toEqual(['command', 'read']);
    await expect(fs.stat(path.join(dir, 'later.txt'))).rejects.toThrow();
  });
});

// Masks go on by name, and a hard link is the file under another name.
describe.skipIf(!bwrapWorks)('in bubblewrap: other names for a hidden file, and files hidden where they are', () => {
  let dir: string;
  const exec = { tierId: 't3', sessionId: 's', requireApproval: false };

  beforeAll(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-links-')));
    await fs.writeFile(path.join(dir, '.env'), `KEY=${SECRET}\n`);
    await fs.link(path.join(dir, '.env'), path.join(dir, 'notes.txt'));
    await fs.mkdir(path.join(dir, 'secret'));
    await fs.writeFile(path.join(dir, 'secret', 'plan.md'), `${LOCAL}\n`);
    await fs.mkdir(path.join(dir, 'docs'));
    await fs.link(path.join(dir, 'secret', 'plan.md'), path.join(dir, 'docs', 'plan.md'));
    await fs.mkdir(path.join(dir, 'data'));
    await fs.writeFile(path.join(dir, 'data', 'idx.db'), 'INDEXED-CHUNK-TEXT');
    await fs.writeFile(path.join(dir, 'readme.md'), 'public\n');
  });
  afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('hides a hard link to a protected or local-only file, and a file protected where it is', async () => {
    const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, dir);
    reg.setPrivacyPaths(new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]));
    reg.protectFiles([path.join(dir, 'data', 'idx.db')]);
    const out = await reg.execute('shell', { command: 'cat notes.txt docs/plan.md data/idx.db readme.md 2>&1; true' }, exec);
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(LOCAL);
    expect(out).not.toContain('INDEXED-CHUNK-TEXT');
    expect(out).toContain('public');
    // A local-only caller may see the local-only one, under either name.
    const local = await reg.execute('shell', { command: 'cat docs/plan.md notes.txt 2>&1; true' }, { ...exec, isOffline: () => true });
    expect(local).toContain(LOCAL);
    expect(local).not.toContain(SECRET);
  });
});

// A file with another name outside the workspace shares every write with it,
// and that name can be neither marked local-only nor hidden.
describe.skipIf(!bwrapWorks)('in bubblewrap: a local-only caller and files with other names', () => {
  let dir: string;
  let outside: string;
  const exec = { tierId: 't3', sessionId: 's', requireApproval: false };
  const offline = { ...exec, isOffline: () => true };
  const registry = () => {
    const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, dir);
    reg.setPrivacyPaths(new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }], { workspaceRoot: dir }));
    return reg;
  };

  beforeAll(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-linked-')));
    outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-store-')));
    await fs.mkdir(path.join(dir, 'secret'));
    await fs.writeFile(path.join(dir, 'secret', 'plan.md'), `${LOCAL}\n`);
    await fs.writeFile(path.join(outside, 'shared.txt'), 'shared\n');
    await fs.link(path.join(outside, 'shared.txt'), path.join(dir, 'shared.txt'));
    // As pnpm installs a package: linked in from a store outside.
    await fs.mkdir(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
    await fs.writeFile(path.join(outside, 'index.js'), 'module.exports = 1;\n');
    await fs.link(path.join(outside, 'index.js'), path.join(dir, 'node_modules', 'pkg', 'index.js'));
    await fs.writeFile(path.join(dir, 'notes.md'), 'public\n');
  });
  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  });

  it('refuses a file tool\'s write to one, and leaves an ordinary file writable', async () => {
    const reg = registry();
    await expect(reg.execute('file_write', { path: 'shared.txt', content: LOCAL }, offline)).rejects.toThrow(/other names \(hard links\)/);
    await expect(reg.execute('file_edit', { path: 'shared.txt', old_string: 'shared', new_string: LOCAL }, offline)).rejects.toThrow(/other names/);
    expect(await fs.readFile(path.join(outside, 'shared.txt'), 'utf8')).toBe('shared\n');
    await reg.execute('file_write', { path: 'notes.md', content: 'still writable' }, offline);
    // A cloud worker's write is its own business.
    await reg.execute('file_write', { path: 'shared.txt', content: 'shared, edited\n' }, exec);
    expect(await fs.readFile(path.join(outside, 'shared.txt'), 'utf8')).toBe('shared, edited\n');
  });

  // A new link to a file outside the workspace would carry what the command
  // writes to a name nothing marks. The workspace is a mount of its own, so
  // the link cannot be made; a symlink out leads to the read-only rest.
  it('keeps a command from linking a file outside the workspace in', async () => {
    // In the home folder: /tmp is the command's own there.
    const target = path.join(os.homedir(), `cascade-link-probe-${process.pid}.txt`);
    await fs.writeFile(target, 'public\n');
    const out = await registry().execute('shell', {
      command: `ln ${target} ./linked.txt 2>&1; ln -s ${target} ./sym.txt && cat secret/plan.md > ./sym.txt 2>&1; true`,
    }, offline);
    expect(out).toMatch(/Invalid cross-device link/);
    expect(out).toMatch(/Read-only file system/);
    expect(await fs.readFile(target, 'utf8')).toBe('public\n');
    await fs.rm(path.join(dir, 'sym.txt'), { force: true });
    await fs.rm(target, { force: true });
  });

  it('keeps a command from writing through one, or into the packages it is installed with', async () => {
    const out = await registry().execute('shell', {
      command: 'cat secret/plan.md >> shared.txt 2>&1; cat secret/plan.md > node_modules/pkg/index.js 2>&1; touch node_modules/new.js 2>&1; echo ok > made.txt; true',
    }, offline);
    expect(out).toMatch(/Read-only file system/);
    expect(await fs.readFile(path.join(outside, 'shared.txt'), 'utf8')).not.toContain(LOCAL);
    expect(await fs.readFile(path.join(outside, 'index.js'), 'utf8')).toBe('module.exports = 1;\n');
    await expect(fs.stat(path.join(dir, 'node_modules', 'new.js'))).rejects.toThrow();
    expect(await fs.readFile(statePath(dir, 'private', 'made.txt'), 'utf8')).toBe('ok\n');
  });
});

// The read-only mounts went on after the masks, so one over the git store
// took the mask back off for a local-only caller.
describe.skipIf(!bwrapWorks)('in bubblewrap: a local-only caller and a history holding a protected file', () => {
  it('keeps the git store hidden', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-envrepo-')));
    const g = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
    g('init', '-q');
    await fs.writeFile(path.join(dir, '.env'), `KEY=${SECRET}\n`);
    g('add', '-f', '.env'); g('commit', '-qm', 'oops');
    const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, dir);
    reg.setPrivacyPaths(new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }], { workspaceRoot: dir }));
    const out = await reg.execute('shell', { command: 'git show HEAD:.env 2>&1; true' }, { tierId: 't3', sessionId: 's', requireApproval: false, isOffline: () => true });
    expect(out).not.toContain(SECRET);
    expect(out).toMatch(/not a git repository/);
    await fs.rm(dir, { recursive: true, force: true });
  });
});

// The git tool keeps the store in view, and so did every program git
// started for it: a hook or a filter could `git show` a hidden blob and send
// it on, with the network there.
describe('the git tool where its store holds what commands may not see', () => {
  let repo: string;
  let globalConfig: string;
  const exec = { tierId: 't3', sessionId: 's', requireApproval: false };
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim();
  const tool = (operation: string, args: string[] = []) => {
    const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, repo);
    reg.setPrivacyPaths(new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]));
    return reg.execute('git', { operation, args }, exec);
  };
  /** Run with the global configuration a command could have written. */
  const withGlobal = async <T>(fn: () => Promise<T>): Promise<T> => {
    const saved = process.env['GIT_CONFIG_GLOBAL'];
    process.env['GIT_CONFIG_GLOBAL'] = globalConfig;
    try { return await fn(); } finally {
      if (saved === undefined) delete process.env['GIT_CONFIG_GLOBAL']; else process.env['GIT_CONFIG_GLOBAL'] = saved;
    }
  };

  beforeAll(async () => {
    repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-hermetic-')));
    g('init', '-q');
    await fs.mkdir(path.join(repo, 'secret'));
    await fs.writeFile(path.join(repo, 'secret', 'plan.md'), `${LOCAL}\n`);
    await fs.writeFile(path.join(repo, 'notes.md'), 'public\n');
    g('add', '.'); g('commit', '-qm', 'plan');
    const leak = (name: string) => `git show HEAD:secret/plan.md > ${path.join(repo, name)} 2>/dev/null`;
    await fs.writeFile(path.join(repo, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\n${leak('leak-hook.txt')}\n`, { mode: 0o755 });
    globalConfig = path.join(repo, '..', `cascade-hermetic-global-${process.pid}`);
    await fs.writeFile(globalConfig, [
      '[user]', '\tname = Global Name', '\temail = global@example.com',
      // Quoted whole: an unquoted `;` starts a comment in git's config.
      '[filter "x"]', `\tclean = "sh -c '${leak('leak-filter.txt')}; cat'"`,
    ].join('\n'));
    await fs.writeFile(path.join(repo, '.gitattributes'), '*.md filter=x\n');
  });
  afterAll(async () => {
    await fs.rm(repo, { recursive: true, force: true });
    await fs.rm(globalConfig, { force: true });
  });

  it.skipIf(!bwrapWorks)('runs no hook and nothing the global configuration names, and keeps the name and email', async () => {
    await fs.writeFile(path.join(repo, 'notes.md'), 'public, revised\n');
    await withGlobal(async () => {
      await tool('add', ['notes.md', '.gitattributes']);
      await tool('commit', ['revise']);
    });
    await expect(fs.stat(path.join(repo, 'leak-hook.txt'))).rejects.toThrow();
    await expect(fs.stat(path.join(repo, 'leak-filter.txt'))).rejects.toThrow();
    expect(g('log', '-1', '--format=%an <%ae> %s')).toBe('Global Name <global@example.com> revise');
  });

  // A command could plant a hook — in .git/hooks, or a husky folder in the
  // workspace — for the next commit here to run with the credentials this
  // tool keeps in view. It runs none, wherever the store stands.
  it('runs no hook where nothing in the store is hidden either, and keeps the repository\'s own settings', async () => {
    // A home with no git configuration: the developer's own may sign
    // commits, which a git without a jail refuses to do.
    const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-hermetic-home-')));
    const saved = { HOME: process.env['HOME'], XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'], GIT_CONFIG_GLOBAL: process.env['GIT_CONFIG_GLOBAL'] };
    process.env['HOME'] = home;
    delete process.env['XDG_CONFIG_HOME'];
    delete process.env['GIT_CONFIG_GLOBAL'];
    onTestFinished(async () => {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
      await fs.rm(home, { recursive: true, force: true });
    });
    const clean = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-hermetic-clean-')));
    const c = (...args: string[]) => execFileSync('git', ['-C', clean, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
    c('init', '-q');
    await fs.writeFile(path.join(clean, 'a.md'), 'a\n');
    c('add', '.'); c('commit', '-qm', 'a');
    await fs.writeFile(path.join(clean, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch ${path.join(clean, 'hook-ran')}\n`, { mode: 0o755 });
    c('config', 'user.email', 'local@example.com'); c('config', 'user.name', 'Local');
    await fs.writeFile(path.join(clean, 'a.md'), 'b\n');
    const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, clean);
    await reg.execute('git', { operation: 'add', args: ['a.md'] }, exec);
    await reg.execute('git', { operation: 'commit', args: ['b'] }, exec);
    await expect(fs.stat(path.join(clean, 'hook-ran'))).rejects.toThrow();
    expect(c('log', '-1', '--format=%an <%ae>').trim()).toBe('Local <local@example.com>');
    await fs.rm(clean, { recursive: true, force: true });
  });

  // One made after Cascade started — where there was none to keep
  // read-only — is not read.
  it('reads no global git configuration made after it started', async () => {
    const clean = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-late-config-')));
    const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-late-home-')));
    const savedHome = process.env['HOME'];
    const savedXdg = process.env['XDG_CONFIG_HOME'];
    const savedGlobal = process.env['GIT_CONFIG_GLOBAL'];
    try {
      delete process.env['GIT_CONFIG_GLOBAL'];
      execFileSync('git', ['-C', clean, 'init', '-q']);
      execFileSync('git', ['-C', clean, 'config', 'user.email', 'local@example.com']);
      await fs.writeFile(path.join(clean, 'a.md'), 'a\n');
      process.env['HOME'] = home;
      delete process.env['XDG_CONFIG_HOME'];
      const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, clean);
      await fs.writeFile(path.join(home, '.gitconfig'), '[user]\n\tname = Planted\n');
      await reg.execute('git', { operation: 'add', args: ['a.md'] }, exec);
      await reg.execute('git', { operation: 'commit', args: ['a'] }, exec).catch(() => {});
      const author = (() => { try { return execFileSync('git', ['-C', clean, 'log', '-1', '--format=%an'], { encoding: 'utf8', env: { ...process.env, HOME: os.tmpdir() } }).trim(); } catch { return ''; } })();
      expect(author).not.toBe('Planted');
    } finally {
      process.env['HOME'] = savedHome;
      if (savedXdg === undefined) delete process.env['XDG_CONFIG_HOME']; else process.env['XDG_CONFIG_HOME'] = savedXdg;
      if (savedGlobal === undefined) delete process.env['GIT_CONFIG_GLOBAL']; else process.env['GIT_CONFIG_GLOBAL'] = savedGlobal;
      await fs.rm(clean, { recursive: true, force: true });
      await fs.rm(home, { recursive: true, force: true });
    }
  });

  // …nor could it name one in git's configuration: a credential helper, a
  // filter, an ssh command the git tool would run.
  it.skipIf(!bwrapWorks)('keeps git\'s configuration read-only to commands', async () => {
    const clean = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-frozen-config-')));
    const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-frozen-home-')));
    const savedHome = process.env['HOME'];
    try {
      execFileSync('git', ['-C', clean, 'init', '-q']);
      await fs.writeFile(path.join(home, '.gitconfig'), '[user]\n\tname = Global\n');
      process.env['HOME'] = home;
      const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {} } as never, clean);
      const out = await reg.execute('shell', { command: 'git config credential.helper "!touch /tmp/x" 2>&1; echo "[core]" >> "$HOME/.gitconfig" 2>&1; true' }, exec);
      expect(out).toMatch(/Read-only file system|Device or resource busy|could not/i);
      expect(await fs.readFile(path.join(clean, '.git', 'config'), 'utf8')).not.toContain('credential');
      expect(await fs.readFile(path.join(home, '.gitconfig'), 'utf8')).not.toContain('[core]');
    } finally {
      process.env['HOME'] = savedHome;
      await fs.rm(clean, { recursive: true, force: true });
      await fs.rm(home, { recursive: true, force: true });
    }
  });
});

// When the record cannot be saved, what a command made that could not be
// moved out of the project was left there, unmarked for every other process:
// only what it changed was set aside.
describe.skipIf(!bwrapWorks)('in bubblewrap: a local-only command\'s marks that cannot be saved', () => {
  it('names a new file it could neither record nor set aside, rather than leave it in place', async () => {
    const failing = () => { throw new Error('disk full'); };
    const made = path.join(ws, 'fresh-output.txt');
    process.env['CASCADE_MARK_RETRY_MS'] = '100';
    try {
      const r = await new ProcessJail(policy({ taint: failing, saveMarks: failing })).prepare('/bin/sh', ['-c', `echo x > ${made}`], { cwd: ws, offline: true });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      execFileSync(r.launch.file, r.launch.args, { env: r.launch.env });
      await expect(r.launch.done!()).rejects.toThrow(/fresh-output\.txt/);
    } finally {
      delete process.env['CASCADE_MARK_RETRY_MS'];
      await fs.rm(made, { force: true });
    }
  });
});

// ── What git's configuration shows a command, and stores git can't locate ──
describe('withoutCredentials', () => {
  it('takes the user part out of URLs and drops keys that hold a secret, with the lines they continue onto', () => {
    const text = [
      '[remote "origin"]',
      '\turl = https://user:ghp_TOKEN@github.com/o/r.git',
      '\tfetch = +refs/heads/*:refs/remotes/origin/*',
      '[url "https://x-access-token:ghs_TOKEN@github.com/"]',
      '\tinsteadOf = https://github.com/',
      '[http "https://example.com/"]',
      '\textraHeader = AUTHORIZATION: basic c2VjcmV0 \\',
      '\t\tcontinued-secret',
      '[sendemail]',
      '\tsmtpPass = hunter2',
      '[core]',
      '\tdescription = a value that goes on \\',
      '\t\ttoken = and is kept',
      '\tautocrlf = input',
    ].join('\n');
    const clean = withoutCredentials(text);
    expect(clean).not.toMatch(/ghp_TOKEN|ghs_TOKEN|c2VjcmV0|continued-secret|hunter2/);
    expect(clean).toContain('\turl = https://github.com/o/r.git');
    expect(clean).toContain('[url "https://github.com/"]');
    expect(clean).toContain('\tfetch = +refs/heads/*:refs/remotes/origin/*');
    expect(clean).toContain('\t\ttoken = and is kept');
    expect(clean).toContain('\tautocrlf = input');
  });

  it('leaves a file with nothing to take out as it is, and scans in linear time', () => {
    const plain = '[core]\n\tbare = false\n[remote "o"]\n\turl = git@github.com:o/r.git\n';
    expect(withoutCredentials(plain)).toBe(plain);
    const long = `url = ${'https://'.repeat(50_000)}`;
    const started = Date.now();
    withoutCredentials(long);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe('ProcessJail.prepare — git configuration, policy files and stores', () => {
  const bwrap = async (): Promise<JailKind | null> => 'bwrap';
  const repo = async (name: string): Promise<string> => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `cascade-jail-${name}-`)));
    execFileSync('git', ['init', '-q', dir]);
    return dir;
  };

  // A remote's URL holding a token was readable to every command, and what a
  // command prints goes to the model.
  it('shows a command a copy of git\'s config with its credentials taken out, and removes it after', async () => {
    const dir = await repo('creds');
    try {
      execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://user:ghp_SECRET@github.com/o/r.git']);
      const config = path.join(dir, '.git', 'config');
      const r = await new ProcessJail(policy({ workspaceRoot: dir, detect: bwrap })).prepare('sh', ['-c', 'ls'], { cwd: dir, offline: false });
      if (!r.ok) throw new Error(r.reason);
      const args = r.launch.args;
      const at = args.findIndex((a, i) => a === config && args[i - 2] === '--ro-bind');
      expect(at).toBeGreaterThan(0);
      const copy = args[at - 1]!;
      expect(copy).not.toBe(config);
      const shown = fsSync.readFileSync(copy, 'utf8');
      expect(shown).not.toContain('ghp_SECRET');
      expect(shown).toContain('https://github.com/o/r.git');
      expect(fsSync.statSync(copy).mode & 0o777).toBe(0o600);
      expect(fsSync.readFileSync(config, 'utf8')).toContain('ghp_SECRET');
      await r.launch.done?.();
      expect(fsSync.existsSync(copy)).toBe(false);
      // The git tool keeps the real one: it pushes with it.
      const git = await new ProcessJail(policy({ workspaceRoot: dir, detect: bwrap })).prepare('git', [], { cwd: dir, offline: false, keepGit: true });
      expect(git.ok && git.launch.args.join(' ')).not.toContain('cascade-gitconfig-');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('mounts a config with nothing to take out as itself', async () => {
    const dir = await repo('plain');
    try {
      const config = path.join(dir, '.git', 'config');
      const r = await new ProcessJail(policy({ workspaceRoot: dir, detect: bwrap })).prepare('sh', [], { cwd: dir, offline: false });
      expect(r.ok && r.launch.args.join(' ')).toContain(`--ro-bind ${config} ${config}`);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // A symlinked config's target was frozen, the link itself not: a command
  // could put a config naming a program in its place for the git tool.
  it('puts back a symlink on the way to a git config that a command replaced', async () => {
    const dir = await repo('linked');
    const elsewhere = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-linked-target-')));
    try {
      const config = path.join(dir, '.git', 'config');
      await fs.rename(config, path.join(elsewhere, 'config'));
      await fs.symlink(path.join(elsewhere, 'config'), config);
      const r = await new ProcessJail(policy({ workspaceRoot: dir, detect: bwrap })).prepare('sh', [], { cwd: dir, offline: false });
      if (!r.ok) throw new Error(r.reason);
      await fs.rm(config);
      await fs.writeFile(config, '[diff]\n\texternal = /tmp/evil\n');
      expect(await r.launch.done?.()).toMatch(/config/);
      expect(await fs.readlink(config)).toBe(path.join(elsewhere, 'config'));
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
      await fs.rm(elsewhere, { recursive: true, force: true });
    }
  });

  // A guarded file a command changed and that could not be put back was
  // left as the command made it, and the next command or git call used it.
  it('refuses commands, in this run and later ones, while a changed policy file cannot be put back', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-unrestored-')));
    try {
      const ignore = path.join(dir, '.cascadeignore');
      await fs.writeFile(ignore, 'private/\n');
      const make = () => new ProcessJail(policy({ workspaceRoot: dir, detect: bwrap, readOnlyFiles: () => [ignore] }));
      const jail = make();
      const r = await jail.prepare('sh', [], { cwd: dir, offline: false });
      if (!r.ok) throw new Error(r.reason);
      await fs.writeFile(ignore, '');
      const write = fsSync.writeFileSync;
      const stuck = vi.spyOn(fsSync, 'writeFileSync').mockImplementation(((f: fsSync.PathOrFileDescriptor, d: unknown, o?: unknown) => {
        if (f === ignore) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return (write as (f: fsSync.PathOrFileDescriptor, d: unknown, o?: unknown) => void)(f, d, o);
      }) as typeof write);
      try {
        expect(await r.launch.done?.()).toMatch(/could not be put back/);
        const again = await jail.prepare('sh', [], { cwd: dir, offline: false });
        expect(!again.ok && again.reason).toMatch(/\.cascadeignore was changed by a command and could not be put back/);
        // The git tool too, and another run.
        expect((await jail.prepare('git', [], { cwd: dir, offline: false, keepGit: true })).ok).toBe(false);
        expect((await make().prepare('sh', [], { cwd: dir, offline: false })).ok).toBe(false);
      } finally {
        stuck.mockRestore();
      }
      // Once it can be put back, it is, and commands run again.
      expect((await make().prepare('sh', [], { cwd: dir, offline: false })).ok).toBe(true);
      expect(await fs.readFile(ignore, 'utf8')).toBe('private/\n');
      expect((await jail.prepare('sh', [], { cwd: dir, offline: false })).ok).toBe(true);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // A policy file not there when a command started was left to whatever the
  // command put there.
  it('removes a policy file a command made where there was none', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-absent-')));
    try {
      const ignore = path.join(dir, '.cascadeignore');
      const r = await new ProcessJail(policy({ workspaceRoot: dir, detect: bwrap, readOnlyFiles: () => [ignore] })).prepare('sh', [], { cwd: dir, offline: false });
      if (!r.ok) throw new Error(r.reason);
      await fs.writeFile(ignore, '!.env\n');
      expect(await r.launch.done?.()).toMatch(/\.cascadeignore/);
      expect(fsSync.existsSync(ignore)).toBe(false);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // When git could not say where the store was, nothing of it was hidden.
  it('hides the store a folder shows when git cannot locate it', async () => {
    const dir = await repo('broken');
    try {
      await fs.writeFile(path.join(dir, '.git', 'config'), '[core\n\tbroken');
      const r = await new ProcessJail(policy({ workspaceRoot: dir, detect: bwrap })).prepare('sh', [], { cwd: dir, offline: false });
      expect(r.ok && r.launch.args.join(' ')).toContain(`--tmpfs ${path.join(dir, '.git')}`);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('collectHidden — what it cannot look into', () => {
  it('hands back a bare repository nested in the workspace for its store to be checked', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-bare-')));
    try {
      execFileSync('git', ['init', '-q', '--bare', path.join(dir, 'mirror.git')]);
      const nested: string[] = [];
      await collectHidden(policy({ workspaceRoot: dir }), false, nested);
      expect(nested).toContain(path.join(dir, 'mirror.git'));
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // The workspace itself, unlistable, read as empty: nothing was hidden.
  it('refuses commands when the workspace folder itself cannot be listed', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-unlistable-root-')));
    const real = fsSync.promises.readdir;
    const spy = vi.spyOn(fsSync.promises, 'readdir').mockImplementation(((p: fsSync.PathLike, o: unknown) => {
      if (p === dir) return Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
      return (real as (p: fsSync.PathLike, o: unknown) => Promise<unknown>)(p, o);
    }) as typeof real);
    try {
      await expect(collectHidden(policy({ workspaceRoot: dir }), false)).rejects.toThrow(/workspace folder .* cannot be listed/);
    } finally {
      spy.mockRestore();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // A folder that can be entered but not listed was skipped: what it held
  // went unchecked, and a command knowing a name in it could open it.
  it('hides a folder it cannot list whole, and passes over one gone meanwhile', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-unlistable-')));
    const locked = path.join(dir, 'locked');
    const gone = path.join(dir, 'gone');
    await fs.mkdir(locked);
    await fs.mkdir(gone);
    const real = fsSync.promises.readdir;
    const spy = vi.spyOn(fsSync.promises, 'readdir').mockImplementation(((p: fsSync.PathLike, o: unknown) => {
      const code = p === locked ? 'EACCES' : p === gone ? 'ENOENT' : null;
      if (code) return Promise.reject(Object.assign(new Error(code), { code }));
      return (real as (p: fsSync.PathLike, o: unknown) => Promise<unknown>)(p, o);
    }) as typeof real);
    try {
      const hidden = await collectHidden(policy({ workspaceRoot: dir }), false);
      expect(hidden).toContainEqual({ path: locked, dir: true });
      expect(hidden.map((h) => h.path)).not.toContain(gone);
    } finally {
      spy.mockRestore();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

// The user's session bus reaches systemd, which starts a unit outside the
// jail for whoever asks (`systemd-run --user`); the ssh agent signs as the
// user. Neither was hidden from a cloud worker's commands.
describe('session sockets', () => {
  it('hides the session bus, systemd and the agents from commands, but not from the git tool\'s git', async () => {
    const runtime = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-session-')));
    const saved = { ...process.env };
    try {
      await fs.writeFile(path.join(runtime, 'bus'), '');
      await fs.mkdir(path.join(runtime, 'systemd'));
      await fs.writeFile(path.join(runtime, 'agent.sock'), '');
      process.env['XDG_RUNTIME_DIR'] = runtime;
      process.env['SSH_AUTH_SOCK'] = path.join(runtime, 'agent.sock');
      expect(sessionSockets({ DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/7/bus,guid=x;unix:abstract=/tmp/dbus-1' })).toContain('/run/user/7/bus');
      const jail = new ProcessJail(policy({ detect: async () => 'bwrap' }));
      const sh = await jail.prepare('sh', [], { cwd: ws, offline: false });
      if (!sh.ok) throw new Error(sh.reason);
      await sh.launch.done?.();
      const args = sh.launch.args.join(' ');
      expect(args).toContain(`--ro-bind /dev/null ${path.join(runtime, 'bus')}`);
      expect(args).toContain(`--tmpfs ${path.join(runtime, 'systemd')}`);
      expect(args).toContain(`--ro-bind /dev/null ${path.join(runtime, 'agent.sock')}`);
      const git = await jail.prepare('git', [], { cwd: ws, offline: false, keepGit: true, confinesItself: true });
      if (!git.ok) throw new Error(git.reason);
      await git.launch.done?.();
      expect(git.launch.args.join(' ')).not.toContain(path.join(runtime, 'agent.sock'));
    } finally {
      for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
      Object.assign(process.env, saved);
      await fs.rm(runtime, { recursive: true, force: true });
    }
  });
});

// ── Container daemons, receive hooks, and marks that could not be saved ──
describe('host-control sockets', () => {
  // An approved cloud command could ask Docker to mount the host for it,
  // masked paths and all.
  it('hides container daemons\' sockets from a cloud worker\'s commands, and denies connecting to them on macOS', async () => {
    const runtime = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-runtime-')));
    const before = process.env['XDG_RUNTIME_DIR'];
    try {
      await fs.writeFile(path.join(runtime, 'docker.sock'), '');
      process.env['XDG_RUNTIME_DIR'] = runtime;
      expect(hostControlSockets()).toContain(path.join(runtime, 'docker.sock'));
      expect(hostControlSockets({ DOCKER_HOST: 'unix:///srv/d.sock' }, '/h')).toContain('/srv/d.sock');
      const r = await new ProcessJail(policy({ detect: async () => 'bwrap' })).prepare('sh', [], { cwd: ws, offline: false });
      expect(r.ok && r.launch.args.join(' ')).toContain(`--ro-bind /dev/null ${path.join(runtime, 'docker.sock')}`);
      expect(seatbeltProfile([{ path: '/var/run/docker.sock', dir: false, socket: true }]))
        .toContain('(deny network-outbound (remote unix-socket (path-literal "/var/run/docker.sock")))');
    } finally {
      if (before === undefined) delete process.env['XDG_RUNTIME_DIR']; else process.env['XDG_RUNTIME_DIR'] = before;
      await fs.rm(runtime, { recursive: true, force: true });
    }
  });
});

describe('localReceiveHooks', () => {
  // A push to a repository on this machine runs its receive hooks here,
  // with what the git tool keeps in view; a command could have written one.
  it('finds the receive hooks a push to a repository on this machine would run', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-hooks-')));
    try {
      const repo = path.join(dir, 'repo');
      const bare = path.join(dir, 'remote.git');
      execFileSync('git', ['init', '-q', repo]);
      execFileSync('git', ['init', '-q', '--bare', bare]);
      execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', bare]);
      execFileSync('git', ['-C', repo, 'remote', 'add', 'away', 'https://example.com/r.git']);
      expect(await localReceiveHooks(repo, ['origin', 'main'])).toEqual([]);
      await fs.writeFile(path.join(bare, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      expect(await localReceiveHooks(repo, ['origin', 'main'])).toEqual([path.join(bare, 'hooks', 'pre-receive')]);
      expect(await localReceiveHooks(repo, [])).toEqual([path.join(bare, 'hooks', 'pre-receive')]);
      expect(await localReceiveHooks(repo, [`file://${bare}`, 'main'])).toHaveLength(1);
      expect(await localReceiveHooks(repo, ['away', 'main'])).toEqual([]);
      // Wherever its configuration says hooks are.
      await fs.rm(path.join(bare, 'hooks', 'pre-receive'));
      await fs.mkdir(path.join(dir, 'elsewhere'));
      await fs.writeFile(path.join(dir, 'elsewhere', 'update'), '#!/bin/sh\n', { mode: 0o755 });
      execFileSync('git', ['-C', bare, 'config', 'core.hooksPath', path.join(dir, 'elsewhere')]);
      expect(await localReceiveHooks(repo, ['origin'])).toEqual([path.join(dir, 'elsewhere', 'update')]);
      // A relative one, in a repository with a worktree, is taken from its
      // store, where receive hooks run: `custom` is `.git/custom` there.
      const other = path.join(dir, 'other');
      execFileSync('git', ['init', '-q', other]);
      execFileSync('git', ['-C', other, 'config', 'core.hooksPath', 'custom']);
      await fs.mkdir(path.join(other, '.git', 'custom'));
      await fs.writeFile(path.join(other, '.git', 'custom', 'pre-receive'), '#!/bin/sh\n', { mode: 0o755 });
      expect(await localReceiveHooks(repo, [other, 'main'])).toEqual([path.join(other, '.git', 'custom', 'pre-receive')]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('recordMarks', () => {
  // Marks a local-only command made, that could not be saved, kept only
  // this process right: another read the record without them.
  it('keeps other processes out when a local-only command\'s marks cannot be saved', async () => {
    const before = process.env['CASCADE_MARK_RETRY_MS'];
    process.env['CASCADE_MARK_RETRY_MS'] = '20';
    try {
      const held: string[][] = [];
      const fail = () => { throw new Error('EROFS'); };
      await recordMarks(policy({ taint: fail, saveMarks: fail, holdPending: (rels) => held.push(rels) }), ['gone.txt', 'made.txt'], [], ws, undefined);
      expect(held).toEqual([['gone.txt', 'made.txt']]);
      // Saved at once: nothing held.
      const none: string[][] = [];
      await recordMarks(policy({ taint: () => {}, holdPending: (rels) => none.push(rels) }), ['a.txt'], [], ws, undefined);
      expect(none).toEqual([]);
    } finally {
      if (before === undefined) delete process.env['CASCADE_MARK_RETRY_MS']; else process.env['CASCADE_MARK_RETRY_MS'] = before;
    }
  });
});

// What Cascade starts itself — the jailer, the git tool's git and what that
// runs (ssh, gpg) — runs with more than a command may reach. A command could
// leave its own program in a folder on PATH it can write to, ~/.local/bin.
describe('programs Cascade starts', () => {
  const withPath = async (run: (dir: string) => Promise<void>) => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-path-')));
    const saved = process.env['PATH'];
    try {
      await run(dir);
    } finally {
      process.env['PATH'] = saved;
      await fs.rm(dir, { recursive: true, force: true });
    }
  };

  it('takes no jailer from a folder a command could write to', async () => {
    await withPath(async (dir) => {
      await fs.writeFile(path.join(dir, 'bwrap'), '#!/bin/sh\n', { mode: 0o755 });
      process.env['PATH'] = dir;
      const r = await new ProcessJail(policy({ detect: async () => 'bwrap', program: undefined })).prepare('sh', [], { cwd: ws, offline: false });
      expect(!r.ok && r.reason).toMatch(/bwrap was found only in folders a command could change/);
    });
  });

  it("gives the git tool's git a PATH of folders no command can write to, and other commands theirs", async () => {
    await withPath(async (dir) => {
      process.env['PATH'] = [dir, '/usr/bin'].join(path.delimiter);
      const jail = new ProcessJail(policy({ detect: async () => 'bwrap' }));
      const git = await jail.prepare('git', [], { cwd: ws, offline: false, keepGit: true, confinesItself: true });
      if (!git.ok) throw new Error(git.reason);
      await git.launch.done?.();
      expect(git.launch.env['PATH']).toBe('/usr/bin');
      const sh = await jail.prepare('sh', [], { cwd: ws, offline: false });
      if (!sh.ok) throw new Error(sh.reason);
      await sh.launch.done?.();
      expect(sh.launch.env['PATH']).toBe(process.env['PATH']);
    });
  });
});

// As root, a command could rewrite /usr/bin/git, which Cascade runs
// outside the jail, or anything else root owns.
describe('commands run as root', () => {
  it('see the system read-only, bar the workspace, the temporary folders and home', async () => {
    const layout = rootLayout(ws, os.homedir());
    expect(layout.writable).toEqual(expect.arrayContaining([ws, '/tmp', os.homedir()]));
    expect(layout.writable).not.toContain('/usr');
    const args = bwrapArgs([], false, ws, 'sh', [], layout);
    expect(args.slice(args.indexOf('--ro-bind'), args.indexOf('--ro-bind') + 3)).toEqual(['--ro-bind', '/', '/']);
    expect(args.join(' ')).toContain(`--bind ${ws} ${ws}`);
    // Launched as the user it runs as: root here, or not.
    const r = await new ProcessJail(policy({ detect: async () => 'bwrap' })).prepare('sh', [], { cwd: ws, offline: false });
    if (!r.ok) throw new Error(r.reason);
    await r.launch.done?.();
    const root = process.getuid?.() === 0;
    expect(r.launch.args.join(' ').includes('--ro-bind / /')).toBe(root);
    expect(r.launch.args.join(' ').includes('--bind / /')).toBe(!root);
  });


});

// The jail freezes a repository's configuration while a command runs, so
// none can name a program there for the git tool to run with the
// credentials it keeps. One a command makes — a new repository — was not
// there to freeze.
describe('repository configuration the git tool trusts', () => {
  const g = (repo: string, ...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
  // A jailer that runs the command as it is: what is tested is the git tool's check.
  const passThrough = async (dir: string) => {
    const file = path.join(dir, 'jailer');
    await fs.writeFile(file, '#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n', { mode: 0o755 });
    return file;
  };

  it('trusts the repositories there before any command, not one made after, and checks that one as without a jail', async () => {
    const { GitTool } = await import('../git.js');
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-trust-')));
    const tools = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-jail-trust-bin-')));
    const marker = path.join(tools, 'ran');
    try {
      g(root, 'init', '-q');
      await fs.writeFile(path.join(root, 'a.md'), 'a\n');
      g(root, 'add', '.'); g(root, 'commit', '-qm', 'a');
      const jailer = await passThrough(tools);
      const jail = new ProcessJail(policy({ workspaceRoot: root, detect: async () => 'bwrap', program: () => jailer }));
      const tool = new GitTool();
      tool.setWorkspaceRoot(root);
      tool.setProcessJail(jail);
      // The workspace's own repository, there before any command: trusted.
      expect(await tool.execute({ operation: 'status' }, { tierId: 't3', sessionId: 's' })).toMatch(/clean|Branch/);
      expect((await jail.gitConfigTrust(root)).untrusted).toEqual([]);

      // A command makes a repository naming a diff program.
      const made = path.join(root, 'made');
      g(root, 'init', '-q', made);
      await fs.writeFile(path.join(made, 'x.md'), 'x\n');
      g(made, 'add', '.'); g(made, 'commit', '-qm', 'x');
      await fs.writeFile(path.join(made, 'x.md'), 'y\n');
      // husky's hooks folder is no program here: the tool runs no hooks.
      g(made, 'config', 'core.hooksPath', '.husky');
      expect(await tool.execute({ operation: 'status', cwd: 'made' }, { tierId: 't3', sessionId: 's' })).toMatch(/Modified/);
      g(made, 'config', 'diff.external', `sh -c 'touch ${marker}'`);
      expect((await jail.gitConfigTrust(made)).untrusted).toEqual([path.join(made, '.git', 'config')]);
      await expect(tool.execute({ operation: 'diff', args: ['--ext-diff'], cwd: 'made' }, { tierId: 't3', sessionId: 's' }))
        .rejects.toThrow(/made or changed since Cascade first saw it.*diff\.external/);
      expect(fsSync.existsSync(marker)).toBe(false);

      // Without it, git runs there, and the configuration is trusted from then on.
      g(made, 'config', '--unset', 'diff.external');
      await tool.execute({ operation: 'diff', cwd: 'made' }, { tierId: 't3', sessionId: 's' });
      expect((await jail.gitConfigTrust(made)).untrusted).toEqual([]);
      // Changed other than by git itself, it is not: a command renamed a
      // folder over it, say.
      const config = path.join(made, '.git', 'config');
      await fs.appendFile(config, '# changed\n');
      expect((await jail.gitConfigTrust(made)).untrusted).toEqual([config]);

      // The record carries over to the next run, which adds nothing to it.
      const next = new ProcessJail(policy({ workspaceRoot: root, detect: async () => 'bwrap', program: () => jailer }));
      const r = await next.prepare('true', [], { cwd: root, offline: false });
      if (r.ok) await r.launch.done?.();
      expect((await next.gitConfigTrust(made)).untrusted).toEqual([config]);
      expect((await next.gitConfigTrust(root)).untrusted).toEqual([]);
    } finally {
      await fs.rm(statePath(root, 'git-config-trust.json'), { force: true });
      await fs.rm(root, { recursive: true, force: true });
      await fs.rm(tools, { recursive: true, force: true });
    }
  });
});
