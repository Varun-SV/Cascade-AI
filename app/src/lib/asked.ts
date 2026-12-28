// A tool that waits for leave, put as a person would: who wants to do what, and what there is to see of it.

import type { AgentNode, PendingApproval } from '../store/index.js';
import { pathIn } from './changes.js';

/** What a request without a plan is called inside the engine. */
export const labelOf = (label: string): string => (label === 'Direct Request' ? 'Your request' : label);

/** Who asks: the agent by its work, or Cascade where it works alone. */
export function whoAsks({ requestedBy = '', subtaskContext = '' }: Pick<PendingApproval, 'requestedBy' | 'subtaskContext'>, agents: readonly AgentNode[]): string {
  if (requestedBy.startsWith('dynamic_tool:')) return `${requestedBy.slice(13)}, a tool made for this run,`;
  const label = agents.find((a) => a.id === requestedBy)?.label || subtaskContext || (/^T\d_/.test(requestedBy) ? '' : requestedBy);
  return !label || labelOf(label) !== label || label === labelOf('Direct Request') ? 'Cascade' : label;
}

const MOST_LINES = 200;
const inFront = (sign: '+' | '-', text: unknown): string[] => (typeof text === 'string' && text ? text.replace(/\r?\n$/, '').split(/\r?\n/).map((line) => sign + line) : []);

export interface Wish {
  /** After "wants to". */
  does: string;
  /** The file or page it is about. */
  what?: string;
  /** Leave for all of its kind: "Allow … for this run". */
  all: string;
  /** What it would take out and put in. */
  lines: string[];
  /** Lines there is no room for. */
  more: number;
  /** A command or code, as it would be typed. */
  typed: string;
  /** What else it was given. */
  rest: string;
}

/** The part of a tool's input that a person decides by, first; nothing of it is left out. */
export function wishOf(toolName: string, input: Record<string, unknown> | undefined, folder: string): Wish {
  const given = { ...input };
  const take = (...keys: string[]): string => {
    const key = keys.find((k) => typeof given[k] === 'string');
    const value = key ? String(given[key]) : '';
    if (key) delete given[key];
    return value;
  };
  const wish = (does: string, all: string, some: Partial<Wish> = {}): Wish => {
    const { lines = [] } = some;
    return { does, all, typed: '', ...some, lines: lines.slice(0, MOST_LINES), more: Math.max(0, lines.length - MOST_LINES), rest: Object.keys(given).length ? JSON.stringify(given, null, 2) : '' };
  };
  const file = (): string => pathIn(folder, take('path', 'file_path', 'filePath'));
  switch (toolName) {
    case 'file_edit': { const what = file(); return wish('change', 'edits', { what, lines: [...inFront('-', take('old_string')), ...inFront('+', take('new_string'))] }); }
    case 'file_write': { const what = file(); return wish('write', 'writing files', { what, lines: inFront('+', take('content')) }); }
    case 'file_delete': { const what = file(); return wish('delete', 'deleting files', { what }); }
    case 'shell': { const typed = take('command'); return wish('run a command', 'commands', { typed }); }
    case 'run_code': { const typed = take('code'); return wish('run code', 'running code', { typed }); }
    case 'web_fetch': { const what = take('url'); return wish('open', 'opening pages', { what }); }
    default: { const typed = take('command', 'code', 'path', 'file_path', 'filePath', 'url'); return wish(`use ${toolName}`, toolName, { typed }); }
  }
}
