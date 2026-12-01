// ─────────────────────────────────────────────
//  Cascade AI — CLI Entry Point
// ─────────────────────────────────────────────

import { render } from 'ink';
import { Command } from 'commander';
import React from 'react';
import chalk from 'chalk';
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASCADE_VERSION, DEFAULT_THEME } from '../constants.js';
import { ConfigManager, hasUsableProvider } from '../config/index.js';
import { installServerProxyHook } from './server-proxy.js';
import { Repl } from './repl/index.js';
import { Cascade } from '../core/cascade.js';
import { initCommand } from './commands/init.js';
import { doctorCommand } from './commands/doctor.js';
import { indexCommand } from './commands/index-cmd.js';
import {
  loginCommand, logoutCommand, whoamiCommand, sessionsCommand, sessionShowCommand,
  sessionBranchCommand, sessionRemoveMessageCommand, sessionRenameCommand, sessionDeleteCommand,
  syncPushCommand, syncPullCommand,
} from './commands/cloud.js';
import { workspaceServeCommand, workspaceStatusCommand } from './commands/workspace.js';
import { relayDevicesCommand, relayForgetCommand, relayPairCommand, relayServeCommand } from './commands/relay.js';
import { mcpConnectCommand, mcpListCommand, mcpRemoveCommand } from './commands/mcp.js';
import { updateCommand } from './commands/update.js';
import { dashboardCommand } from './commands/dashboard.js';
import { makeIdentityCommand } from './commands/identity.js';
import { modelsCommand, setModelCommand } from './commands/models.js';
import { exportCommand } from './commands/export.js';
import { linkCommand } from './commands/link.js';
import {
  chatgptAccountsCommand, chatgptExportCommand, chatgptImportCommand, chatgptSigninCommand, chatgptSignoutCommand, chatgptStatusCommand,
} from './commands/chatgpt.js';
import { telemetryCommand } from './commands/telemetry.js';
import { statsCommand } from './commands/stats.js';
import { applySetup, runSetupWizard } from './setup/index.js';
import { McpClient } from '../mcp/client.js';
import { restoreTerminal } from './terminal.js';
import {
  ExitGuard, currentGuard, describe, guardEvents, handOverStopSignal, previousEndingNotice, setCurrentGuard, signalExitCode, wasQuitByUser,
} from './exit-guard.js';
import { onCrashNote } from '../utils/crash-note.js';
import { armFatalReport, takeFatalReport } from './fatal-report.js';
import { STATE, statePath } from '../config/project-state.js';

// bin/cascade.js set NODE_ENV only so React loaded its production build (by
// now it has). Cleared before anything reads it, so neither a project's .env
// nor a command the agent runs sees a value the person never set.
if (process.env['CASCADE_CLEAR_NODE_ENV']) {
  delete process.env['NODE_ENV'];
  delete process.env['CASCADE_CLEAR_NODE_ENV'];
}

dotenv.config();

// ── Stale-build detection ─────────────────────────────────────────────
// CASCADE_VERSION is a literal baked into the bundle at build time. When
// running from a repo checkout whose package.json has since moved on
// (pull without rebuild), the compiled dist/ silently runs old code —
// warn instead of letting users chase bugs that are already fixed.
function warnIfBuildIsStale(): void {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    for (const rel of ['..', '../..']) {
      const pkgPath = path.join(here, rel, 'package.json');
      if (!fs.existsSync(pkgPath)) continue;
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { name?: string; version?: string };
      if (pkg.name !== 'cascade-ai') continue;
      if (pkg.version && pkg.version !== CASCADE_VERSION) {
        console.error(
          chalk.yellow(
            `⚠ Stale build: compiled output is v${CASCADE_VERSION} but the source tree is v${pkg.version}.\n` +
            `  Run: npm install && npm run build`,
          ),
        );
      }
      return;
    }
  } catch {
    // Never block startup over a version probe.
  }
}
warnIfBuildIsStale();

