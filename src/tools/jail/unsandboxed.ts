// ─────────────────────────────────────────────
//  Cascade AI — Running commands where there is no jail
// ─────────────────────────────────────────────
//
//  On Windows, on macOS and on a Linux without working bubblewrap there is no
//  jail to confine `shell` and `run_code`. The default ("Sandboxed when
//  available", `tools.commands: "sandboxed"`) runs them there anyway, with
//  three protections that do not need one:
//
//    1. The environment carries no provider key and no configured secret
//       (`scrubEnv` in process-jail.ts, the same scrub the jail's launches get).
//    2. A call the risk check flags as risky still asks the person first, even
//       in auto mode: the tools' `forApproval` (shell.ts, interpreter.ts) says
//       so, and the approval path (core/permissions) honours it.
//    3. A command that NAMES a protected or local-only path, or Cascade's own
//       folder, is refused (`namedProtectedPath` below).
//
//  What this is not: confinement. A command that is not refused runs with the
//  person's own privileges and can read what they can read. Protection 3 is
//  best effort. It reads the command's text; it does not understand shell. A
//  path built at run time (`cat $(echo .e)nv`), a glob (`cat .e*`), a program
//  that walks the folder itself (`grep -r`, a script's own `os.walk`) or one
//  that follows a symlink to a protected file gets past it. That is why a
//  workspace with local-only rules (privacy.paths) refuses commands with no
//  jail (process-jail.ts), and why risky calls ask.
//
//  Also unremovable without a jail: Cascade's own process environment, which
//  holds the keys, can be read by another process of the same user (Linux
//  /proc/<pid>/environ, macOS `ps eww`). The command's own environment is
//  clean, and the obvious ways to ask for the parent's are refused below, but
//  a determined program is not stopped.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isWithin } from '../../utils/real-path.js';
import { globalDir } from '../../config/project-state.js';

/**
 * What the Commands setting (`tools.commands`) lets `shell` and `run_code` do.
 * - sandboxed: run them, in the jail where there is one, else unjailed with
 *   the protections above. The default.
 * - ask: every call asks first, jailed or not.
 * - never: refuse every call.
 */
export type CommandsMode = 'sandboxed' | 'ask' | 'never';
export const COMMANDS_MODES: readonly CommandsMode[] = ['sandboxed', 'ask', 'never'];

/** What the setting is called to a person, and where to change it. */
export const COMMANDS_SETTING = 'Settings → Commands';

/** The one-time notice, shown the first time a command runs with no jail. */
export const UNSANDBOXED_NOTICE =
  `Commands run without a sandbox on this computer. Cascade removes your API keys from their environment and asks before risky ones. Change this in ${COMMANDS_SETTING}. Complete Autonomous skips prompts.`;

/** `tools.commands`, with anything unknown read as the default. */
export function commandsMode(value: unknown): CommandsMode {
  return COMMANDS_MODES.includes(value as CommandsMode) ? (value as CommandsMode) : 'sandboxed';
}

// ── The one-time notice ──────────────────────────────────────────────────

/** Where "this notice was shown" is kept: the CLI's is a file under ~/.cascade-ai, the desktop app's is its own settings. */
export interface NoticeStore {
  seen(): boolean;
  mark(): void;
}

const NOTICE_FILE = 'notices.json';
const NOTICE_KEY = 'unsandboxedCommands';

/** The default store: `notices.json` in Cascade's global folder. Unreadable or unwritable counts as not seen, then as seen for this process only. */
export function fileNoticeStore(dir: () => string = globalDir): NoticeStore {
  let thisProcess = false;
  return {
    seen: () => {
      if (thisProcess) return true;
      try {
        return (JSON.parse(fs.readFileSync(path.join(dir(), NOTICE_FILE), 'utf8')) as Record<string, unknown>)[NOTICE_KEY] === true;
      } catch { return false; }
    },
    mark: () => {
      thisProcess = true;
      try {
        const file = path.join(dir(), NOTICE_FILE);
        let kept: Record<string, unknown> = {};
        try { kept = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>; } catch { /* a first notice */ }
        fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, JSON.stringify({ ...kept, [NOTICE_KEY]: true }), { mode: 0o600 });
      } catch { /* shown again next time, at worst */ }
    },
  };
}

let noticeStore: NoticeStore | undefined;

/** A host with a settings store of its own (the desktop app) keeps the flag there instead. */
export function setUnsandboxedNoticeStore(store: NoticeStore | undefined): void {
  noticeStore = store;
}

