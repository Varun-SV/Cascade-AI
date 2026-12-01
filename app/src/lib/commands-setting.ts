// The Commands setting (`tools.commands`) as the desktop app words it: what
// shell and run_code may do. "Settings → Commands" is how Cascade's one-time
// notice (core/tools/jail/unsandboxed.ts) names this control, so the label
// and the notice are kept in step by commands-setting.test.ts.

export type CommandsChoice = 'sandboxed' | 'ask' | 'never';

export const COMMANDS_OPTIONS: readonly CommandsChoice[] = ['sandboxed', 'ask', 'never'];

export const COMMANDS_LABELS: Record<CommandsChoice, string> = {
  sandboxed: 'Sandboxed when available',
  ask: 'Always ask first',
  never: 'Never run commands',
};

export const COMMANDS_HINT = 'Sandboxed when available: commands run in a sandbox where this computer has one (Linux with bubblewrap). Where it has none, they run with your API keys removed from their environment, and risky ones ask first. Always ask first: every command asks. Never run commands: none run.';
