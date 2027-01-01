// A run that works in a folder on the user's own computer: what the web app keeps of it,
// and how the server's `workspace:*` events change that. Pure, so it is tested without a socket.
//
// Nothing here is logged, and no filesystem path ever appears: the server sends a label the
// user chose on their computer, the computer's name, and the paths the run itself used
// (relative to the folder).

export interface WorkspaceDevice { id: string; name: string; online: boolean; kind?: 'extension' | 'cli' | 'desktop' }

/** No files, and nothing to run things in. What a chat has where this tab has no sandbox to offer. */
export const CLOUD_ENV = 'cloud';
/**
 * What a chat has unless something else is chosen, where this tab can start a sandbox: none, until a
 * request needs one and the user turns it on with a button (cloud/server/src/sandbox-offer.ts).
 */
export const AUTO_ENV = 'auto';
/** The picker's sandbox choices: a terminal for the run in this browser tab. */
export const SANDBOX_PREFIX = 'sandbox:';
export const SANDBOX_PYTHON = 'sandbox:python';
export const isSandboxChoice = (value: string | undefined): boolean => !!value && value.startsWith(SANDBOX_PREFIX);
export const SANDBOX_LABEL = 'Python sandbox (this browser)';
export const SANDBOX_LINUX = 'sandbox:linux';
export const LINUX_LABEL = 'Linux VM (this browser)';
/** Below this much device memory (navigator.deviceMemory, GB) the Linux VM is offered but not choosable. */
export const LINUX_MIN_MEMORY_GB = 4;

export type SandboxKind = 'python' | 'linux';

/** The sandboxes this tab can start, as the server offers them and the device allows. */
export function sandboxesHere(opts: { sandbox?: boolean; python?: boolean; linux?: boolean; deviceMemoryGB?: number }): SandboxKind[] {
  if (!opts.sandbox) return [];
  return [...(opts.python !== false ? ['python' as const] : []), ...(opts.linux && !tooSmall(opts.deviceMemoryGB) ? ['linux' as const] : [])];
}
// navigator.deviceMemory: rounded, capped at 8, and absent in some browsers. Unknown is allowed.
const tooSmall = (gb: number | undefined): boolean => gb !== undefined && gb < LINUX_MIN_MEMORY_GB;

/** Auto as a run is started with it: with what this tab can start. */
export const autoEnvironment = (can: readonly SandboxKind[]): string => `${AUTO_ENV}:${can.join(',')}`;
const isAuto = (value: string): boolean => value === AUTO_ENV || value.startsWith(`${AUTO_ENV}:`);
/** A place of its own was chosen: a computer or a sandbox, not Auto and not the Cloud. */
export const isPlace = (value: string | undefined): value is string => !!value && value !== CLOUD_ENV && !isAuto(value);
/** One of the user's computers. */
export const isComputer = (value: string | undefined): value is string => isPlace(value) && !isSandboxChoice(value);

export const OFFLINE_HINT = 'Open the Cascade desktop app on it and turn workspace serving on';
export const CLI_OFFLINE_HINT = 'Run `cascade workspace serve` in the folder on it';
export const NO_DEVICES_HINT = 'Pair the Cascade desktop app (Settings → Cloud runs in the desktop app) to let runs work in a folder on your computer.';

export interface PickerOption {
  /** CLOUD_ENV, or a device id. */
  value: string;
  label: string;
  sub?: string;
  online?: boolean;
  disabled: boolean;
}

