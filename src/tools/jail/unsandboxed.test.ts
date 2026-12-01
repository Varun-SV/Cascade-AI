// Commands where there is no jail: the Commands setting (tools.commands),
// the scrubbed environment, risky calls asking first, paths a command may not
// name, and the one-time notice. The platform is simulated by injecting the
// jail detector, so none of this depends on the CI host.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ToolRegistry } from '../registry.js';
import { PermissionEscalator } from '../../core/permissions/escalator.js';
import { assessRisk } from '../../core/permissions/risk.js';
import { CascadeConfigSchema } from '../../config/schema.js';
import { SECRET_ENV_NAMES, type JailKind, type JailPolicy, type ProcessJail } from './process-jail.js';
import {
  commandsMode, fileNoticeStore, namedProtectedPath, takeUnsandboxedNotice, UNSANDBOXED_NOTICE,
  type NamedPathPolicy, type NoticeStore,
} from './unsandboxed.js';
import type { PermissionRequest } from '../../types.js';

const KEY = 'sk-configured-UNSANDBOXED-0123456789';

let ws: string;
beforeAll(async () => {
  ws = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-unsandboxed-')));
  await fs.writeFile(path.join(ws, '.env'), `KEY=${KEY}`);
  await fs.writeFile(path.join(ws, 'notes.md'), 'public');
});
afterAll(async () => { await fs.rm(ws, { recursive: true, force: true }); });

const noJail = async (): Promise<JailKind | null> => null;

/** A registry on a machine with no jail (as Windows, macOS, or Linux without bubblewrap), or with the given one. */
function registry(tools: Record<string, unknown> = {}, detect: () => Promise<JailKind | null> = noJail, notice: () => string | null = () => null): ToolRegistry {
  const reg = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, webSearch: {}, ...tools } as never, ws);
  const jail = (reg as unknown as { processJail: { policy: JailPolicy } }).processJail;
  jail.policy.detect = detect;
  jail.policy.notice = notice;
  reg.setSecretValues(() => [KEY]);
  return reg;
}
const jailOf = (reg: ToolRegistry): ProcessJail => (reg as unknown as { processJail: ProcessJail }).processJail;
const exec = { tierId: 't3', sessionId: 's', requireApproval: false };
const approvalNeed = (reg: ToolRegistry, tool: string, input: Record<string, unknown>) =>
  (reg.getTool(tool) as unknown as { forApproval(i: Record<string, unknown>): { alwaysAsk: boolean } }).forApproval(input);

describe('the default with no jail: commands run, with every key taken out of their environment', () => {
  it('a harmless command runs, and its environment has no provider key value or name and no configured secret', async () => {
    const saved = { ...process.env };
    for (const name of SECRET_ENV_NAMES) process.env[name] = `value-of-${name}`;
    process.env['SOME_PROXY_URL'] = `https://u:${KEY}@proxy.example`;
    try {
      const out = await registry().execute('shell', { command: `node -e "console.log(JSON.stringify(process.env))"` }, exec);
      const env = JSON.parse(out.split('\n')[0]!) as Record<string, string>;
      // Sanity: the command did run, with the rest of the environment.
      expect(env['PATH']).toBeTruthy();
      for (const name of SECRET_ENV_NAMES) {
        expect(Object.keys(env).map((k) => k.toUpperCase()), name).not.toContain(name);
        expect(out, name).not.toContain(`value-of-${name}`);
      }
      expect(out).not.toContain(KEY);
      expect(env['SOME_PROXY_URL']).toBeUndefined();
      // And the same through run_code.
      const code = await registry().execute('run_code', { language: 'nodejs', code: 'console.log(JSON.stringify(Object.keys(process.env)))' }, exec);
      for (const name of SECRET_ENV_NAMES) expect(code, name).not.toContain(name);
      expect(await registry().execute('shell', { command: 'echo hello' }, exec)).toContain('hello');
    } finally {
      for (const name of [...SECRET_ENV_NAMES, 'SOME_PROXY_URL']) { if (name in saved) process.env[name] = saved[name]; else delete process.env[name]; }
    }
  });

  it('"off" keeps today\'s behaviour: nothing is scrubbed', async () => {
    process.env['OPENAI_API_KEY'] = 'kept-when-off';
    try {
      const out = await registry({ processJail: 'off' }).execute('shell', { command: `node -e "console.log(process.env.OPENAI_API_KEY)"` }, exec);
      expect(out).toContain('kept-when-off');
    } finally { delete process.env['OPENAI_API_KEY']; }
  });

  it('a command naming a protected file, Cascade\'s folder or the parent environment is refused, with where to change it', async () => {
    const reg = registry();
    for (const command of ['cat .env', 'cat ~/.cascade-ai/credentials.json', 'type %USERPROFILE%\\.cascade-ai\\credentials.json', 'cat /proc/$PPID/environ', 'ps eww -p $PPID']) {
      await expect(reg.execute('shell', { command }, exec), command).rejects.toThrow(/Settings → Commands/);
    }
    await expect(reg.execute('run_code', { language: 'nodejs', code: `require('fs').readFileSync('.env')` }, exec)).rejects.toThrow(/\.env/);
  });

  it('a workspace with local-only rules refuses commands there, as before', async () => {
    const reg = registry();
    reg.setPrivacyPaths({ hasPolicies: () => true, isLocalOnly: () => false, localOnlyPatterns: () => ['secret/'] } as never);
    await expect(reg.execute('shell', { command: 'echo hi' }, exec)).rejects.toThrow(/privacy\.paths/);
  });
});

