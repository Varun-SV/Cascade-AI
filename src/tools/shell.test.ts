import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ShellTool, stopsCascade } from './shell.js';

function run(tool: ShellTool, command: string): Promise<string> {
  return tool.execute({ command }, { tierId: 'T3', sessionId: 's' });
}

describe('ShellTool allowlist', () => {
  it('allows exact first-token match', async () => {
    const tool = new ShellTool(['echo']);
    await expect(run(tool, 'echo hello')).resolves.toContain('hello');
  });

  it('rejects prefix-only first-token (npm-foo vs npm)', async () => {
    const tool = new ShellTool(['npm']);
    await expect(run(tool, 'npm-foo install')).rejects.toThrow(/allowlist/i);
  });

  it('rejects commands with shell metacharacters when allowlist active', async () => {
    const tool = new ShellTool(['echo']);
    await expect(run(tool, 'echo hi ; ls')).rejects.toThrow(/metacharacters/i);
    await expect(run(tool, 'echo hi && ls')).rejects.toThrow(/metacharacters/i);
    await expect(run(tool, 'echo $(whoami)')).rejects.toThrow(/metacharacters/i);
    await expect(run(tool, 'echo `whoami`')).rejects.toThrow(/metacharacters/i);
  });

  it('blocks builtin dangerous patterns regardless of allowlist', async () => {
    const tool = new ShellTool();
    await expect(run(tool, 'rm -rf /')).rejects.toThrow(/dangerous/i);
    await expect(run(tool, 'mkfs.ext4 /dev/sda1')).rejects.toThrow(/dangerous/i);
  });

  it('blocks dangerous variants (reversed flags, extra whitespace, fork bomb)', async () => {
    const tool = new ShellTool();
    await expect(run(tool, 'rm -fr  ~')).rejects.toThrow(/dangerous/i);
    await expect(run(tool, 'rm  -rf  /')).rejects.toThrow(/dangerous/i);
    await expect(run(tool, ':(){ :|:& };:')).rejects.toThrow(/dangerous/i);
  });

  it('does not block benign relative deletes', async () => {
    const tool = new ShellTool(['rm']);
    // Targets a relative path, not / ~ or $HOME — should pass validation.
    await expect(run(tool, 'rm -rf ./does-not-exist-xyz')).resolves.toBeDefined();
  });

  it('blocks blocklisted substrings case-insensitively', async () => {
    const tool = new ShellTool([], ['SECRET']);
    await expect(run(tool, 'echo $secret')).rejects.toThrow(/blocklist/i);
  });

  it('reports the rejected token in the error message', async () => {
    const tool = new ShellTool(['git']);
    await expect(run(tool, 'gitlab-runner status')).rejects.toThrow(/gitlab-runner/);
  });
});