// ── Alternate screen buffer (--alt-screen) ───────────────────────────
// Entered before Ink renders; ALWAYS left again on exit — including
// SIGINT/SIGTERM and crashes — so the user's shell is never left inside
// the alt screen with an invisible prompt.
let altScreenActive = false;
function enterAltScreen(): void {
  if (altScreenActive || !process.stdout.isTTY) return;
  process.stdout.write('\x1b[?1049h\x1b[H');
  altScreenActive = true;
}
function leaveAltScreen(): void {
  if (!altScreenActive) return;
  process.stdout.write('\x1b[?1049l');
  altScreenActive = false;
}

// Global cleanup handlers to prevent zombie MCP processes, and to hand the
// terminal back usable.
//
// `exit` is the right hook for both: it fires on a normal return, on an
// uncaught exception, and on an unhandled rejection, so a crash gets the same
// cleanup as a clean quit. An `uncaughtException` handler would be the wrong
// tool — it would have to re-throw or exit explicitly to keep the failure, and
// this needs no say in whether the process dies, only in what it leaves behind.
process.on('exit', (code) => {
  // The REPL's ending, written down: unless something before this already
  // said why, it is the exit code that tells.
  const guard = currentGuard();
  if (guard) {
    if (wasQuitByUser() && code === 0) guard.end({ clean: true, reason: 'You quit Cascade.', code });
    else guard.end({
      clean: false, code,
      reason: code === 0
        ? 'Cascade\'s process ended with nothing left for it to do, without being asked to quit.'
        : `Cascade's process exited with code ${code}.`,
    });
  }
  leaveAltScreen();
  restoreTerminal(process.stdin, process.stdout);
  McpClient.killAllProcesses();
});

/**
 * A stop signal. While the REPL runs, the terminal is in raw mode, so the
 * person's own Ctrl+C reaches it as a key and never as SIGINT: a SIGINT then
 * came from another program, on Windows most often a console Ctrl-C event
 * from a command Cascade itself ran. It is ignored, and said. Any other stop
 * signal ends Cascade, with the reason written down and shown.
 */
function onStopSignal(signal: NodeJS.Signals): void {
  const guard = currentGuard();
  // A command winding down on its own (serving a workspace or a browser) gets the signal.
  if (!guard && handOverStopSignal(signal)) return;
  if (guard && signal === 'SIGINT') {
    guardEvents.emit('notice', 'Cascade was sent an interrupt signal by another program (most likely a command it was running) and carried on. To quit, press Ctrl+C twice or type /exit.');
    return;
  }
  if (guard) {
    guard.end({ clean: false, signal, code: signalExitCode(signal), reason: `It was sent ${signal}: another program or the system asked it to stop.` });
    leaveAltScreen();
    restoreTerminal(process.stdin, process.stdout);
    process.stderr.write(chalk.yellow(`\n  Cascade stopped: it was sent ${signal}. Details: ${guard.path}\n`));
  }
  McpClient.killAllProcesses();
  process.exit(guard ? signalExitCode(signal) : 0);
}
process.on('SIGINT', () => onStopSignal('SIGINT'));
process.on('SIGTERM', () => onStopSignal('SIGTERM'));
process.on('SIGHUP', () => onStopSignal('SIGHUP'));
if (process.platform === 'win32') process.on('SIGBREAK', () => onStopSignal('SIGBREAK'));

/**
 * While the REPL runs: a stray rejection in a background task is written
 * down and shown, and the session goes on. An uncaught exception still ends
 * it (what it left half-done can't be trusted), but says why first.
 */