/** The environment picker's rows: Auto where there is a sandbox to offer, Cloud, then one per desktop, offline ones disabled. */
export function pickerOptions(
  devices: readonly WorkspaceDevice[],
  selected: string | undefined,
  opts: { sandbox?: boolean; python?: boolean; linux?: boolean; deviceMemoryGB?: number } = {},
): PickerOption[] {
  const tooLittle = tooSmall(opts.deviceMemoryGB);
  return [
    ...(sandboxesHere(opts).length ? [{ value: AUTO_ENV, label: 'Auto', sub: 'Offers you a sandbox when a request needs one to run something. You turn it on with a button.', disabled: false }] : []),
    { value: CLOUD_ENV, label: 'Cloud (no files)', sub: 'Runs here with no access to your files', disabled: false },
    ...(opts.sandbox && opts.python !== false ? [{
      value: SANDBOX_PYTHON, label: SANDBOX_LABEL,
      sub: 'A terminal for the AI inside this tab: Python and a small shell. It never touches your files; its own go when you close the tab.',
      disabled: false,
    }] : []),
    ...(opts.sandbox && opts.linux ? [{
      value: SANDBOX_LINUX, label: LINUX_LABEL,
      sub: tooLittle && selected !== SANDBOX_LINUX
        ? `Needs a device with at least ${LINUX_MIN_MEMORY_GB} GB of memory. The Python sandbox works here.`
        : 'A full Linux (bash, coreutils, Python 3) in a virtual machine in this tab. It uses about 600 MB of memory; the first start downloads about 24 MB and takes around half a minute.',
      disabled: tooLittle && selected !== SANDBOX_LINUX,
    }] : []),
    ...devices.map<PickerOption>((d) => ({
      value: d.id, label: d.name, online: d.online,
      sub: d.online ? (d.kind === 'cli' ? 'Work in a folder, served by the Cascade CLI' : 'Work in a folder on this computer') : (d.kind === 'cli' ? CLI_OFFLINE_HINT : OFFLINE_HINT),
      // A device already chosen stays selectable so the user can see and undo the choice.
      disabled: !d.online && d.id !== selected,
    })),
  ];
}

/** The chosen device's name for a chip, or null for Auto and Cloud. An unknown id reads as a device that is gone. */
export function chosenDeviceName(devices: readonly WorkspaceDevice[], selected: string | undefined): string | null {
  if (!isPlace(selected)) return null;
  if (selected === SANDBOX_LINUX) return 'Linux VM';
  if (isSandboxChoice(selected)) return 'Python sandbox';
  return devices.find((d) => d.id === selected)?.name ?? 'Unknown computer';
}

/** `workspaceDeviceId` for a run's payload: only a real choice is sent. */
export function workspaceDeviceForRun(selected: string | undefined): string | undefined {
  return isComputer(selected) ? selected : undefined;
}

/** A conversation's choice, as a run's payload carries it: a computer, or a sandbox in this tab. */
export function environmentForRun(selected: string | undefined): { workspaceDeviceId?: string; sandbox?: SandboxKind | 'auto'; sandboxCan?: SandboxKind[] } {
  if (selected && isAuto(selected)) {
    const can = (['python', 'linux'] as const).filter((k) => selected.slice(AUTO_ENV.length + 1).split(',').includes(k));
    return can.length ? { sandbox: 'auto', sandboxCan: can } : {};
  }
  if (selected === SANDBOX_PYTHON) return { sandbox: 'python' };
  if (selected === SANDBOX_LINUX) return { sandbox: 'linux' };
  const workspaceDeviceId = workspaceDeviceForRun(selected);
  return workspaceDeviceId ? { workspaceDeviceId } : {};
}

/** A sandbox that a run asked for, and what became of it. */
export interface SandboxOffer {
  requestId: string;
  runtime: SandboxKind;
  /** What the request needs it for, in the user's language. */
  why: string;
  /** `late`: nobody answered, and the run went on. `failed`: turned on, and it did not start. */
  state: 'asking' | 'starting' | 'late' | 'failed';
  error?: string;
}

