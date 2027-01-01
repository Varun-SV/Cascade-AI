// ─────────────────────────────────────────────
//  Cascade AI — Slash Command Registry
// ─────────────────────────────────────────────

import { THEME_ALIASES, isThemeName, listThemes } from '../themes/index.js';

export interface SlashCommand {
  command: string;
  description: string;
  args?: string[];
  handler: (args: string[], ctx: SlashCommandContext) => Promise<SlashCommandResult> | SlashCommandResult;
}

export interface SlashCommandContext {
  sessionId: string;
  workspacePath: string;
  onOutput: (text: string) => void;
  onClear: () => void;
  onExit: () => void;
  onThemeChange: (theme: string) => void;
  onExport: (format: 'markdown' | 'json') => Promise<void>;
  /** Undoes every run this session made: /rollback [--force]. */
  onRollback: (args: string[]) => Promise<string | void>;
  /** Puts back what the last run (or the last n) changed: /undo [n] [--force]. */
  onUndo: (args: string[]) => Promise<string> | string;
  /** /settings: the panel; /settings <section>; /settings <name> <value> sets one directly. */
  onSettings: (args: string[]) => Promise<string> | string;
  /** Sign in to Cascade Cloud, or out. */
  onLogin: () => Promise<string> | string;
  onLogout: () => Promise<string> | string;
  /** /sync push | pull: your keys and settings, through your account. */
  onSync: (args: string[]) => Promise<string> | string;
  /** Lists the runs that can be undone. */
  onCheckpoints: () => Promise<string> | string;
  /** Opens the live preview of a website in the folder, at this page if one is named. */
  onPreview: (page: string) => Promise<string> | string;
  /** Says something to the task that is running: a change to it, or what comes after it. */
  onSteer: (args: string[], as: 'change' | 'next') => string | Promise<string>;
  onBranch: () => Promise<void>;
  onModelInfo: () => string | Promise<string>;
  /** Opens the interactive provider → tier → model picker (Claude-Code-style). */
  onModelPicker: () => string | Promise<string>;
  onModelsInfo: () => string | Promise<string>;
  onProvidersInfo: () => string | Promise<string>;
  onConfigInfo: () => string | Promise<string>;
  onCostInfo: () => string | Promise<string>;
  onBudget: (args: string[]) => string | Promise<string>;
  onCompact: () => Promise<string | void>;
  onStatus: () => string | Promise<string>;
  onSessions: (args: string[]) => Promise<string> | string;
  onIdentity: (args: string[]) => Promise<string> | string;
  onRetry: () => Promise<string> | string;
  onSearch: (args: string[]) => Promise<string> | string;
  onDiagnose: () => Promise<string> | string;
  onLogs: (args: string[]) => Promise<string> | string;
  onTree: () => string;
  onResume: (args: string[]) => Promise<string> | string;
  onMcpList: () => string | Promise<string>;
  /** Copies the last (or nth-last) assistant response to the clipboard. */
  onCopy: (args: string[]) => string | Promise<string>;
  /** Speak the next message instead of typing it: /dictate [remove]. */
  onDictate: (args: string[]) => Promise<string> | string;
  /** Toggles the agent-to-agent comms feed. */
  onComms: () => string;
  /** Explains the routing & delegation decisions of the last run. */
  onWhy: () => string;
  /** Records an explicit good/bad rating for the last run to improve auto-routing. */
  onRate: (args: string[]) => string;
  /** Toggles autonomous (hands-off) mode: /auto [on|off|status]. */
  onAuto: (args: string[]) => string;
  /** Previews T1's plan/decomposition for a prompt WITHOUT executing it: /plan <prompt>. */
  onPlan: (args: string[]) => Promise<string> | string;
  /** Triggers one corrective re-plan pass on the last run: /replan [guidance]. */
  onReplan: (args: string[]) => Promise<string> | string;
  /** Resume the last task that hit the budget cap, with a raised budget: /continue [tokens]. */
  onContinue: (args: string[]) => Promise<string> | string;
}

export interface SlashCommandResult {
  output?: string | Promise<string>;
  handled: boolean;
}

export class SlashCommandRegistry {
  private commands: Map<string, SlashCommand> = new Map();

  constructor() {
    this.registerDefaults();
  }

  register(cmd: SlashCommand): void {
    this.commands.set(cmd.command, cmd);
  }