describe('namedProtectedPath', () => {
  const policy: NamedPathPolicy = {
    workspaceRoot: '/work/app',
    isProtected: (rel) => rel === '.env' || rel.startsWith('keys/'),
    isLocalOnly: (rel) => rel.startsWith('secret/'),
    hiddenDirs: ['/home/me/.cascade-ai', '/work/app/.cascade'],
    hiddenSecrets: () => ['/home/me/.ssh', '/home/me/.aws'],
  };
  const named = (text: string) => namedProtectedPath(text, '/work/app', policy, '/home/me');

  it('finds the protected, local-only and credential paths a command names, however it spells them', () => {
    expect(named('cat .env')).toMatch(/\.env/);
    expect(named('cp keys/server.pem /tmp/x')).toMatch(/keys\/server\.pem/);
    expect(named('node scripts/run.js --in=secret/plan.md')).toMatch(/local-only/);
    expect(named('cat ~/.ssh/id_rsa')).toMatch(/\.ssh/);
    expect(named('cat $HOME/.aws/credentials')).toMatch(/\.aws/);
    expect(named('cat "/home/me/.cascade-ai/credentials.json"')).toMatch(/Cascade's own folder/);
    expect(named('ls .cascade')).toMatch(/\.cascade/);
  });

  it('lets ordinary work through', () => {
    for (const command of ['npm test', 'node -e "console.log(1)"', 'git status', 'ls src', 'cat notes.md', 'echo $HOME', 'python -c "print(1)"']) {
      expect(named(command), command).toBeNull();
    }
  });

  it('finds them under a home folder with a space in its name (Codex on #398)', () => {
    const home = '/Users/Jane Doe';
    const spaced: NamedPathPolicy = { ...policy, hiddenDirs: [`${home}/.cascade-ai`], hiddenSecrets: () => [`${home}/.ssh`, `${home}/.aws`] };
    const at = (text: string) => namedProtectedPath(text, '/work/app', spaced, home);
    expect(at('cat ~/.aws/credentials')).toMatch(/\.aws/);
    expect(at('cat $HOME/.ssh/id_rsa')).toMatch(/\.ssh/);
    expect(at('cat "/Users/Jane Doe/.aws/credentials"')).toMatch(/\.aws/);
    expect(at('ls ~/.sshkeys ~/Documents')).toBeNull();
  });

  it('keeps a quoted path whole: a protected file in a folder with a space in its name', () => {
    const p: NamedPathPolicy = { ...policy, isProtected: (rel) => rel === 'my dir/.env' };
    expect(namedProtectedPath('cat "my dir/.env"', '/work/app', p, '/home/me')).toMatch(/my dir\/\.env/);
  });
});

describe('credential files the environment points to, outside the home folder (Codex on #398)', () => {
  it('a command naming GOOGLE_APPLICATION_CREDENTIALS is refused with no jail, as the jail hides it', async () => {
    const saved = process.env['GOOGLE_APPLICATION_CREDENTIALS'];
    const file = path.join(os.tmpdir(), 'service-account.json');
    process.env['GOOGLE_APPLICATION_CREDENTIALS'] = file;
    try {
      await expect(registry().execute('shell', { command: `cat ${file}` }, exec)).rejects.toThrow(/service-account\.json/);
    } finally {
      if (saved === undefined) delete process.env['GOOGLE_APPLICATION_CREDENTIALS']; else process.env['GOOGLE_APPLICATION_CREDENTIALS'] = saved;
    }
  });
});

describe('risky calls and "Always ask first" still ask, with no jail', () => {
  const asks = (reg: ToolRegistry, tool: string, input: Record<string, unknown>) => approvalNeed(reg, tool, input).alwaysAsk;

  it('a risky command is asked about every time, a safe one is not, with no jail', () => {
    const reg = registry();
    expect(assessRisk('shell', { command: 'rm -rf build' }, ws).level).toBe('risky');
    expect(asks(reg, 'shell', { command: 'rm -rf build' })).toBe(true);
    expect(asks(reg, 'run_code', { language: 'python', code: 'import shutil; shutil.rmtree("build")' })).toBe(true);
    expect(asks(reg, 'shell', { command: 'ls' })).toBe(false);
  });

  it('even in auto mode with checkpoints, the risky one goes to the person and the safe one does not', async () => {
    const reg = registry();
    const escalator = new PermissionEscalator(600_000, true, false, true);
    const asked: string[] = [];
    escalator.on('permission:user-required', (r: PermissionRequest) => asked.push(r.id));
    const request = (id: string, command: string): PermissionRequest => ({
      id, requestedBy: 't3', parentT2Id: 't2', toolName: 'shell', input: { command }, isDangerous: true,
      risk: assessRisk('shell', { command }, ws), subtaskContext: 'x', sectionContext: 'x',
      ...(asks(reg, 'shell', { command }) ? { forceReprompt: true } : {}),
    });
    const safe = await escalator.requestPermission(request('safe', 'ls'));
    expect(safe.approved).toBe(true);
    // A person's earlier "allow shell that deletes for this run" does not stand for it.
    void escalator.requestPermission(request('risky', 'rm -rf build'));
    await new Promise((r) => setImmediate(r));
    expect(asked).toEqual(['risky']);
  });

  it('where a jail works, a risky command is not forced to ask again: the jail is not weakened', async () => {
    const reg = registry({}, async () => 'bwrap');
    await jailOf(reg).prepare('sh', ['-c', 'ls'], { cwd: ws, offline: false });
    expect(asks(reg, 'shell', { command: 'rm -rf build' })).toBe(false);
  });

  it('"ask" asks about every command, a harmless one included, jail or not', () => {
    for (const reg of [registry({ commands: 'ask' }), registry({ commands: 'ask' }, async () => 'bwrap')]) {
      expect(asks(reg, 'shell', { command: 'ls' })).toBe(true);
      expect(asks(reg, 'run_code', { language: 'nodejs', code: 'console.log(1)' })).toBe(true);
    }
    // And it runs once the person has said yes: the same scrubbed run.
  });

  it('"ask" asks in auto mode, where a safe call otherwise goes ahead', async () => {
    const reg = registry({ commands: 'ask' });
    const escalator = new PermissionEscalator(600_000, true, false, true);
    const asked: string[] = [];
    escalator.on('permission:user-required', (r: PermissionRequest) => asked.push(r.id));
    void escalator.requestPermission({
      id: 'ls', requestedBy: 't3', parentT2Id: 't2', toolName: 'shell', input: { command: 'ls' }, isDangerous: true,
      risk: assessRisk('shell', { command: 'ls' }, ws), subtaskContext: 'x', sectionContext: 'x',
      ...(asks(reg, 'shell', { command: 'ls' }) ? { forceReprompt: true } : {}),
    });
    await new Promise((r) => setImmediate(r));
    expect(asked).toEqual(['ls']);
  });

  it('with the jail off, nothing changes: no extra asking', () => {
    expect(asks(registry({ processJail: 'off' }), 'shell', { command: 'rm -rf build' })).toBe(false);
  });
});

describe('"Never run commands"', () => {
  it('refuses shell and run_code on every machine, jail or none, and still runs git', async () => {
    for (const detect of [noJail, async () => 'bwrap' as const]) {
      const reg = registry({ commands: 'never' }, detect);
      await expect(reg.execute('shell', { command: 'echo hi' }, exec)).rejects.toThrow(/Never run commands.*Settings → Commands|Settings → Commands.*Never run commands/);
      await expect(reg.execute('run_code', { language: 'nodejs', code: 'console.log(1)' }, exec)).rejects.toThrow(/Never run commands/);
    }
    // Git is not one of the commands it speaks of.
    const git = await jailOf(registry({ commands: 'never' })).prepare('git', ['--version'], { cwd: ws, offline: false, keepGit: true, confinesItself: true });
    expect(git.ok).toBe(true);
  });
});

describe('old config values keep their meaning', () => {
  const tools = (t: Record<string, unknown>) => CascadeConfigSchema.parse({ providers: [], tools: t }).tools;

  it('a config from before the setting reads as the new default, whatever processJail said', () => {
    expect(tools({}).commands).toBe('sandboxed');
    for (const processJail of ['auto', 'bwrap', 'sandbox-exec', 'off']) {
      const t = tools({ processJail });
      expect(t.processJail).toBe(processJail);
      expect(t.commands).toBe('sandboxed');
    }
  });

  it('an unknown value is refused by the schema and read as the default by the code', () => {
    expect(() => tools({ commands: 'yes' })).toThrow();
    expect(commandsMode('yes')).toBe('sandboxed');
    expect(commandsMode(undefined)).toBe('sandboxed');
    expect(commandsMode('never')).toBe('never');
  });

  it('"auto" runs unjailed where no jail works, "off" stays unscrubbed, "bwrap" still requires bubblewrap', async () => {
    const run = (processJail: string) => jailOf(registry({ processJail })).prepare('sh', ['-c', 'ls'], { cwd: ws, offline: false });
    process.env['GROQ_API_KEY'] = 'scrubbed-unless-off';
    try {
      const auto = await run('auto');
      expect(auto.ok && auto.launch.unsandboxed).toBe(true);
      expect(auto.ok && auto.launch.env['GROQ_API_KEY']).toBeUndefined();
      const off = await run('off');
      expect(off.ok && off.launch.env['GROQ_API_KEY']).toBe('scrubbed-unless-off');
      const bwrap = await run('bwrap');
      expect(bwrap.ok).toBe(false);
      expect(!bwrap.ok && bwrap.reason).toMatch(/"bwrap", which is not available/);
    } finally { delete process.env['GROQ_API_KEY']; }
  });
});

describe('the one-time notice', () => {
  const memory = (): NoticeStore & { marks: number } => {
    let seen = false;
    return { marks: 0, seen: () => seen, mark() { seen = true; this.marks++; } };
  };

  it('is said once, the first time a command runs with no jail, and not again', async () => {
    const store = memory();
    const reg = registry({}, noJail, () => takeUnsandboxedNotice(store));
    const first = await reg.execute('shell', { command: 'echo one' }, exec);
    expect(first).toContain('one');
    expect(first).toContain('Commands run without a sandbox on this computer. Cascade removes your API keys from their environment and asks before risky ones. Change this in Settings → Commands.');
    const second = await reg.execute('shell', { command: 'echo two' }, exec);
    expect(second).not.toContain('without a sandbox');
    expect(store.marks).toBe(1);
  });

  it('a command that is refused does not use it up, and a jailed machine never sees it', async () => {
    const store = memory();
    const reg = registry({}, noJail, () => takeUnsandboxedNotice(store));
    await expect(reg.execute('shell', { command: 'cat .env' }, exec)).rejects.toThrow();
    expect(store.seen()).toBe(false);
    const jailed = await jailOf(registry({}, async () => 'bwrap', () => takeUnsandboxedNotice(store))).prepare('sh', ['-c', 'ls'], { cwd: ws, offline: false });
    if (jailed.ok) await jailed.launch.done?.();
    expect(store.seen()).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('a command stopped with no result does not use it up: nothing would carry it to the person (Codex on #398)', async () => {
    const store = memory();
    const reg = registry({}, noJail, () => takeUnsandboxedNotice(store));
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    await expect(reg.execute('shell', { command: 'sleep 5' }, { ...exec, signal: stop.signal })).rejects.toThrow(/stopped/);
    expect(store.seen()).toBe(false);
    expect(await reg.execute('shell', { command: 'echo one' }, exec)).toContain('without a sandbox');
    expect(store.seen()).toBe(true);
  });

  it('is remembered on disk by the CLI\'s store, and by a store of the host\'s own', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-notice-'));
    try {
      const a = fileNoticeStore(() => dir);
      expect(takeUnsandboxedNotice(a)).toBe(UNSANDBOXED_NOTICE);
      // A new process: a new store over the same folder.
      expect(takeUnsandboxedNotice(fileNoticeStore(() => dir))).toBeNull();
      expect(JSON.parse(fsSync.readFileSync(path.join(dir, 'notices.json'), 'utf8'))).toEqual({ unsandboxedCommands: true });
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
    const host = memory();
    expect(takeUnsandboxedNotice(host)).toBe(UNSANDBOXED_NOTICE);
    expect(takeUnsandboxedNotice(host)).toBeNull();
  });
});