/** The offer a server's event makes of the one there is. Null: there is none any more. A malformed event changes nothing. */
export function applyOfferEvent(offer: SandboxOffer | null, event: 'offer' | 'offer-closed' | 'not-started', raw: unknown): SandboxOffer | null {
  if (!isObj(raw)) return offer;
  const runtime = raw['runtime'] === 'python' || raw['runtime'] === 'linux' ? raw['runtime'] : undefined;
  const requestId = str(raw['requestId'], 100);
  if (event === 'offer') return requestId && runtime ? { requestId, runtime, why: str(raw['why'], 300) ?? '', state: 'asking' } : offer;
  // A page that has reloaded never saw the question: the event says what it was about.
  const about = offer ?? (runtime ? { requestId: requestId ?? '', runtime, why: str(raw['why'], 300) ?? '', state: 'asking' as const } : null);
  if (!about) return null;
  if (event === 'not-started') return { ...about, state: 'failed', error: str(raw['error'], 400) ?? '' };
  if (requestId !== about.requestId) return offer;
  return raw['outcome'] === 'on' ? { ...about, state: 'starting' } : raw['outcome'] === 'timeout' ? { ...about, state: 'late' } : null;
}

// ── a run's view ────────────────────────────────────────────────────────

export type ChangeKind = 'write' | 'edit' | 'delete';

export interface ChangeOp {
  id: string;
  kind: ChangeKind;
  content?: string;
  oldString?: string;
  newString?: string;
  /** The server cut the text it sent. */
  truncated?: boolean;
  /** The computer refused or the tool failed, so nothing changed. */
  failed?: boolean;
  /** The call finished and changed the file. Until then it is pending (waiting, or running). */
  done?: boolean;
}

export interface ChangedFile { path: string; ops: ChangeOp[] }

interface WaitingCall {
  tool: string;
  worker?: string;
  /** Review and completion notices use the device call id, even when two workers share a name. */
  reviewId?: string;
  commandSummary?: string;
}

export interface WorkspaceRunView {
  runId: string;
  label: string;
  device: { id: string; name: string };
  status: 'attached' | 'ended';
  endedReason?: string;
  /** A tool call is waiting for the user's answer on their computer: the first of `waiting`. */
  waitingTool?: string;
  /** Every call waiting there, by the worker that made it (a worker runs one call at a time). */
  waiting?: WaitingCall[];
  changes: ChangedFile[];
  /** "[Files in the workspace changed since you read them: …]" lines, newest last. */
  notes: string[];
}

export type WorkspaceEvent =
  | { type: 'attached'; runId: string; label: string; device: { id: string; name: string } }
  | { type: 'waiting'; runId: string; tool: string; worker?: string; reviewId?: string }
  | { type: 'review'; runId: string; reviewId: string; commandSummary?: string; ended?: boolean }
  | { type: 'detached'; runId: string; reason?: string }
  | { type: 'call'; runId: string; id: string; tool: string; change: { kind: ChangeKind; path: string; content?: string; oldString?: string; newString?: string; truncated?: boolean } }
  | { type: 'result'; runId: string; id: string; tool: string; ok: boolean; note?: string; worker?: string };

const MAX_FILES = 200;
const MAX_OPS_PER_FILE = 20;
const MAX_NOTES = 5;

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' ? v.slice(0, max) : undefined);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/**
 * Reads a socket payload into an event, or null if it is not one. The server is trusted for
 * what it means, not for its shape: a malformed event is dropped.
 */