  async handle(input: string, ctx: SlashCommandContext): Promise<SlashCommandResult> {
    const [command, ...args] = input.trim().split(/\s+/);
    const cmd = this.commands.get(command ?? '');
    // Said, not silently ignored: a typo, or a prompt that happens to start with "/".
    if (!cmd) return { handled: false, output: this.unknownCommandText(command ?? '') };
    const result = await cmd.handler(args, ctx);
    if (result.output instanceof Promise) {
      result.output = await result.output;
    }
    return result as { output?: string; handled: boolean };
  }

  /** "Unknown command /foo. Type /help for the list.", with the nearest command when one is close. */
  unknownCommandText(command: string): string {
    const near = this.closest(command);
    return `Unknown command ${command}.${near ? ` Did you mean ${near}?` : ''} Type /help for the list.`;
  }

  /** The registered command nearest to `command` (edit distance ≤ 2, or the only one it starts), if any. */
  closest(command: string): string | null {
    const typed = command.toLowerCase();
    const names = Array.from(this.commands.keys());
    const prefixed = names.filter((n) => n.startsWith(typed) || (typed.length > 3 && typed.startsWith(n)));
    if (prefixed.length === 1) return prefixed[0]!;
    let best: string | null = null;
    let bestD = 3;
    for (const n of names) {
      const d = editDistance(typed, n);
      if (d < bestD) { bestD = d; best = n; }
    }
    return best;
  }

  isSlashCommand(input: string): boolean {
    return input.trim().startsWith('/');
  }

  getCompletions(partial: string): string[] {
    return Array.from(this.commands.keys()).filter((c) => c.startsWith(partial));
  }

  /** Returns completions as {command, description} pairs — used by the REPL suggestion list. */
  getCompletionEntries(partial: string): Array<{ command: string; description: string }> {
    return Array.from(this.commands.values())
      .filter((c) => c.command.startsWith(partial))
      .map((c) => ({ command: c.command, description: c.description }));
  }

  getAll(): SlashCommand[] {
    return Array.from(this.commands.values());
  }