/** The notice, once per machine and surface: its text the first time this is asked, then null. */
export function takeUnsandboxedNotice(store: NoticeStore = noticeStore ?? fileNoticeStore()): string | null {
  if (store.seen()) return null;
  store.mark();
  return UNSANDBOXED_NOTICE;
}

// ── Commands that name what no command may see ─────────────────────────────

export interface NamedPathPolicy {
  workspaceRoot: string;
  /** Workspace-relative POSIX path (a directory ends in `/`) the built-in rules protect. */
  isProtected: (rel: string) => boolean;
  isLocalOnly?: (rel: string) => boolean;
  /** Cascade's global folder and the project's state folder. */
  hiddenDirs: string[];
  /** Home-folder credentials (ssh and cloud logins…). */
  hiddenSecrets?: () => string[];
  hiddenFiles?: () => string[];
}

/** Ways to ask for the parent process's environment, which holds the keys the command's own environment lacks. */
const PARENT_ENVIRONMENT = [
  /\/proc\/[^\s"']*environ/i,
  /\bps\b[^|;&\n]*\s(?:-?[a-z]*e[a-z]*w+|e)\b/i,
];

/** The text with `~`, `$HOME` and the other spellings of the home folder replaced, so a path can be resolved. */
function expandHome(text: string, home: string): string {
  return text
    .replace(/(^|[\s"'=:(])~(?=[\\/]|[\s"';|&)]|$)/g, (_m, lead: string) => `${lead}${home}`)
    .replace(/\$\{?(?:HOME|USERPROFILE)\}?|%(?:USERPROFILE|HOME)%|\$env:(?:USERPROFILE|HOME)/gi, home);
}

/** Where a path named in a command ends: a separator, quote, operator or the end. */
const PATH_END = '(?=$|[/\\s"\'`;|&<>(){},=])';
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What a command's text names that no command may see, as a phrase for the
 * refusal, or null. See the limits at the top of this file.
 */
export function namedProtectedPath(
  text: string, cwd: string, policy: NamedPathPolicy, home: string = os.homedir(),
): string | null {
  if (PARENT_ENVIRONMENT.some((re) => re.test(text))) return "Cascade's own process environment, which holds your API keys";
  const expanded = expandHome(text, home);
  const flat = expanded.replace(/\\/g, '/').toLowerCase();
  if (flat.includes('.cascade-ai')) return "Cascade's own folder (~/.cascade-ai)";

  const outside = [
    ...policy.hiddenDirs, ...(policy.hiddenSecrets?.() ?? []), ...(policy.hiddenFiles?.() ?? []),
  ].filter(Boolean);
  let root = policy.workspaceRoot;
  try { root = fs.realpathSync(root); } catch { /* as given */ }

  // Anywhere in the text: a home folder with a space in it (`/Users/Jane Doe`)
  // splits `~/.aws/credentials`, once expanded, into words that name nothing.
  const slashed = expanded.replace(/\\/g, '/');
  const named = outside.find((dir) => {
    const spelled = escapeRegExp(path.resolve(dir).replace(/\\/g, '/').replace(/\/+$/, ''));
    return new RegExp(spelled + PATH_END, process.platform === 'win32' ? 'i' : '').test(slashed);
  });
  if (named) return named.startsWith(home) ? `~${named.slice(home.length).replace(/\\/g, '/')}` : named;

  // Words and path-like pieces: a path inside an option (`--out=.env`) and one
  // in quotes are found too, a quoted one also whole (`"my dir/.env"`).
  const quoted = [...expanded.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2] ?? '');
  for (const token of [...quoted, ...expanded.split(/[\s"'`;|&<>(){},=]+/)]) {
    if (token.length < 2 || token.startsWith('-') && !/[\\/]/.test(token)) continue;
    // A glob is not resolved; see the limits above.
    if (/[*?[\]]/.test(token)) continue;
    const abs = path.resolve(cwd, token);
    const hit = outside.find((dir) => isWithin(abs, path.resolve(dir)));
    if (hit) return hit.startsWith(home) ? `~${hit.slice(home.length).replace(/\\/g, '/')}` : hit;
    for (const base of new Set([policy.workspaceRoot, root])) {
      if (!isWithin(abs, base)) continue;
      const rel = path.relative(base, abs).split(path.sep).join('/');
      if (!rel) continue;
      if (policy.isProtected(rel) || policy.isProtected(`${rel}/`)) return `${rel} (protected)`;
      if (policy.isLocalOnly?.(rel) || policy.isLocalOnly?.(`${rel}/`)) return `${rel} (local-only, privacy.paths)`;
    }
  }
  return null;
}