function guardReplErrors(guard: ExitGuard): void {
  process.on('unhandledRejection', (reason) => {
    const text = guard.survive(reason);
    guardEvents.emit('notice', `An error in a background task was caught, and Cascade carried on: ${text.split('\n')[0]}`);
  });
  process.on('uncaughtException', (err) => {
    guard.end({ clean: false, code: 1, reason: `An error Cascade did not handle: ${describe(err).split('\n')[0]}`, error: describe(err) });
    leaveAltScreen();
    restoreTerminal(process.stdin, process.stdout);
    process.stderr.write(chalk.red(`\n  Cascade stopped because of an error: ${describe(err).split('\n')[0]}\n  Details: ${guard.path}\n`));
    McpClient.killAllProcesses();
    process.exit(1);
  });
}

const program = new Command();

// Commands that only talk to a server still go out through the saved Proxy setting.
installServerProxyHook(program);

program
  .name('cascade')
  .description('Multi-tier AI orchestration CLI')
  .version(CASCADE_VERSION, '-v, --version')
  .option('-p, --prompt <text>', 'Run a single prompt non-interactively')
  .option('-t, --theme <name>', 'Color theme', DEFAULT_THEME)
  .option('-w, --workspace <path>', 'Workspace path', process.cwd())
  .option('-i, --identity <name>', 'Identity name or ID')
  .option('--alt-screen', 'Render in the alternate screen buffer (vim-style; flicker-proof, no native scrollback)')
  .option('--no-color', 'Disable colors')
  .action(async (options) => {
    if (options.prompt) {
      await runHeadless(options.prompt, options);
    } else {
      await startRepl(options);
    }
  });

// Parse --workspace early so the identity subcommand can use the correct path.
// Commander doesn't run the main action before subcommands, so we resolve the
// workspace from argv directly rather than relying on action callbacks.
const workspaceArgIdx = process.argv.findIndex((a) => a === '-w' || a === '--workspace');
const earlyWorkspace =
  workspaceArgIdx !== -1 ? process.argv[workspaceArgIdx + 1] : process.cwd();
program.addCommand(makeIdentityCommand(earlyWorkspace));

program
  .command('init [path]')
  .description('Initialize Cascade in a project directory')
  .action(async (dirPath?: string) => {
    await initCommand(dirPath ?? process.cwd());
  });

program
  .command('doctor')
  .description('Check system configuration and API key availability')
  .action(async () => {
    await doctorCommand();
  });

program
  .command('index [path]')
  .description('Build or refresh the workspace code index (powers the code_search tool)')
  .action(async (dirPath?: string) => {
    await indexCommand(dirPath);
  });

  // ── Cascade Cloud account (optional sign-in) ──
program
  .command('login')
  .description('Sign in to Cascade Cloud to continue your web chats here')
  .option('--server <url>', 'Cloud server URL (or set CASCADE_CLOUD_URL)')
  .action(async (opts: { server?: string }) => {
    await loginCommand(opts);
  });

program
  .command('logout')
  .description('Sign out of Cascade Cloud on this machine')
  .action(async () => {
    await logoutCommand();
  });

program
  .command('whoami')
  .description('Show the signed-in Cascade Cloud account')
  .action(async () => {
    await whoamiCommand();
  });

// ── Your ChatGPT plan, through Sign in with ChatGPT (not Cascade Cloud: that is `login`) ──
const chatgpt = program
  .command('chatgpt')
  .description('Use your ChatGPT plan for eligible requests, through Sign in with ChatGPT (CLI and desktop only)');
chatgpt
  .command('signin')
  .description('Continue with ChatGPT: sign in in your browser and approve plan usage')
  .option('--new', 'Add another ChatGPT account instead of signing in to the active one')
  .option('--account <account>', 'Sign in again to this saved account (number, email or ID)')
  .option('--enable-plan', 'Ask again to approve ChatGPT plan usage (after declining it)')
  .action(async (opts: { new?: boolean; account?: string; enablePlan?: boolean }) => {
    await chatgptSigninCommand(opts);
  });