export function parseWorkspaceEvent(type: WorkspaceEvent['type'], raw: unknown): { conversationId?: string; event: WorkspaceEvent } | null {
  if (!isObj(raw)) return null;
  const runId = str(raw['runId'], 100);
  if (!runId) return null;
  const conversationId = str(raw['conversationId'], 100);
  const base = conversationId ? { conversationId } : {};
  if (type === 'attached') {
    const label = str(raw['label'], 120);
    const d = raw['device'];
    const id = isObj(d) ? str(d['id'], 100) : undefined;
    const name = isObj(d) ? str(d['name'], 120) : undefined;
    if (!label || !id || !name) return null;
    return { ...base, event: { type, runId, label, device: { id, name } } };
  }
  if (type === 'waiting') {
    const tool = str(raw['tool'], 60);
    const worker = str(raw['worker'], 64);
    const reviewId = str(raw['reviewId'], 64);
    return tool ? { ...base, event: { type, runId, tool, ...(worker ? { worker } : {}), ...(reviewId ? { reviewId } : {}) } } : null;
  }
  if (type === 'review') {
    const reviewId = str(raw['reviewId'], 64);
    if (!reviewId) return null;
    if (raw['ended'] === true) return { ...base, event: { type, runId, reviewId, ended: true } };
    const commandSummary = str(raw['commandSummary'], 400);
    return commandSummary ? { ...base, event: { type, runId, reviewId, commandSummary } } : null;
  }
  if (type === 'detached') {
    const reason = str(raw['reason'], 300);
    return { ...base, event: { type, runId, ...(reason ? { reason } : {}) } };
  }
  if (type === 'call') {
    const id = str(raw['id'], 100);
    const tool = str(raw['tool'], 60);
    const c = raw['change'];
    if (!id || !tool || !isObj(c)) return null;
    const kind = c['kind'];
    const path = str(c['path'], 1024);
    if ((kind !== 'write' && kind !== 'edit' && kind !== 'delete') || !path) return null;
    const content = str(c['content'], 20_000);
    const oldString = str(c['oldString'], 20_000);
    const newString = str(c['newString'], 20_000);
    return {
      ...base,
      event: {
        type, runId, id, tool,
        change: {
          kind, path,
          ...(content !== undefined ? { content } : {}),
          ...(oldString !== undefined ? { oldString } : {}),
          ...(newString !== undefined ? { newString } : {}),
          ...(c['truncated'] === true ? { truncated: true } : {}),
        },
      },
    };
  }
  const id = str(raw['id'], 100);
  const tool = str(raw['tool'], 60);
  if (!id || !tool) return null;
  const note = str(raw['note'], 1600);
  const worker = str(raw['worker'], 64);
  return { ...base, event: { type: 'result', runId, id, tool, ok: raw['ok'] !== false, ...(note ? { note } : {}), ...(worker ? { worker } : {}) } };
}

/**
 * One event applied to a conversation's workspace view. A new `attached` starts a new view
 * (a new run); anything else about another run than the one held is ignored.
 */
export function applyWorkspaceEvent(view: WorkspaceRunView | undefined, e: WorkspaceEvent): WorkspaceRunView | undefined {
  if (e.type === 'attached') {
    if (view?.runId === e.runId) return view;
    return { runId: e.runId, label: e.label, device: e.device, status: 'attached', changes: [], notes: [] };
  }
  if (!view || view.runId !== e.runId) return view;
  switch (e.type) {
    case 'waiting': {
      if (view.status !== 'attached') return view;
      // A replay must keep a review already received.
      const waits = view.waiting ?? [];
      if (waits.some((w) => e.reviewId ? w.reviewId === e.reviewId : !w.reviewId && e.worker && w.worker === e.worker)) return view;
      return withWaiting(view, [...waits, { tool: e.tool, ...(e.worker ? { worker: e.worker } : {}), ...(e.reviewId ? { reviewId: e.reviewId } : {}) }]);
    }
    case 'review': {
      const waits = view.waiting ?? [];
      if (!waits.some((w) => w.reviewId === e.reviewId)) return view;
      if (e.ended) return withWaiting(view, waits.filter((w) => w.reviewId !== e.reviewId));
      return withWaiting(view, waits.map((w) => w.reviewId === e.reviewId ? { ...w, commandSummary: e.commandSummary } : w));
    }
    case 'detached': {
      const { waitingTool: _w, waiting: _ws, ...rest } = view;
      return { ...rest, status: 'ended', ...(e.reason ? { endedReason: e.reason } : {}) };
    }
    case 'call': {
      const op: ChangeOp = { id: e.id, kind: e.change.kind, ...(e.change.truncated ? { truncated: true } : {}) };
      if (e.change.content !== undefined) op.content = e.change.content;
      if (e.change.oldString !== undefined) op.oldString = e.change.oldString;
      if (e.change.newString !== undefined) op.newString = e.change.newString;
      const at = view.changes.findIndex((f) => f.path === e.change.path);
      if (at < 0) {
        if (view.changes.length >= MAX_FILES) return view;
        return { ...view, changes: [...view.changes, { path: e.change.path, ops: [op] }] };
      }
      const file = view.changes[at]!;
      if (file.ops.some((o) => o.id === e.id)) return view;
      const ops = [...file.ops, op].slice(-MAX_OPS_PER_FILE);
      const changes = [...view.changes];
      changes[at] = { path: file.path, ops };
      return { ...view, changes };
    }
    case 'result': {
      // Only the call that finished stops waiting: by its worker, which runs one call at a
      // time, or (from a server that doesn't say) the first waiting call of the same tool.
      const waits = view.waiting ?? [];
      // A reviewed command is cleared only by the notice for its exact id.
      let at = e.worker ? waits.findIndex((w) => !w.reviewId && w.worker === e.worker) : -1;
      if (at < 0) at = waits.findIndex((w) => !w.reviewId && w.tool === e.tool && (!e.worker || !w.worker));
      let next: WorkspaceRunView = at < 0 ? view : withWaiting(view, waits.filter((_, i) => i !== at));
      // The call is settled: it changed the file, or it changed nothing.
      next = { ...next, changes: next.changes.map((f) => (f.ops.some((o) => o.id === e.id) ? { ...f, ops: f.ops.map((o) => (o.id === e.id ? (e.ok ? { ...o, done: true } : { ...o, failed: true }) : o)) } : f)) };
      if (e.note && !next.notes.includes(e.note)) next = { ...next, notes: [...next.notes, e.note].slice(-MAX_NOTES) };
      return next;
    }
  }
}

