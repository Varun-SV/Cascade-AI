// ─────────────────────────────────────────────
//  Cascade AI — Code Interpreter Tool
// ─────────────────────────────────────────────

import fs from 'node:fs';
import path from 'node:path';
import { statePath, STATE } from '../config/project-state.js';
import { execSync } from 'node:child_process';
import { runInOwnGroup } from './shell.js';
import { randomUUID } from 'node:crypto';
import type { ToolExecuteOptions } from '../types.js';
import { BaseTool } from './base.js';
import type { ProcessJail } from './jail/process-jail.js';
import { assessRisk } from '../core/permissions/risk.js';

/** Detect the first available command from a candidate list. Returns null if none found. */
function detectCommand(candidates: string[]): string | null {
  for (const cmd of candidates) {
    try {
      // `where` on Windows, `which` on Unix — both exit non-zero if not found
      const which = process.platform === 'win32' ? 'where' : 'which';
      execSync(`${which} ${cmd}`, { stdio: 'ignore' });
      return cmd;
    } catch {
      // command not found, try next
    }
  }
  return null;
}

// Detect Python and Node at module load time to avoid repeated PATH scans
const PYTHON_CMD = detectCommand(['python3', 'python']);
const NODE_CMD = detectCommand(['node']);

export class CodeInterpreterTool extends BaseTool {
  readonly name = 'run_code';
  readonly description = 'Execute a Python or Node.js script to perform complex tasks (data processing, file conversion, etc.). The script is automatically cleaned up after execution.';
  readonly inputSchema = {
    type: 'object',
    properties: {
      language: { type: 'string', enum: ['python', 'nodejs'], description: 'Programming language of the script' },
      code: { type: 'string', description: 'The complete source code to execute' },
      args: { type: 'array', items: { type: 'string' }, description: 'Command line arguments for the script' },
    },
    required: ['language', 'code'],
  };

  isDangerous(): boolean { return true; }

  /** As the shell tool's: asked every time under "Always ask first", or when risky with no jail behind it. */
  forApproval(input: Record<string, unknown>): { input: Record<string, unknown>; alwaysAsk: boolean } {
    let risky = true;
    try { risky = assessRisk('run_code', input, this.workspaceRoot).level === 'risky'; } catch { /* unchecked counts as risky */ }
    return { input, alwaysAsk: this.jail?.asksFirst(risky) ?? false };
  }

  async execute(input: Record<string, unknown>, options: ToolExecuteOptions): Promise<string> {
    const language = input['language'] as 'python' | 'nodejs';
    const code = input['code'] as string;
    const args = (input['args'] as string[]) ?? [];

    // Resolve interpreter command
    let cmdPrefix: string;
    if (language === 'python') {
      if (!PYTHON_CMD) {
        return [
          'Error: Python interpreter not found.',
          'Please install Python and ensure it is in your PATH.',
          'Tried: python3, python',
        ].join('\n');
      }
      cmdPrefix = PYTHON_CMD;
    } else {
      if (!NODE_CMD) {
        return [
          'Error: Node.js interpreter not found.',
          'Please install Node.js and ensure it is in your PATH.',
          'Tried: node',
        ].join('\n');
      }
      cmdPrefix = NODE_CMD;
    }

    // The script goes in the project's scratch folder, outside the project;
    // the jail mounts it back for the command (jail/process-jail.ts).
    const tmpDir = statePath(this.workspaceRoot, STATE.tmp);
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }

    const extension = language === 'python' ? 'py' : 'js';
    const fileName = `intp_${randomUUID().slice(0, 8)}.${extension}`;
    const filePath = path.join(tmpDir, fileName);

    // 1. Write the script. It is removed however this call ends — a jail
    //    that refuses or fails to prepare included: a local-only subtask's
    //    script can hold what it read, and the folder is one later commands
    //    see.
    fs.writeFileSync(filePath, code, 'utf-8');
    let prepared: Awaited<ReturnType<ProcessJail['prepare']>> | undefined;
    let output: string;
    try {
      // 2. Execute via execFile with an argv array — the interpreter and its
      //    arguments are passed directly to the OS, never through a shell, so a
      //    value like `"; rm -rf ~ #` in `args` is an inert string rather than a
      //    second command. (Previously these were string-interpolated into an
      //    `exec` command line.)
      const execArgs = [filePath, ...args];

      // In the jail, when there is one (jail/process-jail.ts). The script lives
      // under .cascade/tmp, which the jail leaves in view.
      prepared = this.jail
        ? await this.jail.prepare(cmdPrefix, execArgs, { cwd: this.workspaceRoot, offline: options.isOffline?.() === true, text: [code, ...args].join('\n') })
        : undefined;
      if (prepared && !prepared.ok) throw new Error(prepared.reason);
      const launch = prepared?.launch ?? { file: cmdPrefix, args: execArgs, cwd: this.workspaceRoot, env: process.env };

      // 3. Execute
      // In a process group of its own (see shell.ts runInOwnGroup): a script
      // that interrupts its group can't reach Cascade, and a timeout stops
      // what it started too.
      const startMs = Date.now();
      try {
        const ran = await runInOwnGroup({ file: launch.file, args: launch.args }, { cwd: launch.cwd, env: launch.env, timeout: 30000, ...(options.signal ? { signal: options.signal } : {}) });
        const duration = Date.now() - startMs;
        output = ran.timedOut
          ? `Execution timed out after 30s. Consider breaking the task into smaller pieces.\nPartial stdout: ${ran.stdout}\nStderr: ${ran.stderr}`
          : ran.code !== 0
            ? `Execution failed (${duration}ms):\nError: exited with code ${ran.code}\nStderr: ${ran.stderr}\nStdout: ${ran.stdout}`
            : `Execution successful (${duration}ms):\nStdout: ${ran.stdout}\nStderr: ${ran.stderr}`;
      } catch (err) {
        // A cancelled run is reported as a failed execution, as before.
        output = `Execution failed (${Date.now() - startMs}ms):\nError: ${err instanceof Error ? err.message : String(err)}\nStderr: \nStdout: `;
      }
    } finally {
      // 4. Cleanup, before the jail looks for what the command wrote.
      try {
        fs.rmSync(filePath, { force: true });
      } catch (cleanupErr) {
        console.error(`Failed to cleanup interpreter script ${filePath}:`, cleanupErr);
      }
    }
    const note = await prepared?.launch.done?.();
    return note ? `${output}\n\n[note] ${note}` : output;
  }
}
