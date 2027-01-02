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
import { initCommand } from './commands/init.js';
import { previewCommand } from './commands/preview.js';
import { doctorCommand } from './commands/doctor.js';
import { editorCommand } from './commands/editor.js';
import { indexCommand } from './commands/index-cmd.js';
import {
  loginCommand, logoutCommand, whoamiCommand, sessionsCommand, sessionShowCommand,
  sessionBranchCommand, sessionRemoveMessageCommand, sessionRenameCommand, sessionDeleteCommand,
  syncPushCommand, syncPullCommand,
} from './commands/cloud.js';
import { workspaceServeCommand, workspaceStatusCommand } from './commands/workspace.js';
import { relayDevicesCommand, relayForgetCommand, relayPairCommand, relayServeCommand } from './commands/relay.js';
import { hooksAddCommand, hooksListCommand, hooksRemoveCommand } from './commands/hooks.js';
import { mcpConnectCommand, mcpListCommand, mcpRemoveCommand } from './commands/mcp.js';
import { updateCommand } from './commands/update.js';
import { dashboardCommand } from './commands/dashboard.js';
import { makeIdentityCommand } from './commands/identity.js';
import { modelsCommand, setModelCommand } from './commands/models.js';
import { exportCommand } from './commands/export.js';
import { linkCommand } from './commands/link.js';
import {
  chatgptAccountsCommand, chatgptMovedCommand, chatgptSigninCommand, chatgptSignoutCommand, chatgptStatusCommand,
} from './commands/chatgpt.js';
import { copilotSigninCommand, copilotSignoutCommand, copilotStatusCommand } from './commands/copilot.js';
import { copilotClientId } from '../auth/copilot/index.js';
import { connectionsCommand } from './commands/connections.js';
import { openRouterSigninCommand, openRouterSignoutCommand, openRouterStatusCommand } from './commands/openrouter.js';
import { telemetryCommand } from './commands/telemetry.js';
import { askAboutHeldProviders, providersCommand } from './commands/providers.js';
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
import { EXIT, exitWhenFlushed, isEmptyPrompt, runHeadless } from './headless.js';
import { WorkspaceArgError, resolveWorkspace } from './workspace-arg.js';
import { hasTerminal } from './commands/init.js';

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
  .option('-w, --workspace <path>', 'Workspace folder (default: the current folder); every command that works in a project uses it')
  .option('-i, --identity <name>', 'Identity name or ID')
  .option('--alt-screen', 'Render in the alternate screen buffer (vim-style; flicker-proof, no native scrollback)')
  .option('--no-color', 'Disable colors')
  .option('--depth <depth>', 'With -p: how much of the organization runs (auto, quick, standard, thorough); this run only')
  .action(async (options) => {
    // `-p ""` is a prompt too, an empty one: refused, not taken for "no prompt" and the TUI.
    if (options.prompt !== undefined) {
      if (isEmptyPrompt(options.prompt)) return exitWhenFlushed(await runHeadless(options.prompt, { workspace: process.cwd() }));
      return exitWhenFlushed(await runHeadless(options.prompt, { workspace: workspaceOrExit(), identity: options.identity, depth: options.depth }));
    } else {
      await startRepl({ ...options, workspace: workspaceOrExit() });
    }
  });

/**
 * The workspace folder: `-w`, which commander takes before or after the
 * subcommand, else the current folder. One that isn't there, or is a file,
 * is said in those words and the command goes no further.
 */
function workspaceOrExit(raw: string | undefined = program.opts<{ workspace?: string }>().workspace): string {
  try {
    return resolveWorkspace(raw);
  } catch (err) {
    if (!(err instanceof WorkspaceArgError)) throw err;
    console.error(chalk.red(err.message));
    process.exit(EXIT.usage);
  }
}

// Every command checks `-w` before it runs, so none of them gets as far as a
// message about project identity or an earlier version's state first.
program.hook('preAction', () => {
  if (program.getOptionValueSource('workspace') === 'cli') workspaceOrExit();
});

// Parse --workspace early so the identity subcommand can use the correct path.
// Commander doesn't run the main action before subcommands, so we resolve the
// workspace from argv directly rather than relying on action callbacks.
const workspaceArgIdx = process.argv.findIndex((a) => a === '-w' || a === '--workspace');
const workspaceEq = process.argv.find((a) => a.startsWith('--workspace='));
const earlyWorkspace = path.resolve(
  workspaceArgIdx !== -1 ? (process.argv[workspaceArgIdx + 1] ?? '.') : workspaceEq ? workspaceEq.slice('--workspace='.length) : process.cwd(),
);
program.addCommand(makeIdentityCommand(earlyWorkspace));

program
  .command('init [path]')
  .description('Initialize Cascade in a project directory')
  .option('-y, --yes', 'No wizard: write the project files and the default settings (keys come from ANTHROPIC_API_KEY, OPENAI_API_KEY or GOOGLE_API_KEY)')
  .action(async (dirPath: string | undefined, opts: { yes?: boolean }) => {
    await initCommand(dirPath ? workspaceOrExit(dirPath) : workspaceOrExit(), { yes: opts.yes });
  });

