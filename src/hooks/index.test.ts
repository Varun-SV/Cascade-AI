import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ToolRegistry } from '../tools/registry.js';
import { BaseTool } from '../tools/base.js';
import type { ToolExecuteOptions } from '../types.js';
import { HooksRunner } from './index.js';

// These tests run real child processes. They're POSIX-only. Skip on Windows
// because cmd.exe has different semantics for the shell injection pattern.
const describePosix = process.platform === 'win32' ? describe.skip : describe;

describePosix('HooksRunner env-var shell injection', () => {
  it('neutralizes $(command) payloads that arrive via env vars', async () => {
    const runner = new HooksRunner({
      preTask: [{
        name: 'echo-prompt',
        command: 'echo "prompt=$CASCADE_PROMPT"',
      }],
    });
    // If values were interpolated into the command string, `$(whoami)` would
    // execute and leak the current user. With execFile + env-only the literal
    // text round-trips instead.
    const result = await runner.runPreTask('hello $(whoami)');
    expect(result.success).toBe(true);
    expect(result.output).toContain('$(whoami)');
    expect(result.output).not.toMatch(/^prompt=hello [a-z0-9_]+$/m);
  });

  it('strips control characters from env values', async () => {
    const runner = new HooksRunner({
      preTask: [{
        name: 'echo-prompt',
        command: 'printf "%s" "$CASCADE_PROMPT"',
      }],
    });
    const result = await runner.runPreTask('line1\nline2\x00tail');
    expect(result.success).toBe(true);
    // \n and \x00 both get replaced with a single space
    expect(result.output).toBe('line1 line2 tail');
  });

  it('reports errors when the hook exits non-zero', async () => {
    const runner = new HooksRunner({
      preTask: [{ name: 'fail', command: 'exit 7' }],
    });
    const result = await runner.runPreTask('anything');
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it('runs hooks in order and concatenates output', async () => {
    const runner = new HooksRunner({
      preTask: [
        { name: 'a', command: 'echo one' },
        { name: 'b', command: 'echo two' },
      ],
    });
    const result = await runner.runPreTask('anything');
    expect(result.success).toBe(true);
    expect(result.output.split('\n')).toEqual(['one', 'two']);
  });
});

const made: string[] = [];
const folder = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-hooks-'))); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describePosix('what a hook gets and how it ends', () => {
  it('gets the whole call as JSON on its input, and the file it is about by name', async () => {
    const runner = new HooksRunner({ preToolUse: [{ command: 'cat; printf " %s" "$CASCADE_PATH"' }] });
    const long = 'x'.repeat(50);
    const { output } = await runner.runPreToolUse('file_write', { path: 'src/a.ts', content: long }, { localOnly: true });
    const [json, name] = [output.slice(0, output.lastIndexOf(' ')), output.slice(output.lastIndexOf(' ') + 1)];
    expect(JSON.parse(json)).toEqual({ event: 'preToolUse', tool: 'file_write', input: { path: 'src/a.ts', content: long }, path: 'src/a.ts', local_only: true });
    expect(name).toBe('src/a.ts');
  });

  it('runs in the project, only for the tools it names', async () => {
    const dir = folder();
    const runner = new HooksRunner({ postToolUse: [{ command: 'pwd', tools: ['mcp__github__*', 'shell'] }] }, dir);
    expect((await runner.runPostToolUse('shell', '')).output).toBe(dir);
    expect((await runner.runPostToolUse('mcp__github__create_issue', '')).output).toBe(dir);
    expect((await runner.runPostToolUse('file_read', '')).output).toBe('');
  });

  it('is stopped, with what it started, when it takes too long or the run is cancelled', async () => {
    const dir = folder();
    const command = '(sleep 1; touch late) & sleep 30';
    const slow = await new HooksRunner({ preTask: [{ name: 'slow', command, timeout: 100 }] }, dir).runPreTask('x');
    expect(slow).toMatchObject({ success: false, error: expect.stringContaining('"slow" took longer than 0.1 s') });
    const run = new AbortController();
    const going = new HooksRunner({ preTask: [{ command }] }, dir).runPreTask('x', { signal: run.signal });
    setTimeout(() => run.abort(), 100);
    expect((await going).error).toContain('cancelled');
    await new Promise((r) => setTimeout(r, 1300));
    expect(fs.existsSync(path.join(dir, 'late'))).toBe(false);
  });

  it('is not undone by one that prints for ever or never reads its input', async () => {
    const runner = new HooksRunner({ preTask: [{ command: 'yes | head -c 200000' }] });
    const { success, output } = await runner.runPreTask('y'.repeat(300_000));
    expect(success).toBe(true);
    expect(output.length).toBeLessThanOrEqual(8000);
  });
});

describePosix('hooks around a tool call', () => {
  class Note extends BaseTool {
    readonly name = 'note';
    readonly description = 'writes a note';
    readonly inputSchema = { type: 'object', properties: {} };
    calls = 0;
    async execute(input: Record<string, unknown>): Promise<string> { this.calls++; if (input['fail']) throw new Error('no ink'); return 'written'; }
  }
  const options = { tierId: 'T3', sessionId: 's', requireApproval: false } as ToolExecuteOptions;
  const setup = (hooks: ConstructorParameters<typeof HooksRunner>[0]) => {
    const dir = folder();
    const registry = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false }, dir);
    const note = new Note();
    registry.register(note);
    registry.setHooks(new HooksRunner(hooks, dir));
    return { registry, note, dir };
  };

  it('stops the tool when the one before it fails, and says why', async () => {
    const t = setup({ preToolUse: [{ name: 'guard', command: 'echo "not on a Friday"; exit 1' }] });
    await expect(t.registry.execute('note', {}, options)).rejects.toThrow('note was not run: the user\'s hook "guard" exited with 1: not on a Friday');
    expect(t.note.calls).toBe(0);
  });

  it('adds what the one after it says only when that fails', async () => {
    const fine = setup({ postToolUse: [{ command: 'echo all good' }] });
    expect(await fine.registry.execute('note', {}, options)).toBe('written');
    const lint = setup({ postToolUse: [{ name: 'lint', command: 'echo "line 3: missing semicolon" >&2; exit 2' }] });
    expect(await lint.registry.execute('note', {}, options)).toBe('written\n\n[The user\'s hook after this call "lint" exited with 2: line 3: missing semicolon]');
  });

  it('tells the one after it of a tool that failed, and keeps the tool\'s own error', async () => {
    const t = setup({ postToolUse: [{ command: 'printf "%s" "$CASCADE_ERROR" > seen; exit 1' }] });
    await expect(t.registry.execute('note', { fail: true }, options)).rejects.toThrow('no ink');
    expect(fs.readFileSync(path.join(t.dir, 'seen'), 'utf8')).toBe('no ink');
  });
});
