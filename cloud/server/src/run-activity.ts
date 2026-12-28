/** Public progress for a single, opted-in /v1 stream. Never serialize the
 * internal event, labels, tool arguments, output, or raw thinking text. */
export interface ActivityFrame {
  id: number;
  parent?: number;
  role: 'T1' | 'T2' | 'T3' | 'Fast';
  status: string;
  phase?: string;
  model?: string;
  thinking: boolean;
  summaryDelta?: string;
}

const statuses = new Set(['ACTIVE', 'IDLE', 'COMPLETED', 'FAILED', 'BLOCKED', 'ESCALATED']);

// The rest of an action can contain the prompt, a path or tool input. Map it
// to a fixed vocabulary before it crosses the HTTP boundary.
const phases: [string, string][] = [
  ['Analyzing task', 'planning'], ['Drafting the plan', 'planning'], ['Listing unstated', 'planning'],
  ['Checking the plan', 'checking'], ['Analyzing section', 'analyzing'],
  ['Plan ready', 'delegating'], ['T2 working', 'delegating'], ['T3 wave', 'delegating'], ['Dispatching', 'delegating'],
  ['Starting subtask', 'working'], ['Using tool', 'tool'], ['Waiting for', 'waiting'],
  ['Verifying', 'checking'], ['Self-testing', 'checking'], ['Review passed', 'checked'],
  ['Writing acceptance tests', 'testing'], ['Reflecting on output', 'checking'],
  ['Correcting', 'revising'], ['Acceptance checks failed', 'revising'], ['Not right yet', 'revising'],
  ['Aggregating', 'combining'], ['Compiling final output', 'writing'],
];

function modelName(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 140 || !/^[\w.:/@+-]+$/.test(value)) return;
  if (value.includes('://') || /\b(?:csk_|cat_|crt_|sk-|ghp_|github_pat_|AIza)/.test(value)) return;
  return value;
}

export class RunActivity {
  private ids = new Map<string, number>();
  private agents = new Map<number, ActivityFrame>();
  private calls = new Map<number, number>();
  private remaining = 12000;

  constructor(private readonly send: (frame: ActivityFrame) => void) {}

  private id(raw: unknown): number | undefined {
    if (typeof raw !== 'string' || !raw || raw.length > 160) return;
    const known = this.ids.get(raw);
    if (known) return known;
    if (this.ids.size >= 60) return;
    const id = this.ids.size + 1;
    this.ids.set(raw, id);
    return id;
  }

  take(event: string, payload: unknown): void {
    if (!payload || typeof payload !== 'object') return;
    const e = payload as Record<string, unknown>;
    const name = e.tierId ?? e.id;
    const fast = name === 'fast';
    // The SDK also sends completion-only aliases for single-tier runs.
    if ((name === 't2-root' || name === 't3-root') && !e.model && !e.label) return;
    const fastSummary = fast && event === 'stream:token' && e.primary === true && typeof e.summaryDelta === 'string';
    if (!fastSummary && event !== 'tier:status' && event !== 'tier:thinking') return;
    const id = this.id(name);
    if (!id) return;
    const prev = this.agents.get(id);
    const role = fast ? 'Fast' : e.role ?? prev?.role;
    if (role !== 'T1' && role !== 'T2' && role !== 'T3' && role !== 'Fast') return;
    const next: ActivityFrame = prev ? { ...prev } : { id, role, status: 'ACTIVE', thinking: false };
    let summaryDelta: string | undefined;
    if (event === 'tier:status') {
      if (typeof e.status !== 'string' || !statuses.has(e.status)) return;
      next.status = e.status;
      if (next.status !== 'ACTIVE') next.thinking = false;
      const parent = this.id(e.parentId);
      if (parent && parent !== id) next.parent = parent;
      const model = modelName(e.model);
      if (model) next.model = model;
      const action = e.currentAction;
      if (typeof action === 'string') {
        const phase = phases.find(([prefix]) => action.startsWith(prefix))?.[1];
        if (phase) next.phase = phase;
      }
    } else {
      if (next.status !== 'ACTIVE') return;
      next.thinking = e.done !== true;
      // Only explicitly tagged provider summaries. A done event carries the
      // whole private trace in e.text, which must never be used here.
      if (next.thinking && this.remaining && typeof e.summaryDelta === 'string' && e.summaryDelta) {
        const call = typeof e.call === 'number' ? e.call : 0;
        const prior = this.calls.get(id);
        const separator = prior !== undefined && prior !== call ? '\n\n' : '';
        summaryDelta = (separator + e.summaryDelta).slice(0, this.remaining);
        this.calls.set(id, call);
        this.remaining -= summaryDelta.length;
      }
    }
    if (!summaryDelta && prev && next.status === prev.status && next.model === prev.model &&
        next.phase === prev.phase && next.parent === prev.parent && next.thinking === prev.thinking) return;
    this.agents.set(id, next);
    this.send(summaryDelta ? { ...next, summaryDelta } : next);
  }
}