program
  .command('preview [page]')
  .description('Show a website in this folder live in your browser, following every change')
  .option('--no-open', 'Only print the address')
  .action(async (page: string | undefined, opts: { open?: boolean }) => { await previewCommand(workspaceOrExit(), page, opts); });

program
  .command('doctor')
  .description('Check system configuration and API key availability')
  .action(async () => {
    await doctorCommand(workspaceOrExit());
  });

program
  .command('index [path]')
  .description('Build or refresh the workspace code index (powers the code_search tool)')
  .action(async (dirPath?: string) => {
    await indexCommand(dirPath ? workspaceOrExit(dirPath) : workspaceOrExit());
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
// Removed: a sign-in's tokens may not be copied between machines. Kept as names so the
// command explains what to do instead.
chatgpt
  .command('export', { hidden: true })
  .allowUnknownOption()
  .action(() => { chatgptMovedCommand(); });
chatgpt
  .command('import [file]', { hidden: true })
  .action(() => { chatgptMovedCommand(); });

// ── Your GitHub Copilot plan ──
const copilot = program
  .command('copilot', { hidden: !copilotClientId() })
  .description('Use the models of your own GitHub Copilot plan');
copilot.command('signin').description('Continue with GitHub Copilot: sign in with a code at github.com').action(copilotSigninCommand);
copilot.command('signout').description('Disconnect GitHub Copilot on this computer').action(copilotSignoutCommand);
copilot.command('status').description('Who is connected, and what is left of the plan').action(copilotStatusCommand);

// ── Your OpenRouter account ──
const openrouter = program
  .command('openrouter')
  .description('Sign in to OpenRouter: many makers\' models behind one account, some of them free');
openrouter.command('signin').description('Sign in with your browser; no key to copy')
  .option('--code', 'Show a code to copy instead, for a browser on another computer (the default over SSH)')
  .action(openRouterSigninCommand);
openrouter.command('signout').description('Remove the key from this computer').action(openRouterSignoutCommand);
openrouter.command('status').description('Whether the account is free, and what is left for today').action(openRouterStatusCommand);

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

// ── For the VS Code extension, which starts it (commands/editor.ts) ──
program
  .command('editor', { hidden: true })
  .description('Answer the VS Code extension over standard input and output')
  .action(async () => {
    await editorCommand();
    exitWhenFlushed(0);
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
  .action(async () => { await syncPushCommand(workspaceOrExit()); });
sync
  .command('pull')
  .description('Download & apply your synced settings on this device')
  .action(async () => { await syncPullCommand(workspaceOrExit()); });

program.command('connections [action] [name]')
  .description('Search with list [query], connect or disconnect a provider, or check tools <app>')
  .option('--json', 'Print the directory as JSON')
  .option('--device', 'Use a device code for Hugging Face')
  .action(async (action: string | undefined, name: string | undefined, options) =>
    connectionsCommand(action ?? 'list', name, workspaceOrExit(), options));

const huggingface = program.command('huggingface').description('Use a Hugging Face inference account on this computer');
huggingface.command('signin').option('--device', 'Use a code on another device')
  .action(async options => connectionsCommand('connect', 'huggingface', workspaceOrExit(), options));
huggingface.command('signout').action(async () => connectionsCommand('disconnect', 'huggingface', workspaceOrExit()));
huggingface.command('status').action(async () => connectionsCommand('status', 'huggingface', workspaceOrExit()));

const mcp = program
  .command('mcp')
  .description('Connect and manage remote MCP servers');
mcp
  .command('connect <url>')
  .description('Connect a remote MCP server via OAuth (opens your browser)')
  .option('--name <name>', 'A name for this server (defaults to its hostname)')
  .action(async (url: string, opts: { name?: string }) => { await mcpConnectCommand(url, opts, workspaceOrExit()); });
mcp
  .command('list')
  .description('List configured MCP servers')
  .action(async () => { await mcpListCommand(workspaceOrExit()); });
mcp
  .command('remove <name>')
  .description('Remove an MCP server (and its stored OAuth tokens)')
  .action(async (name: string) => { await mcpRemoveCommand(name, workspaceOrExit()); });

const hooks = program
  .command('hooks')
  .description('Run your own commands before and after tools and tasks');
hooks
  .command('list', { isDefault: true })
  .description('List this project\'s hooks')
  .action(async () => { await hooksListCommand(workspaceOrExit()); });
hooks
  .command('add <when> <command>')
  .description('Add a hook: preToolUse, postToolUse, preTask or postTask, then the command')
  .option('--tools <names>', 'Only for these tools, comma-separated (mcp__github__* for all of a server\'s)')
  .option('--name <name>', 'A name to show instead of the command')
  .option('--timeout <seconds>', 'Stop it after this long (default: 10)')
  .action(async (when: string, command: string, opts: { tools?: string; name?: string; timeout?: string }) => { await hooksAddCommand(when, command, opts, workspaceOrExit()); });
hooks
  .command('remove <number>')
  .description('Remove a hook, by its number in the list')
  .action(async (number: string) => { await hooksRemoveCommand(number, workspaceOrExit()); });

program
  .command('link [provider]')
  .description('Reuse credentials from other AI CLIs (Claude Code, Codex, Gemini CLI, Copilot)')
  // Still ACCEPTED so an existing script does not start failing on an unknown
  // option, but it no longer does anything: subscription tokens are refused by
  // the provider, so there is no working configuration for it to unlock.
  .option('--accept-risk', 'Deprecated — subscription tokens can no longer be adopted')
  .action(async (provider: string | undefined, opts: { acceptRisk?: boolean }) => {
    await linkCommand(provider, { acceptRisk: opts.acceptRisk, workspace: workspaceOrExit() });
  });

program
  .command('update')
  .description('Update Cascade to the latest version (asks first)')
  .option('--check', 'Only say whether a newer version is available')
  .option('-y, --yes', 'Install it without asking')
  .action(async (opts: { check?: boolean; yes?: boolean }) => {
    await updateCommand(opts);
  });

program
  .command('dashboard')
  .description('Launch the web dashboard')
  .option('-p, --port <number>', 'Port number', '4891')
  .action(async (opts) => {
    const workspace = workspaceOrExit();
    const cm = new ConfigManager(workspace);
    try {
      // Its runs start from the browser, where nothing asks.
      await cm.load({ refuseHeld: !hasTerminal() });
      await askAboutHeldProviders(cm);
    } catch (err) {
      console.error(chalk.red(err instanceof Error ? err.message : String(err)));
      return exitWhenFlushed(EXIT.failed);
    }
    const config = cm.getConfig();
    config.dashboard.port = parseInt(opts.port, 10);
    await dashboardCommand(config, workspace);
  });

program
  .command('run <prompt>')
  .description('Run a single prompt and exit')
  .option('-t, --theme <name>', 'Color theme', DEFAULT_THEME)
  .option('-i, --identity <name>', 'Identity name or ID')
  .option('--depth <depth>', 'How much of the organization runs: auto, quick, standard or thorough (this run only)')
  .action(async (prompt: string, opts) => {
    // Checked before the workspace: an empty prompt is a mistake wherever it is run.
    if (isEmptyPrompt(prompt)) return exitWhenFlushed(await runHeadless(prompt, { workspace: process.cwd() }));
    return exitWhenFlushed(await runHeadless(prompt, { workspace: workspaceOrExit(), identity: opts.identity ?? program.opts<{ identity?: string }>().identity, depth: opts.depth ?? program.opts<{ depth?: string }>().depth }));
  });

program
  .command('models [action] [tier] [value]')
  .description('List AI models per tier, or set/unset a tier provider+model (e.g. models set t1 anthropic:claude-opus-4-8)')
  .option('-v, --verbose', 'Show all models per provider with pricing')
  .action(async (action, tier, value, opts) => {
    if (action === 'set' || action === 'unset') {
      await setModelCommand(action, tier, value, workspaceOrExit());
    } else if (action === undefined || action === 'list') {
      await modelsCommand({ verbose: opts.verbose }, workspaceOrExit());
    } else {
      console.error(chalk.red(`Unknown action: ${action}. Use: models | models set <tier> <provider:model> | models unset <tier>`));
      process.exit(EXIT.usage);
    }
  });

program
  .command('providers [action]')
  .description('Model providers that came with a cloned project: list, allow or remove them')
  .action(async (action?: string) => { await providersCommand(action, workspaceOrExit()); });

program
  .command('telemetry [action]')
  .description('Toggle anonymous usage telemetry (on | off | status). Default: status')
  .action(async (action?: string) => {
    const normalized = (action ?? 'status').toLowerCase();
    if (normalized !== 'on' && normalized !== 'off' && normalized !== 'status') {
      console.error(chalk.red(`Unknown action: ${action}. Use: on | off | status`));
      process.exit(1);
    }
    await telemetryCommand(normalized, workspaceOrExit());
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
      format: opts.format as string,
      output: opts.output,
      workspacePath: workspaceOrExit(),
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

  // Ink needs a terminal on both ends: without one it crashed with "Raw mode is
  // not supported" and a React stack trace. Said in a line instead.
  if (!hasTerminal()) {
    console.error(chalk.red('Cascade\'s interactive mode needs a terminal (stdin and stdout must both be one). Without one: cascade run "<prompt>" (or cascade -p "<prompt>").'));
    process.exit(EXIT.failed);
  }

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

  // Here, where the screen is still a plain terminal, and before a missing
  // provider is taken for a new install.
  try {
    await askAboutHeldProviders(cm);
  } catch (err) {
    console.error(chalk.red(err instanceof Error ? err.message : String(err)));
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

// ── Headless single-prompt execution (cascade run / -p): see headless.ts ──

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
