// ─────────────────────────────────────────────
//  Cascade AI — `cascade providers`: the ones that came with a project
// ─────────────────────────────────────────────

import readline from 'node:readline';
import chalk from 'chalk';
import { describeProvider } from '../../config/held-providers.js';
import { ConfigManager } from '../../config/index.js';

const WHY = 'A cloned project can ship these. Allowed, your prompts and files go to them, and so does an API key for that provider from your environment.';

export type HeldAnswer = 'allow' | 'remove' | 'later';

/** What was typed, as an answer: anything unclear leaves the question for next time. */
export function readAnswer(typed: string): HeldAnswer {
  const t = typed.trim().toLowerCase();
  return /^(a|allow)$/.test(t) ? 'allow' : /^(r|remove)$/.test(t) ? 'remove' : 'later';
}

function ask(question: string): Promise<HeldAnswer> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    // Ended without an answer (Ctrl-D, Ctrl-C): left for next time.
    rl.on('close', () => resolve('later'));
    rl.question(question, (typed) => { resolve(readAnswer(typed)); rl.close(); });
  });
}

/** As the terminal starts, before anything calls a model: ask about the providers that came with the project. */
export async function askAboutHeldProviders(cm: ConfigManager, answer: (question: string) => Promise<HeldAnswer> = ask): Promise<void> {
  const held = cm.getHeldProviders();
  if (!held.length) return;
  console.log(chalk.yellow('  This project came with its own model providers:'));
  for (const p of held) console.log(`    • ${describeProvider(p)}`);
  console.log(chalk.gray(`  ${WHY}`));
  const said = await answer(`  ${chalk.green('[a]')} allow   ${chalk.red('[r]')} remove   [Enter] ask me next time: `);
  if (said !== 'later') await cm.answerHeldProviders(said === 'allow');
}

export async function providersCommand(action: string | undefined, workspace = process.cwd()): Promise<void> {
  if (action !== undefined && !['list', 'allow', 'remove'].includes(action)) {
    console.error(chalk.red(`Unknown action "${action}". Use: cascade providers [list|allow|remove].`));
    process.exitCode = 2;
    return;
  }
  const cm = new ConfigManager(workspace);
  await cm.load();
  const held = cm.getHeldProviders();
  if (!held.length) { console.log(chalk.dim('\n  No providers that came with this project are waiting for your answer.\n')); return; }
  console.log(`\n  ${action === 'allow' ? 'Allowed' : action === 'remove' ? 'Removed' : 'Waiting for your answer'}:`);
  for (const p of held) console.log(`    • ${describeProvider(p)}`);
  if (action === 'allow' || action === 'remove') await cm.answerHeldProviders(action === 'allow');
  else console.log(chalk.gray(`  ${WHY}\n  Answer with: cascade providers allow, or cascade providers remove.`));
  console.log();
}
