// ─────────────────────────────────────────────
//  Cascade AI — `cascade init` Command
// ─────────────────────────────────────────────

import fs from 'node:fs/promises';
import path from 'node:path';
import ora from 'ora';
import chalk from 'chalk';
import { createDefaultCascadeMd } from '../../config/cascade-md.js';
import { createDefaultIgnoreFile } from '../../config/ignore.js';
import { ConfigManager } from '../../config/index.js';
import { projectStateDir, statePath, STATE } from '../../config/project-state.js';
import { applySetup, runSetupWizard } from '../setup/index.js';

/** Where a key can come from without the wizard. */
export const ENV_KEYS_HINT = 'ANTHROPIC_API_KEY, OPENAI_API_KEY or GOOGLE_API_KEY';

/** Whether stdin and stdout are both a terminal, which Ink's interactive screens need. */
export function hasTerminal(stdin: { isTTY?: boolean } = process.stdin, stdout: { isTTY?: boolean } = process.stdout): boolean {
  return stdin.isTTY === true && stdout.isTTY === true;
}

/** Said, on stderr, when `cascade init` is run without a terminal and without --yes. */
export const INIT_NEEDS_TERMINAL =
  `cascade init needs a terminal for its setup wizard. Without one: cascade init --yes (project files and default settings; keys from ${ENV_KEYS_HINT}).`;

export async function initCommand(workspacePath = process.cwd(), opts: { yes?: boolean } = {}): Promise<void> {
  // Ink's wizard crashes ("Raw mode is not supported") without a terminal: said
  // in a line, before anything is written.
  if (!opts.yes && !hasTerminal()) {
    console.error(chalk.red(INIT_NEEDS_TERMINAL));
    process.exit(1);
  }
  const spin = ora({ text: 'Initializing Cascade project…', color: 'magenta', isEnabled: hasTerminal() }).start();

  try {
    // Cascade's own files go in the project's state folder, outside it.
    await fs.mkdir(projectStateDir(workspacePath), { recursive: true });

    // Write CASCADE.md
    const mdPath = path.join(workspacePath, 'CASCADE.md');
    if (!(await fileExists(mdPath))) {
      await createDefaultCascadeMd(workspacePath);
      spin.succeed(chalk.green('Created CASCADE.md'));
    }

    // Write .cascadeignore
    const ignorePath = path.join(workspacePath, '.cascadeignore');
    if (!(await fileExists(ignorePath))) {
      await createDefaultIgnoreFile(workspacePath);
      spin.succeed(chalk.green('Created .cascadeignore'));
    }

    spin.stop();
    console.log();
    console.log(chalk.magenta('  ◈ Cascade AI — Project initialized'));
    console.log();

    // Launch interactive setup wizard to configure providers and models
    const configPath = statePath(workspacePath, STATE.config);
    if (await fileExists(configPath)) {
      console.log(chalk.yellow(`  ${configPath} already exists — launching wizard to reconfigure.`));
      console.log();
    }

    if (opts.yes) {
      // No wizard: the default settings, saved, and the keys from the environment.
      const cm = new ConfigManager(workspacePath);
      await cm.load();
      await cm.updateConfig({});
      console.log(chalk.green(`  ◈ Saved the default settings in ${configPath}.`));
      console.log(chalk.gray(`  Keys are read from ${ENV_KEYS_HINT}; or run \`cascade init\` in a terminal to set them up.`));
      console.log();
      return;
    }

    const config = await runSetupWizard(workspacePath);

    // Persist config via ConfigManager so all schema defaults are applied
    await applySetup(new ConfigManager(workspacePath), config);

    console.log();
    console.log(chalk.green('  ◈ Setup complete! Run `cascade` to start.'));
    console.log();
  } catch (err) {
    console.error(chalk.red(`Init failed: ${err instanceof Error ? err.message : String(err)}`));
    process.exit(1);
  }
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}
