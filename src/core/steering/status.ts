// A status question reads the team's last reports. No new model call, access to the
// workspace, or need for a manager to interrupt anyone to find out.
import { stripVTControlCharacters } from 'node:util';
import type { RuntimeNode } from '../../types.js';
import { RedactionLayer } from '../audit/redaction.js';

/** Only whole, everyday questions bypass the sorter. Leave extra instructions intact for it. */
export function asksForStatus(text: string): boolean {
  if (text.length > 200) return false;
  const words = text.toLowerCase().trim().replace(/’/g, "'").replace(/\s+/g, ' ')
    .replace(/[?!.]+$/, '').trim().replace(/^please,? /, '').replace(/,? please$/, '')
    .replace(/ (?:right now|now|currently|so far)$/, '');
  const request = words.replace(/^(?:(?:can|could|would) you (?:please )?)?(?:give me|show me|provide|(?:can|could) i (?:get|have)) /, '');
  if (words === 'update') return text.trimEnd().endsWith('?');
  return /^(?:(?:a|an|the|any) )?(?:(?:quick|short|brief|current|live|latest) )?(?:status|progress)(?: update)?$/.test(request)
    || /^(?:a |an |any )?(?:quick |short |brief )?updates?$/.test(request)
    || /^what(?:'s| is) (?:happening|going on|(?:the |our |your )?(?:current |latest )?(?:status|progress|situation))(?: (?:of|with) (?:this|the) (?:run|task))?$/.test(words)
    || /^where are we(?: at)?$/.test(words)
    || /^how (?:far (?:along )?are (?:we|you)|(?:is|are) (?:it|things|the run|the work) (?:going|progressing))$/.test(words)
    || /^how's (?:it|the run|the work) going$/.test(words)
    || /^what (?:are you|(?:are|is) (?:the |my |your )?(?:workers?|managers?|agents?|team)(?: and (?:workers?|managers?|agents?))?) (?:currently )?(?:doing|working on)$/.test(words);
}

export type ProgressReport = Pick<RuntimeNode, 'tierId' | 'role' | 'status' | 'label' | 'currentAction'> & { partial?: boolean };
type Agent = Pick<ProgressReport, 'role' | 'status' | 'label' | 'partial'> & { activity: string };

// Actions can include private paths, tool names and model text. Only report the kind of work.
function activity(action: string, role: ProgressReport['role']): string {
  if (/^(?:Waiting for your|Boardroom: waiting)/.test(action)) return 'waiting for your input';
  if (action.startsWith('Waiting for')) return 'waiting for other work';
  if (action.startsWith('Using tool:')) return 'using a tool';
  if (/^(?:Self-testing|Verifying|Checking|Review|Reflecting)/.test(action)) return 'checking the work';
  if (/^(?:Not right|Correcting|Acceptance checks failed)/.test(action)) return 'making corrections';
  if (/^(?:Working in|Working out|Applying user)/.test(action)) return 'applying your change';
  if (action.startsWith('Aggregating')) return 'combining results';
  if (action.startsWith('Compiling')) return 'preparing the final answer';
  if (action.startsWith('Writing acceptance tests')) return 'writing acceptance tests';
  if (/^(?:Analyzing|Drafting|Listing|Plan ready)/.test(action)) return 'planning';
  return role === 'T3' ? 'working' : 'coordinating the work';
}

function describe({ role, label, activity }: Agent): string {
  const name = role === 'T1' ? 'The administrator' : role === 'T2' ? 'A manager' : 'A worker';
  const title = role === 'T1' || label === 'Direct Task' || label === 'Direct Request' ? '' : label;
  const clean = RedactionLayer.redact(stripVTControlCharacters(title)).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  const short = clean.length > 44 ? clean.slice(0, 43).trimEnd() + '…' : clean;
  if (short && activity === 'working') return `${name} is handling “${short}”.`;
  if (short && activity === 'coordinating the work') return `${name} is coordinating “${short}”.`;
  return short ? `${name} on “${short}” is ${activity}.` : `${name} is ${activity}.`;
}

const count = (n: number, role: string) => `${n} ${role}${n === 1 ? '' : 's'}`;

/** Per run. Keep only display fields, never thoughts, outputs, tool arguments or the answer stream. */
export class LiveStatus {
  private readonly agents = new Map<string, Agent>();

  take({ tierId, role, status, label, currentAction, partial }: ProgressReport): void {
    this.agents.set(tierId, {
      role, status, partial, label: typeof label === 'string' ? label.slice(0, 512) : '',
      activity: activity(typeof currentAction === 'string' ? currentAction : '', role),
    });
  }

  answer(finishing: boolean): string {
    const all = [...this.agents.values()];
    const active = all.filter((a) => a.status === 'ACTIVE');
    const managers = active.filter((a) => a.role === 'T2');
    const workers = active.filter((a) => a.role === 'T3');
    const lines: string[] = [];
    const extra: string[] = [];
    for (const [group, role] of [[managers, 'manager'], [workers, 'worker']] as const) {
      if (group.length) lines.push(describe(group[0]!));
      if (group.length > 1) extra.push(count(group.length - 1, role));
    }
    if (extra.length) lines.push(`Also active — ${extra.join(' and ')}.`);
    if (!lines.length) {
      const admin = active.find((a) => a.role === 'T1');
      lines.push(admin ? describe(admin) : finishing ? 'Preparing the answer.' : all.length ? 'Waiting for the next step.' : 'Getting started. No agents have reported yet.');
    }
    const done = all.filter((a) => a.role === 'T3' && a.status === 'COMPLETED' && !a.partial).length;
    const blocked = all.filter((a) => a.status === 'BLOCKED').length;
    const failed = all.filter((a) => a.status === 'FAILED').length;
    const partial = all.filter((a) => a.status === 'ESCALATED' || a.partial).length;
    const counts = [done && count(done, 'worker') + ' finished', blocked && blocked + ' blocked', failed && failed + ' failed', partial && partial + ' incomplete'].filter(Boolean);
    if (counts.length) lines.push(counts.join(', ') + '.');
    return lines.join(' ');
  }
}