chatgpt
  .command('signout')
  .description('Sign out of ChatGPT: revoke the session and clear the tokens on this machine')
  .option('--account <account>', 'Sign out of this saved account (default: the active one)')
  .action(async (opts: { account?: string }) => {
    await chatgptSignoutCommand(opts);
  });
chatgpt
  .command('status')
  .description('The active ChatGPT account, whether plan usage is enabled, and when the token expires')
  .action(() => {
    chatgptStatusCommand();
  });
chatgpt
  .command('accounts [action] [account]')
  .description('List your ChatGPT accounts, or switch: accounts use <number|email>')
  .action((action?: string, account?: string) => {
    chatgptAccountsCommand(action, account);
  });
chatgpt
  .command('export')
  .description('Write one account\'s protected credential record, to move it to a machine with no browser')
  .option('--account <account>', 'Which account (default: the active one)')
  .option('--out <file>', 'Where to write it (default: ./cascade-chatgpt-account.json, owner-only)')
  .option('--stdout', 'Print it instead, to pipe over SSH')
  .action((opts: { account?: string; out?: string; stdout?: boolean }) => {
    chatgptExportCommand(opts);
  });
chatgpt
  .command('import <file>')
  .description('Import an exported account on this machine (use - to read stdin); this machine keeps its own host ID')
  .action((file: string) => {
    chatgptImportCommand(file);
  });

// ── This machine's browser, for your cloud runs ──
const relay = program
  .command('relay')
  .description("Let your Cascade Cloud runs use a browser on this machine, with your yes each time");
relay
  .command('pair')
  .description('Register this machine as one of your devices (a key made here; only its public half is sent)')
  .option('--name <name>', 'What to call it (default: the hostname)')
  .action(async (opts: { name?: string }) => {
    await relayPairCommand(opts);
  });
relay
  .command('serve')
  .description('Stay connected, and ask here before any run gets a browser')
  .option('--chromium <path>', "The Chromium to run (default: Playwright's, or CASCADE_RELAY_CHROMIUM)")
  .action(async (opts: { chromium?: string }) => {
    await relayServeCommand(opts);
  });
relay
  .command('devices')
  .description('Your registered devices, and which are online')
  .action(async () => {
    await relayDevicesCommand();
  });
relay
  .command('forget')
  .description('Remove this machine, on the server and here')
  .action(async () => {
    await relayForgetCommand();
  });

// ── A folder on this machine, for your cloud runs ──
const workspaceCmd = program
  .command('workspace')
  .description('Let your Cascade Cloud runs work in a folder on this machine, with your yes each time');
workspaceCmd
  .command('serve [folder]')
  .description('Serve a folder (default: this one) to cloud runs, asking here before each run and each risky call')
  .option('--tools <preset>', 'The tools offered as the default answer: read, edit or all', 'read')
  .option('--label <mode>', 'What a run is shown: device ("Workspace on <this machine>") or folder (the folder\'s name)', 'device')
  .option('--yes-read-only', 'Give a run that asks read-only access without a question (never anything more)')
  .action(async (folder: string | undefined, opts: { tools?: string; label?: string; yesReadOnly?: boolean }) => {
    await workspaceServeCommand(folder, opts);
  });
workspaceCmd
  .command('status')
  .description('Whether this machine is paired, and which server it would serve')
  .action(async () => {
    await workspaceStatusCommand();
  });

const sessions = program
  .command('sessions')
  .description('List your Cascade Cloud chats')
  .action(async () => {
    await sessionsCommand();
  });

sessions
  .command('show <id>')
  .description('Print a cloud chat transcript, with branch markers ‹i/n› + message ids')
  .action(async (id: string) => {
    await sessionShowCommand(id);
  });

sessions
  .command('branch <chat> <message>')
  .description('Switch a cloud chat to another branch (edit/regenerate alternative)')
  .action(async (chat: string, message: string) => {
    await sessionBranchCommand(chat, message);
  });