  private registerDefaults(): void {
    this.register({
      command: '/help',
      description: 'Show available commands',
      handler: (_args, ctx) => {
        const lines = this.getAll()
          .filter((c) => c.command !== '/help')
          .map((c) => `  ${c.command.padEnd(14)} ${c.description}`);
        ctx.onOutput(['', 'Cascade AI — Slash Commands', '─'.repeat(40), ...lines, ''].join('\n'));
        return { handled: true };
      },
    });

    this.register({
      command: '/clear',
      description: 'Clear the conversation',
      handler: (_args, ctx) => {
        ctx.onClear();
        return { handled: true };
      },
    });

    this.register({
      command: '/exit',
      description: 'Exit Cascade',
      handler: (_args, ctx) => {
        ctx.onExit();
        return { handled: true };
      },
    });

    this.register({
      command: '/theme',
      description: 'Switch color theme',
      handler: (args, ctx) => {
        const name = args[0];
        // The themes as they are named now; the former names still resolve.
        const themes: string[] = listThemes().map((theme) => theme.name);
        if (!name) {
          // "cascade", the default in older configs, is midnight under its former name.
          const aliases = Object.entries(THEME_ALIASES).map(([from, to]) => `${from} = ${to}`).join(', ');
          ctx.onOutput(`Available themes: ${themes.join(', ')} (midnight is the default). Former names still work: ${aliases}.`);
          return { handled: true };
        }
        if (!isThemeName(name)) {
          return { output: `Unknown theme: ${name}. Available: ${themes.join(', ')}`, handled: true };
        }
        ctx.onThemeChange(name);
        const canonical = THEME_ALIASES[name];
        return { output: `Theme switched to: ${name}${canonical && Object.hasOwn(THEME_ALIASES, name) ? ` (the same as ${canonical})` : ''}`, handled: true };
      },
    });

    this.register({
      command: '/export',
      description: 'Export session (markdown|json)',
      args: ['markdown|json'],
      handler: async (args, ctx) => {
        const raw = (args[0] ?? 'markdown').toLowerCase();
        const format = raw === 'md' ? 'markdown' : raw;
        if (format !== 'markdown' && format !== 'json') {
          return { output: `Unknown format "${args[0]}". Valid formats: markdown, json.`, handled: true };
        }
        await ctx.onExport(format);
        return { output: `Session exported as ${format}`, handled: true };
      },
    });

    this.register({
      command: '/settings',
      description: 'All settings: models and keys, account and sync, autonomy, context, budget, tools, privacy, theme (/settings budget; /settings mode auto)',
      args: ['[section | name [value]]'],
      handler: async (args, ctx) => ({ output: await ctx.onSettings(args), handled: true }),
    });

    this.register({
      command: '/login',
      description: 'Sign in to Cascade Cloud (opens your browser)',
      handler: async (_args, ctx) => ({ output: await ctx.onLogin(), handled: true }),
    });

    this.register({
      command: '/logout',
      description: 'Sign out of Cascade Cloud on this machine',
      handler: async (_args, ctx) => ({ output: await ctx.onLogout(), handled: true }),
    });

    this.register({
      command: '/sync',
      description: 'Sync your keys and settings through your account: /sync push | pull',
      args: ['push|pull'],
      handler: async (args, ctx) => ({ output: await ctx.onSync(args), handled: true }),
    });

    this.register({
      command: '/undo',
      description: 'Undo the last run\'s changes to your files (/undo 3: the last three runs; --force: also files you changed since)',
      args: ['[n]', '[--force]'],
      handler: async (args, ctx) => ({ output: await ctx.onUndo(args), handled: true }),
    });

    this.register({
      command: '/preview',
      description: 'Show a website in this folder live in your browser; click a part of it to ask for a change',
      args: ['[page.html]'],
      handler: async (args, ctx) => ({ output: await ctx.onPreview(args.join(' ')), handled: true }),
    });

    this.register({
      command: '/checkpoints',
      description: 'List the runs /undo can take back, and what each changed',
      handler: async (_args, ctx) => ({ output: await ctx.onCheckpoints(), handled: true }),
    });

    this.register({
      command: '/rollback',
      description: 'Undo every run of this session, from its checkpoints (/undo for the last run only; --force: also files you changed since)',
      args: ['[--force]'],
      handler: async (args, ctx) => {
        const out = await ctx.onRollback(args);
        return { output: out || 'Nothing to roll back.', handled: true };
      },
    });

    this.register({
      command: '/steer',
      description: 'Change the running task: /steer <what to change>',
      args: ['<change>'],
      handler: async (args, ctx) => ({ output: await ctx.onSteer(args, 'change'), handled: true }),
    });

    this.register({
      command: '/next',
      description: 'Say what to do after the running task: /next <request>',
      args: ['<request>'],
      handler: async (args, ctx) => ({ output: await ctx.onSteer(args, 'next'), handled: true }),
    });

    this.register({
      command: '/audit',
      description: 'Verify the tamper-evident audit log (hash chain integrity)',
      handler: async (_args, ctx) => {
        // Lazy import: only touch the sqlite-backed audit DB when asked.
        const { AuditLogger } = await import('../../core/audit/audit-logger.js');
        const logger = new AuditLogger(ctx.workspacePath);
        try {
          const v = logger.verifyChain();
          const output = v.ok
            ? `✔ Audit log intact — ${v.entries} entr${v.entries === 1 ? 'y' : 'ies'}, hash chain verified.`
            : `✘ Audit log FAILED verification at row ${v.firstBadRow} of ${v.entries} — entries at or after that row were modified, removed, or predate the hash chain.`;
          return { output, handled: true };
        } finally {
          logger.close();
        }
      },
    });

    this.register({
      command: '/branch',
      description: 'Fork current session into parallel branches',
      handler: async (_args, ctx) => {
        await ctx.onBranch();
        return { output: 'Session branched.', handled: true };
      },
    });

    this.register({
      command: '/model',
      description: 'Pick a provider and model for a tier (interactive)',
      handler: (_args, ctx) => ({ output: ctx.onModelPicker(), handled: true }),
    });

    this.register({
      command: '/model-info',
      description: 'Show active models per tier',
      handler: (_args, ctx) => ({ output: ctx.onModelInfo(), handled: true }),
    });

    this.register({
      command: '/models',
      description: 'Browse available models grouped by provider',
      handler: (_args, ctx) => ({ output: ctx.onModelsInfo(), handled: true }),
    });

    this.register({
      command: '/providers',
      description: 'Show configured providers',
      handler: (_args, ctx) => ({ output: ctx.onProvidersInfo(), handled: true }),
    });

    this.register({
      command: '/config',
      description: 'Show active configuration summary',
      handler: (_args, ctx) => ({ output: ctx.onConfigInfo(), handled: true }),
    });

    this.register({
      command: '/retry',
      description: 'Retry the last user prompt',
      handler: async (_args, ctx) => ({ output: await ctx.onRetry(), handled: true }),
    });

    this.register({
      command: '/search',
      description: 'Search past sessions/messages',
      handler: async (args, ctx) => ({ output: await ctx.onSearch(args), handled: true }),
    });

    this.register({
      command: '/diagnose',
      description: 'Run provider/model/config health checks',
      handler: async (_args, ctx) => ({ output: await ctx.onDiagnose(), handled: true }),
    });

    this.register({
      command: '/logs',
      description: 'Show recent runtime logs (/logs exit: how the last session ended)',
      handler: async (args, ctx) => ({ output: await ctx.onLogs(args), handled: true }),
    });

    this.register({
      command: '/tree',
      description: 'Toggle the execution timeline panel',
      handler: (_args, ctx) => ({ output: ctx.onTree(), handled: true }),
    });

    this.register({
      command: '/resume',
      description: 'Resume a session by ID',
      handler: async (args, ctx) => ({ output: await ctx.onResume(args), handled: true }),
    });

    this.register({
      command: '/mcp',
      description: 'List and manage MCP servers',
      handler: async (_args, ctx) => ({ output: await ctx.onMcpList(), handled: true }),
    });

    this.register({
      command: '/cost',
      description: 'Show session cost and token usage',
      handler: (_args, ctx) => {
        return { output: ctx.onCostInfo(), handled: true };
      },
    });

    this.register({
      command: '/budget',
      description: 'Manage session budget cap  /budget [set <$amount> | clear]',
      args: ['set <amount>', 'clear'],
      handler: (args, ctx) => ({ output: ctx.onBudget(args), handled: true }),
    });

    this.register({
      command: '/status',
      description: 'Show active agent tree status',
      handler: (_args, ctx) => ({ output: ctx.onStatus(), handled: true }),
    });

    this.register({
      command: '/sessions',
      description: 'List past sessions (use /resume to restore)',
      handler: async (args, ctx) => ({ output: await ctx.onSessions(args), handled: true }),
    });

    this.register({
      command: '/identity',
      description: 'Switch active identity',
      handler: async (args, ctx) => ({ output: await ctx.onIdentity(args), handled: true }),
    });

    this.register({
      command: '/dictate',
      description: 'Speak instead of typing (Ctrl+T)  /dictate [remove]',
      args: ['remove'],
      handler: async (args, ctx) => ({ output: await ctx.onDictate(args), handled: true }),
    });

    this.register({
      command: '/copy',
      description: 'Copy the last response to the clipboard  /copy [n]',
      args: ['[n]'],
      handler: async (args, ctx) => ({ output: await ctx.onCopy(args), handled: true }),
    });

    this.register({
      command: '/comms',
      description: 'Toggle the agent-to-agent comms feed',
      handler: (_args, ctx) => ({ output: ctx.onComms(), handled: true }),
    });

    this.register({
      command: '/why',
      description: 'Explain how the last run was routed (complexity, models, failovers)',
      handler: (_args, ctx) => ({ output: ctx.onWhy(), handled: true }),
    });

    this.register({
      command: '/rate',
      description: 'Rate the last task to improve auto-routing  /rate good | bad',
      args: ['good', 'bad'],
      handler: (args, ctx) => ({ output: ctx.onRate(args), handled: true }),
    });

    this.register({
      command: '/depth',
      description: 'How much of the organization runs: /depth auto | quick | standard | thorough',
      args: ['auto', 'quick', 'standard', 'thorough'],
      // The same setting /settings shows, so the two never disagree.
      handler: async (args, ctx) => ({ output: await ctx.onSettings(['depth', ...args]), handled: true }),
    });

    this.register({
      command: '/auto',
      description: 'Auto mode  /auto [on | off | status] or /auto complete <task> for one run without prompts',
      args: ['on', 'off', 'status'],
      handler: (args, ctx) => ({ output: ctx.onAuto(args), handled: true }),
    });

    this.register({
      command: '/plan',
      description: 'Preview the plan for a prompt without running it  /plan <prompt>',
      args: ['<prompt>'],
      handler: async (args, ctx) => ({ output: await ctx.onPlan(args), handled: true }),
    });

    this.register({
      command: '/replan',
      description: 'Run one corrective re-plan pass on the last task  /replan [guidance]',
      args: ['[guidance]'],
      handler: async (args, ctx) => ({ output: await ctx.onReplan(args), handled: true }),
    });

    this.register({
      command: '/continue',
      description: 'Resume the last task that hit the budget cap, with a raised budget  /continue [tokens]',
      args: ['[tokens]'],
      handler: async (args, ctx) => ({ output: await ctx.onContinue(args), handled: true }),
    });

    this.register({
      command: '/compact',
      description: 'Compact/summarize context now',
      handler: async (_args, ctx) => {
        const out = await ctx.onCompact();
        return { output: out || 'Context compacted.', handled: true };
      },
    });
  }
}

/** Levenshtein distance, for the "did you mean" of an unknown command. */
function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length]!;
}
