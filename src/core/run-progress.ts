// What a run has done so far, kept while it works. A window or page that comes back to it (opened again,
// refreshed, or a phone that was locked) is told all of it in one go, and shows the same agents, line and words.

type Event = Record<string, unknown>;

/** Thinking kept per agent: the end of it, when it is longer. */
const MAX_THINKING = 4000;

export class RunProgress {
  /** Each agent as it last stood: what an event leaves out stays as an earlier one said it. */
  private readonly agents = new Map<string, Event>();
  /** What each agent thought, by model call. */
  private readonly thinking = new Map<string, { role: unknown; calls: Map<number, string> }>();
  /** The last word on what is being done; none once the answer is being written. */
  private last?: Event;
  private text = '';

  /** Takes in one of the run's own events, as the engine emits them. Others are left alone. */
  take(event: string, e: Event): void {
    if (event === 'stream:token') {
      if (e['primary'] === false || typeof e['text'] !== 'string') return;
      this.text += e['text'];
      this.last = undefined;
    } else if (event === 'stream:replace') {
      if (typeof e['text'] === 'string') this.text = e['text'];
    } else if (event === 'tier:status') {
      const id = String(e['tierId'] ?? e['id'] ?? e['role'] ?? '');
      if (!id) return;
      const told = Object.entries(e).filter(([, v]) => v !== undefined && (typeof v !== 'string' || v.trim()));
      this.agents.set(id, { ...this.agents.get(id), ...Object.fromEntries(told) });
      this.last = e;
    } else if (event === 'tier:thinking' && typeof e['tierId'] === 'string' && typeof e['text'] === 'string') {
      const call = typeof e['call'] === 'number' ? e['call'] : 0;
      const { calls } = this.thinking.get(e['tierId']) ?? this.thinking.set(e['tierId'], { role: e['role'], calls: new Map() }).get(e['tierId'])!;
      calls.set(call, e['done'] === true ? e['text'].trim() : (calls.get(call) ?? '') + e['text']);
      let over = [...calls.values()].reduce((n, t) => n + t.length, 0) - MAX_THINKING;
      for (const [n, t] of [...calls].sort(([a], [b]) => a - b)) {
        if (over <= 0) break;
        if (t.length > over) calls.set(n, `…${t.slice(over + 1)}`);
        else calls.delete(n);
        over -= t.length;
      }
    }
  }

  /** All of it, as one event; none for a run that has not started on anything. */
  soFar(): Event | undefined {
    if (!this.agents.size && !this.thinking.size && !this.text) return undefined;
    return {
      agents: [...this.agents.values()],
      thinking: [...this.thinking].flatMap(([tierId, { role, calls }]) => [...calls].map(([call, text]) => ({ tierId, role, call, text }))),
      ...(this.last ? { last: this.last } : {}),
      ...(this.text ? { text: this.text } : {}),
    };
  }
}

/**
 * What an agent thought in one call, as a window has it, brought up to date by the copy above. That
 * one starts with "…" when it is only the end of a long call: it goes on from where the two overlap,
 * or, when the window was away for longer than that, after what it has, with the "…" for the gap.
 */
export function withLatest(had: string, latest: string): string {
  if (!latest.startsWith('…')) return latest;
  const end = latest.slice(1);
  for (let i = Math.max(0, had.length - end.length); i <= had.length - 20; i++) {
    if (end.startsWith(had.slice(i))) return had.slice(0, i) + end;
  }
  return had + latest;
}
