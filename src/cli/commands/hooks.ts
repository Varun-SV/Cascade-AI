// ─────────────────────────────────────────────
//  Cascade AI — `cascade hooks` (your own commands around tools and tasks)
// ─────────────────────────────────────────────

import chalk from 'chalk';
import { ConfigManager } from '../../config/index.js';
import { HOOK_EVENTS, type HookEvent } from '../../hooks/index.js';
import type { HookDefinition } from '../../types.js';

const WHEN: Record<HookEvent, string> = {
  preToolUse: 'before a tool (failing stops it)',
  postToolUse: 'after a tool',
  preTask: 'before a task (failing stops it)',
  postTask: 'after a task',
};

function fail(message: string): void {
  console.log(chalk.red(`\n  ${message}\n`));
  process.exitCode = 1;
}

/** Every hook with the number `remove` takes, in the order they are listed. */
function numbered(hooks: Partial<Record<HookEvent, HookDefinition[]>>): Array<{ event: HookEvent; index: number; hook: HookDefinition }> {
  return HOOK_EVENTS.flatMap((event) => (hooks[event] ?? []).map((hook, index) => ({ event, index, hook })));
}

export async function hooksListCommand(workspace = process.cwd()): Promise<void> {
  const cm = new ConfigManager(workspace);
  await cm.load();
  const all = numbered(cm.getConfig().hooks ?? {});
  if (!all.length) {
    console.log(chalk.dim('\n  No hooks in this project. Add one:\n'));
    console.log('    cascade hooks add postToolUse "npm run lint --silent" --tools file_write,file_edit\n');
    return;
  }
  console.log(chalk.magenta('\n  ◈ Hooks in this project\n'));
  all.forEach(({ event, hook }, i) => {
    const only = hook.tools?.length ? chalk.dim(`  only for ${hook.tools.join(', ')}`) : '';
    console.log(`  ${chalk.bold(String(i + 1))}  ${WHEN[event]}${only}`);
    console.log(`     ${hook.name ? `${hook.name}: ` : ''}${chalk.cyan(hook.command)}`);
  });
  console.log();
}

export async function hooksAddCommand(
  event: string, command: string, opts: { tools?: string; name?: string; timeout?: string } = {}, workspace = process.cwd(),
): Promise<void> {
  if (!(HOOK_EVENTS as readonly string[]).includes(event)) { fail(`"${event}" is not one of: ${HOOK_EVENTS.join(', ')}.`); return; }
  if (!command.trim()) { fail('Give the command to run.'); return; }
  const at = event as HookEvent;
  const tools = (opts.tools ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  if (tools.length && !at.endsWith('ToolUse')) { fail('--tools is only for preToolUse and postToolUse.'); return; }
  const seconds = opts.timeout === undefined ? undefined : Number(opts.timeout);
  if (seconds !== undefined && !(seconds > 0 && seconds <= 600)) { fail('--timeout is in seconds, up to 600.'); return; }

  const cm = new ConfigManager(workspace);
  await cm.load();
  const config = cm.getConfig();
  const hook: HookDefinition = {
    ...(opts.name?.trim() ? { name: opts.name.trim() } : {}),
    command,
    ...(tools.length ? { tools } : {}),
    ...(seconds !== undefined ? { timeout: seconds * 1000 } : {}),
  };
  config.hooks = { ...config.hooks, [at]: [...(config.hooks?.[at] ?? []), hook] };
  await cm.updateConfig(config);
  console.log(chalk.green(`\n  ✓ Runs ${WHEN[at]}: ${command}`));
  console.log(chalk.dim('  It runs as you, outside the sandbox agents\' commands run in. If agents may change this\n  project, keep a script it calls somewhere else.\n'));
}

export async function hooksRemoveCommand(number: string, workspace = process.cwd()): Promise<void> {
  const cm = new ConfigManager(workspace);
  await cm.load();
  const config = cm.getConfig();
  const found = numbered(config.hooks ?? {})[Number(number) - 1];
  if (!found) { fail(`There is no hook ${number}. \`cascade hooks list\` numbers them.`); return; }
  config.hooks = { ...config.hooks, [found.event]: config.hooks[found.event]!.filter((_, i) => i !== found.index) };
  await cm.updateConfig(config);
  console.log(chalk.green(`\n  ✓ Removed: ${found.hook.command}\n`));
}