describe('ShellTool — stopping', () => {
  it('stops a running command when its call is cancelled', async () => {
    const tool = new ShellTool();
    const stop = new AbortController();
    const started = Date.now();
    setTimeout(() => stop.abort(), 100);
    await tool.execute({ command: 'sleep 5' }, { tierId: 'T3', sessionId: 's', signal: stop.signal } as never).catch(() => 'stopped');
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it.skipIf(process.platform === 'win32')("a command's own interrupt never reaches Cascade: it runs in a process group of its own", async () => {
    let interrupted = 0;
    const onInt = () => { interrupted += 1; };
    process.on('SIGINT', onInt);
    try {
      // kill 0 signals the whole process group the command is in.
      await new ShellTool().execute({ command: 'kill -INT 0; sleep 0.2; echo after' }, { tierId: 'T3', sessionId: 's' } as never);
      await new Promise((r) => setTimeout(r, 200));
      expect(interrupted).toBe(0);
    } finally { process.off('SIGINT', onInt); }
  });

  it.skipIf(process.platform === 'win32')('a timeout stops the command and everything it started', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-tree-'));
    const marker = path.join(dir, 'still-running');
    const started = Date.now();
    const out = await new ShellTool().execute({ command: `(sleep 1; touch ${marker}) & sleep 30`, timeout: 300 }, { tierId: 'T3', sessionId: 's' } as never);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(out).toMatch(/stopped after 0s: it timed out/);
    await new Promise((r) => setTimeout(r, 1500));
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('a command that waits for input gets end-of-input rather than hanging', async () => {
    const started = Date.now();
    await new ShellTool().execute({ command: process.platform === 'win32' ? 'more' : 'cat', timeout: 10_000 }, { tierId: 'T3', sessionId: 's' } as never);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe('stopsCascade: commands that would end Cascade itself', () => {
  it('by its program name, on Windows and POSIX', () => {
    for (const c of [
      'taskkill /F /IM node.exe', 'taskkill /im node.exe /t /f', 'TASKKILL /IM "node.exe" /F',
      'Stop-Process -Name node -Force', 'Get-Process node | Stop-Process', 'spps -Name node',
      'pkill node', 'pkill -9 node', 'killall node', 'killall -q nodejs',
      "wmic process where name='node.exe' delete",
    ]) expect(stopsCascade(c), c).toBe(true);
  });
  it('by its own or its parent\'s process id', () => {
    expect(stopsCascade('kill -9 4242', [4242, 77])).toBe(true);
    expect(stopsCascade('taskkill /PID 77 /F', [4242, 77])).toBe(true);
    expect(stopsCascade('Stop-Process -Id 4242', [4242, 77])).toBe(true);
  });
  it('but not another program, another pid, or a word that only looks like it', () => {
    for (const c of [
      'taskkill /IM python.exe /F', 'pkill -f uvicorn', 'kill 12345', 'taskkill /PID 999 /F',
      'node server.js', 'npm run kill-port', 'kill %1', 'npx kill-port 3000',
    ]) expect(stopsCascade(c, [4242, 77]), c).toBe(false);
  });
  it('reads a long command in linear time (CodeQL on 53bc237)', () => {
    const t = Date.now();
    expect(stopsCascade(`pkill${' -- --'.repeat(50_000)}x`, [4242, 77])).toBe(false);
    expect(stopsCascade(`pkill${' -9'.repeat(20_000)} node`, [4242, 77])).toBe(true);
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('is refused before it runs, with a way to do what was meant', async () => {
    await expect(new ShellTool().execute({ command: 'taskkill /F /IM node.exe' }, { tierId: 'T3', sessionId: 's' } as never))
      .rejects.toThrow(/would stop Cascade itself.*by its own process id, or by the port/);
  });
});

describe('the blocklist matches where a command starts (a script that said "format" was refused)', () => {
  it('blocks an entry run as a command, however it is reached', async () => {
    const { blocklistHit } = await import('./shell.js');
    for (const cmd of ['format C:', 'ls; format C:', 'echo ok && sudo rm -rf build', "trap 'rm -rf \"$d\"' EXIT", 'find . -name x -exec rm -rf {} \;', 'xargs rm -rf < list', 'bash -c "rm -rf out"', 'x=$(rm -rf tmp)',
      // Codex on #403: a path, an assignment, a wrapper's options.
      '/bin/rm -rf build', 'TMPDIR=/tmp rm -rf build', 'env TMPDIR=/tmp rm -rf build', 'sudo -u root rm -rf build', 'timeout 10 rm -rf build', '/usr/bin/env -i rm -rf build',
      // Codex on #403: after control-flow keywords.
      'if true; then rm -rf build; fi', 'for d in build; do rm -rf "$d"; done', 'while x; do sudo rm -rf y; done']) {
      const entry = /format/.test(cmd) ? 'format' : /sudo rm/.test(cmd) ? 'sudo rm' : 'rm -rf';
      expect(blocklistHit(cmd, entry), cmd).toBe(true);
    }
  });
  it('does not block a command that only mentions it', async () => {
    const { blocklistHit } = await import('./shell.js');
    expect(blocklistHit(`python - <<'PY'\nprint("{} rows".format(n))\nPY`, 'format')).toBe(false);
    expect(blocklistHit('grep -n "table format" README.md', 'format')).toBe(false);
    expect(blocklistHit('prettier --check src/formatter.ts', 'format')).toBe(false);
    expect(blocklistHit('echo "do not rm -rfx this"', 'rm -rf')).toBe(false);
  });
});

describe('a blocklist entry a person adds still matches anywhere', () => {
  it('blocks a mention of it; the built-in "format" only blocks the command', async () => {
    const { ShellTool } = await import('./shell.js');
    const tool = new ShellTool([], ['SECRET', 'format']);
    await expect(tool.execute({ command: 'echo $secret' }, { tierId: 't', sessionId: 's', requireApproval: false } as never)).rejects.toThrow(/blocklist/i);
    await expect(tool.execute({ command: 'format C:' }, { tierId: 't', sessionId: 's', requireApproval: false } as never)).rejects.toThrow(/blocklist/i);
    await expect(tool.execute({ command: 'echo "{}".format' }, { tierId: 't', sessionId: 's', requireApproval: false } as never)).resolves.toBeDefined();
  });
});

describe('the blocklist check takes linear time (Codex on #403: a crafted command stalled the regex)', () => {
  it('answers at once for long wrapper-option chains', async () => {
    const { blocklistHit } = await import('./shell.js');
    const crafted = 'env ' + '-u env '.repeat(5000) + 'printf ok';
    const t0 = Date.now();
    expect(blocklistHit(crafted, 'rm -rf')).toBe(false);
    expect(blocklistHit(crafted + '; rm -rf x', 'rm -rf')).toBe(true);
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

describe('rm -rf stays a substring match: every form of it is blocked (Codex on #403)', () => {
  it('blocks combined flags and a leading redirection; format is blocked after one too', async () => {
    const { ShellTool } = await import('./shell.js');
    const tool = new ShellTool([], ['rm -rf', 'sudo rm', 'format', 'mkfs']);
    const run = (command: string) => tool.execute({ command }, { tierId: 't', sessionId: 's', requireApproval: false } as never);
    await expect(run('rm -rfv build')).rejects.toThrow(/blocklist/i);
    await expect(run('2>/dev/null rm -rf build')).rejects.toThrow(/blocklist/i);
    await expect(run('2>/dev/null format C:')).rejects.toThrow(/blocklist/i);
    await expect(run('echo "{} rows".format')).resolves.toBeDefined();
  });
});

describe('format named as a Windows executable is still blocked (Codex on #403)', () => {
  it('blocks format.com, FORMAT.EXE and a backslash path', async () => {
    const { blocklistHit } = await import('./shell.js');
    for (const cmd of ['format.com D: /Q', 'FORMAT.EXE D:', 'C:\\Windows\\System32\\format.com D: /Q', '"C:\\Windows\\System32\\format.com" D:']) {
      expect(blocklistHit(cmd, 'format'), cmd).toBe(true);
    }
    expect(blocklistHit('python -c "print(1)" > formatted.txt', 'format')).toBe(false);
  });
});

describe('format run through a Windows interpreter is still blocked (Codex on #403)', () => {
  it('blocks cmd /c, cmd /k, powershell -Command and wsl', async () => {
    const { blocklistHit } = await import('./shell.js');
    for (const cmd of ['cmd /c format D: /Q', 'cmd.exe /k format D:', 'CMD /S /C format D:', 'powershell -Command format D:', 'pwsh -c format D:']) {
      expect(blocklistHit(cmd, 'format'), cmd).toBe(true);
    }
    expect(blocklistHit('cmd /c dir', 'format')).toBe(false);
  });
});

describe('a redirection written apart from its target is skipped (Codex on #403)', () => {
  it('blocks format after > NUL, 2> err.txt and < in.txt', async () => {
    const { blocklistHit } = await import('./shell.js');
    for (const cmd of ['cmd /c > NUL format D:', '2> err.txt format D:', '< in.txt format D:', '>> log format D:']) {
      expect(blocklistHit(cmd, 'format'), cmd).toBe(true);
    }
  });
});

describe('ShellTool — the working directory is the workspace\'s', () => {
  it('resolves a relative cwd inside the workspace, not the process directory', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-shellcwd-'));
    try {
      fs.mkdirSync(path.join(root, 'sub'));
      const tool = new ShellTool();
      tool.setWorkspaceRoot(root);
      const ctx = { tierId: 'T3', sessionId: 's' };
      expect((await tool.execute({ command: 'pwd', cwd: '.' }, ctx)).trim()).toContain(fs.realpathSync(root));
      expect((await tool.execute({ command: 'pwd', cwd: 'sub' }, ctx)).trim()).toContain(path.join(fs.realpathSync(root), 'sub'));
      expect((await tool.execute({ command: 'pwd' }, ctx)).trim()).toContain(fs.realpathSync(root));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('says a folder that does not exist, and where the workspace is', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-shellcwd-'));
    try {
      const tool = new ShellTool();
      tool.setWorkspaceRoot(root);
      await expect(tool.execute({ command: 'pwd', cwd: '/workspace-that-is-not-here' }, { tierId: 'T3', sessionId: 's' }))
        .rejects.toThrow(/Working directory \/workspace-that-is-not-here does not exist\. The workspace is .*leave cwd out/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