sessions
  .command('rm <chat> <message>')
  .description('Delete a message and its whole subtree from a cloud chat')
  .action(async (chat: string, message: string) => {
    await sessionRemoveMessageCommand(chat, message);
  });

sessions
  .command('rename <chat> <title>')
  .description('Rename a cloud chat')
  .action(async (chat: string, title: string) => {
    await sessionRenameCommand(chat, title);
  });

sessions
  .command('delete <chat>')
  .description('Delete a cloud chat entirely')
  .action(async (chat: string) => {
    await sessionDeleteCommand(chat);
  });

const sync = program
  .command('sync')
  .description('Sync your settings (keys, prefs) through your Cascade account');
sync
  .command('push')
  .description('Encrypt & upload this device\'s settings')
  .action(async () => { await syncPushCommand(); });
sync
  .command('pull')
  .description('Download & apply your synced settings on this device')
  .action(async () => { await syncPullCommand(); });

const mcp = program
  .command('mcp')
  .description('Connect and manage remote MCP servers');
mcp
  .command('connect <url>')
  .description('Connect a remote MCP server via OAuth (opens your browser)')
  .option('--name <name>', 'A name for this server (defaults to its hostname)')
  .action(async (url: string, opts: { name?: string }) => { await mcpConnectCommand(url, opts); });
mcp
  .command('list')
  .description('List configured MCP servers')
  .action(async () => { await mcpListCommand(); });
mcp
  .command('remove <name>')
  .description('Remove an MCP server (and its stored OAuth tokens)')
  .action(async (name: string) => { await mcpRemoveCommand(name); });

program
  .command('link [provider]')
  .description('Reuse credentials from other AI CLIs (Claude Code, Codex, Gemini CLI, Copilot)')
  // Still ACCEPTED so an existing script does not start failing on an unknown
  // option, but it no longer does anything: subscription tokens are refused by
  // the provider, so there is no working configuration for it to unlock.
  .option('--accept-risk', 'Deprecated — subscription tokens can no longer be adopted')
  .action(async (provider: string | undefined, opts: { acceptRisk?: boolean }) => {
    await linkCommand(provider, { acceptRisk: opts.acceptRisk, workspace: process.cwd() });
  });

program
  .command('update')
  .description('Update Cascade to the latest version')
  .action(async () => {
    await updateCommand();
  });

program
  .command('dashboard')
  .description('Launch the web dashboard')
  .option('-p, --port <number>', 'Port number', '4891')
  .action(async (opts) => {
    const cm = new ConfigManager(process.cwd());
    await cm.load();
    const config = cm.getConfig();
    config.dashboard.port = parseInt(opts.port, 10);
    await dashboardCommand(config, process.cwd());
  });

program
  .command('run <prompt>')
  .description('Run a single prompt and exit')
  .option('-t, --theme <name>', 'Color theme', DEFAULT_THEME)
  .option('-i, --identity <name>', 'Identity name or ID')
  .action(async (prompt: string, opts) => {
    await runHeadless(prompt, { theme: opts.theme, workspace: process.cwd(), identity: opts.identity });
  });

program
  .command('models [action] [tier] [value]')
  .description('List AI models per tier, or set/unset a tier provider+model (e.g. models set t1 anthropic:claude-opus-4-8)')
  .option('-v, --verbose', 'Show all models per provider with pricing')
  .action(async (action, tier, value, opts) => {
    if (action === 'set' || action === 'unset') {
      await setModelCommand(action, tier, value);
    } else {
      await modelsCommand({ verbose: opts.verbose });
    }
  });

program
  .command('telemetry [action]')
  .description('Toggle anonymous usage telemetry (on | off | status). Default: status')
  .action(async (action?: string) => {
    const normalized = (action ?? 'status').toLowerCase();
    if (normalized !== 'on' && normalized !== 'off' && normalized !== 'status') {
      console.error(chalk.red(`Unknown action: ${action}. Use: on | off | status`));
      process.exit(1);
    }
    await telemetryCommand(normalized);
  });