/** A view with these calls waiting, and the notice showing the first. */
function withWaiting(view: WorkspaceRunView, waiting: WaitingCall[]): WorkspaceRunView {
  const { waitingTool: _w, waiting: _ws, ...rest } = view;
  return waiting.length ? { ...rest, waiting, waitingTool: waiting[0]!.tool } : rest;
}

/** The run is over for the web app: nothing is waiting any more, whether or not the server said so. */
export function clearWaiting(view: WorkspaceRunView | undefined): WorkspaceRunView | undefined {
  if (!view || (view.waitingTool === undefined && view.waiting === undefined)) return view;
  const { waitingTool: _w, waiting: _ws, ...rest } = view;
  return rest;
}

/**
 * What the changed-files panel lists: files with at least one call that finished and
 * changed them, in the order first touched. A call still waiting for approval, or still
 * running, changed nothing yet; one refused or failed changed nothing at all.
 */
export function collectChangedFiles(view: WorkspaceRunView | undefined): ChangedFile[] {
  if (!view) return [];
  return view.changes
    .map((f) => ({ path: f.path, ops: f.ops.filter((o) => o.done && !o.failed) }))
    .filter((f) => f.ops.length > 0);
}

/** The "[Files in the workspace changed since you read them: a, b — …]" line, as the names it lists. */
export function changedSinceReadFiles(note: string): string[] {
  const m = /changed since you read them: (.*?) — read them again/.exec(note);
  return m ? m[1]!.split(', ').map((s) => s.trim()).filter(Boolean) : [];
}

// ── the small diff ──────────────────────────────────────────────────────

export interface DiffLine { kind: 'same' | 'del' | 'add'; text: string }

/**
 * A line diff of an edit's old and new strings: lines they share at the start and end are
 * context, and what is between is shown removed then added. Not a minimal diff, which is
 * the right size for a replaced block.
 */
export function editDiff(oldString: string, newString: string, context = 2): DiffLine[] {
  const a = oldString.split('\n');
  const b = newString.split('\n');
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const out: DiffLine[] = [];
  for (const t of a.slice(Math.max(0, head - context), head)) out.push({ kind: 'same', text: t });
  for (const t of a.slice(head, a.length - tail)) out.push({ kind: 'del', text: t });
  for (const t of b.slice(head, b.length - tail)) out.push({ kind: 'add', text: t });
  for (const t of a.slice(a.length - tail, Math.min(a.length, a.length - tail + context))) out.push({ kind: 'same', text: t });
  return out;
}