program
  .command('export')
  .description('Export a session conversation to Markdown or JSON')
  .option('-s, --session <id>', 'Session ID to export (default: most recent)')
  .option('-f, --format <format>', 'Output format: markdown | json', 'markdown')
  .option('-o, --output <path>', 'Output file path')
  .action(async (opts) => {
    await exportCommand({
      sessionId: opts.session,
      format: opts.format as 'markdown' | 'json',
      output: opts.output,
    });
  });

program
  .command('stats')
  .description('Show auto-routing history: which models work best per task type')
  .action(async () => {
    await statsCommand();
  });

// ── Start REPL ────────────────────────────────

async function startRepl(options: {
  prompt?: string;
  theme?: string;
  workspace?: string;
  identity?: string;
  altScreen?: boolean;
}): Promise<void> {
  const workspacePath = options.workspace ?? process.cwd();

  // Print banner
  printBanner();

  // Load config
  const cm = new ConfigManager(workspacePath);
  try {
    await cm.load();
  } catch (err) {
    console.error(chalk.red(`Config error: ${err instanceof Error ? err.message : String(err)}`));
    console.error(chalk.gray('Run `cascade init` to set up this directory.'));
    process.exit(1);
  }

  let config = cm.getConfig();
  // Taken BEFORE the setup wizard may reload the config, which would consume
  // the notice with nothing to show it. Rendered inside the REPL below, since
  // the screen clear between here and Ink erases anything printed now.
  // How the last session here ended, and the record for this one.
  const guard = new ExitGuard(statePath(workspacePath, STATE.exitLog), CASCADE_VERSION);
  // Node's own account, when it killed the last session outright (out of memory, a fatal V8 error).
  const lastEnding = previousEndingNotice(guard.explainPrevious(takeFatalReport(path.dirname(guard.path))));
  const retired = cm.takeRetiredNotice();
  const startupNotice = [lastEnding, retired].filter(Boolean).join('\n') || undefined;

  // First-run detection: no providers configured → launch setup wizard
  const needsSetup = !hasUsableProvider(config.providers);

  if (needsSetup) {
    console.log(chalk.magenta('  ◈ No providers configured — launching setup wizard…'));
    console.log();
    config = await runSetupWizard(workspacePath);
    await applySetup(cm, config);
    // Reload to pick up persisted defaults
    await cm.load();
    config = cm.getConfig();
  }

  const useAltScreen = Boolean(options.altScreen ?? config.altScreen) && process.stdout.isTTY;

  if (useAltScreen) {
    // Alt screen starts blank and isolated; the exit handler restores the
    // user's original screen even on crashes.
    enterAltScreen();
  } else if (process.stdout.isTTY) {
    // Clear the screen before handing control to Ink.
    // Use the safe two-part sequence (erase + cursor-home) rather than the
    // destructive full reset (\x1bc) which wipes the terminal state and causes
    // Ink to render a blank screen until the next keypress / state change.
    process.stdout.write('\x1B[2J\x1B[H');
  }

  guard.begin();
  setCurrentGuard(guard);
  guardReplErrors(guard);
  // Native code about to run (a sandbox): named in the record, should it crash.
  onCrashNote((doing) => guard.noteNative(doing));
  // If Node itself kills the process, its report lands beside the record (read on the next start).
  armFatalReport(path.dirname(guard.path));

  // Render ink REPL
  const { waitUntilExit } = render(
    React.createElement(Repl, {
      config,
      workspacePath,
      themeName: options.theme ?? config.theme ?? DEFAULT_THEME,
      initialPrompt: options.prompt,
      identityName: options.identity,
      startupNotice,
      altScreen: useAltScreen,
    }),
    { exitOnCtrlC: false },
  );

  // The session lasts until the person ends it. Node ends a process with
  // nothing left to wait on, and an approval's timer doesn't count (it is
  // unref'd); if the screen ever let go of the keyboard while one was
  // showing, Cascade would have closed without a word. This holds it open.
  const keepAlive = setInterval(() => { /* holds the session open */ }, 1 << 30);
  try {
    await waitUntilExit();
  } catch (err) {
    // Ink unmounted on an error while drawing the screen.
    guard.end({ clean: false, code: 1, reason: `The screen failed to draw: ${describe(err).split('\n')[0]}`, error: describe(err) });
    leaveAltScreen();
    process.stderr.write(chalk.red(`\n  Cascade stopped: the screen failed to draw (${describe(err).split('\n')[0]}). Details: ${guard.path}\n`));
    process.exit(1);
  } finally {
    clearInterval(keepAlive);
  }
  leaveAltScreen();
  process.exit(0);
}

// ── Headless single-prompt execution (cascade run / -p) ────────
//
// Bypasses the Ink Repl so the command works in non-TTY contexts
// (CI, pipes, scripts). Progress goes to stderr; the final answer
// goes to stdout so `cascade run "..." | jq ...` works cleanly.

async function runHeadless(prompt: string, options: {
  theme?: string;
  workspace?: string;
  identity?: string;
}): Promise<void> {
  const workspacePath = options.workspace ?? process.cwd();

  const cm = new ConfigManager(workspacePath);
  try {
    await cm.load();
  } catch (err) {
    console.error(chalk.red(`Config error: ${err instanceof Error ? err.message : String(err)}`));
    console.error(chalk.gray('Run `cascade init` to set up this directory.'));
    process.exit(1);
  }
  const config = cm.getConfig();

  const needsSetup = !hasUsableProvider(config.providers);
  if (needsSetup) {
    console.error(chalk.red('No providers configured. Run `cascade init` first.'));
    process.exit(1);
  }

  const cascade = new Cascade(config, workspacePath);
  try {
    await cascade.init();
  } catch (err) {
    console.error(chalk.red(`Initialization failed: ${err instanceof Error ? err.message : String(err)}`));
    process.exit(1);
  }

  console.error(chalk.gray('  ◈ Running headlessly — tool approvals are auto-granted.'));

  // Dedup consecutive identical status lines to keep stderr tidy.
  let lastProgress = '';
  cascade.on('tier:status', (ev: { role?: string; currentAction?: string }) => {
    const action = ev?.currentAction?.trim();
    if (!action) return;
    const line = `  · ${ev.role ?? ''} ${action}`.trimEnd();
    if (line === lastProgress) return;
    lastProgress = line;
    console.error(chalk.gray(line));
  });

  try {
    const result = await cascade.run({
      prompt,
      workspacePath,
      identityId: options.identity,
      approvalCallback: async () => ({ approved: true, always: true }),
    });
    process.stdout.write(result.output.trimEnd() + '\n');
  } catch (err) {
    console.error(chalk.red(`Error: ${err instanceof Error ? err.message : String(err)}`));
    await cascade.close().catch(() => { /* ignore */ });
    process.exit(1);
  }

  await cascade.close().catch(() => { /* ignore */ });
  process.exit(0);
}

function printBanner(): void {
  if (process.stdout.columns < 60) return;
  // The cascade mark: three tiers stepping down, azure → sky → teal — the same
  // brand as the desktop and web apps.
  console.log();
  console.log('  ' + chalk.hex('#4C8DFF').bold('███████'));
  console.log('  ' + chalk.hex('#38B0DE').bold('  ███████') + '   ' + chalk.white.bold('CASCADE') + chalk.gray('  v' + CASCADE_VERSION));
  console.log('  ' + chalk.hex('#2DD4BF').bold('    ██████') + '   ' + chalk.hex('#8A93A8')('multi-tier orchestration'));
  console.log();
}

program.parse(process.argv);
