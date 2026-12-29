import { describe, it, expect } from 'vitest';
import { AUTO_ENV, CLI_OFFLINE_HINT, CLOUD_ENV, OFFLINE_HINT, LINUX_LABEL, SANDBOX_LINUX, SANDBOX_PYTHON, applyWorkspaceEvent, changedSinceReadFiles, chosenDeviceName, clearWaiting, collectChangedFiles, editDiff, environmentForRun, parseWorkspaceEvent, pickerOptions, type WorkspaceEvent, type WorkspaceRunView, workspaceDeviceForRun, applyOfferEvent, autoEnvironment, isComputer, isPlace, sandboxesHere } from './workspaceRun.js';

const devices = [{ id: 'd1', name: 'Work PC', online: true }, { id: 'd2', name: 'Home PC', online: false }];

describe('the environment picker', () => {
  it('lists Cloud first, then each computer, with offline ones disabled and a hint', () => {
    const opts = pickerOptions(devices, undefined);
    expect(opts.map((o) => o.label)).toEqual(['Cloud (no files)', 'Work PC', 'Home PC']);
    expect(opts[0]).toMatchObject({ value: CLOUD_ENV, disabled: false });
    expect(opts[1]).toMatchObject({ online: true, disabled: false });
    expect(opts[2]).toMatchObject({ online: false, disabled: true, sub: OFFLINE_HINT });
  });
  it('words the hints for a CLI device as the CLI, and for a desktop (or an older server) as the app', () => {
    const opts = pickerOptions([{ id: 'c1', name: 'Build box', online: false, kind: 'cli' }, { id: 'c2', name: 'Build box 2', online: true, kind: 'cli' }, { id: 'k1', name: 'Mac', online: false, kind: 'desktop' }], undefined);
    expect(opts[1]).toMatchObject({ disabled: true, sub: CLI_OFFLINE_HINT });
    expect(CLI_OFFLINE_HINT).toContain('cascade workspace serve');
    expect(opts[2]).toMatchObject({ disabled: false, sub: 'Work in a folder, served by the Cascade CLI' });
    expect(opts[3]).toMatchObject({ sub: OFFLINE_HINT });
  });
  it('keeps a chosen computer selectable even when it has gone offline, so the choice can be undone', () => {
    expect(pickerOptions(devices, 'd2')[2]!.disabled).toBe(false);
  });
  it('sends a device only when one is chosen', () => {
    expect(workspaceDeviceForRun(undefined)).toBeUndefined();
    expect(workspaceDeviceForRun(CLOUD_ENV)).toBeUndefined();
    expect(workspaceDeviceForRun('d1')).toBe('d1');
  });
  it('names the chosen computer, or says it is unknown', () => {
    expect(chosenDeviceName(devices, 'd1')).toBe('Work PC');
    expect(chosenDeviceName(devices, 'gone')).toBe('Unknown computer');
    expect(chosenDeviceName(devices, undefined)).toBeNull();
  });
});

const attached: WorkspaceEvent = { type: 'attached', runId: 'r1', label: 'my-project', device: { id: 'd1', name: 'Work PC' } };
const call = (id: string, change: Extract<WorkspaceEvent, { type: 'call' }>['change']): WorkspaceEvent => ({ type: 'call', runId: 'r1', id, tool: `file_${change.kind}`, change });
const start = (): WorkspaceRunView => applyWorkspaceEvent(undefined, attached)!;

describe('a workspace run', () => {
  it('attaches, waits for approval, and clears the wait when the next result arrives', () => {
    let v = start();
    expect(v).toMatchObject({ label: 'my-project', status: 'attached', device: { name: 'Work PC' } });
    v = applyWorkspaceEvent(v, { type: 'waiting', runId: 'r1', tool: 'shell' })!;
    expect(v.waitingTool).toBe('shell');
    v = applyWorkspaceEvent(v, { type: 'result', runId: 'r1', id: 'x', tool: 'shell', ok: true })!;
    expect(v.waitingTool).toBeUndefined();
  });
  it('marks the chip ended on detach, and a detach clears any wait', () => {
    let v = applyWorkspaceEvent(start(), { type: 'waiting', runId: 'r1', tool: 'file_delete' })!;
    v = applyWorkspaceEvent(v, { type: 'detached', runId: 'r1', reason: 'run over' })!;
    expect(v).toMatchObject({ status: 'ended', endedReason: 'run over' });
    expect(v.waitingTool).toBeUndefined();
  });
  it('ignores events about another run, and a new attach starts a fresh view', () => {
    const v = start();
    expect(applyWorkspaceEvent(v, { type: 'waiting', runId: 'other', tool: 'shell' })).toBe(v);
    expect(applyWorkspaceEvent(undefined, { type: 'waiting', runId: 'r1', tool: 'shell' })).toBeUndefined();
    const again = applyWorkspaceEvent(v, { ...attached, runId: 'r2' })!;
    expect(again.runId).toBe('r2');
    expect(again.changes).toEqual([]);
  });
  it('clears a wait when the run ends without a detach', () => {
    const v = applyWorkspaceEvent(start(), { type: 'waiting', runId: 'r1', tool: 'shell' });
    expect(clearWaiting(v)?.waitingTool).toBeUndefined();
    expect(clearWaiting(undefined)).toBeUndefined();
  });
});

describe('the changed-files list', () => {
  it('collects each path once, in the order first touched, from writes, edits and deletes', () => {
    let v = start();
    v = applyWorkspaceEvent(v, call('1', { kind: 'write', path: 'a.md', content: 'hello' }))!;
    v = applyWorkspaceEvent(v, call('2', { kind: 'edit', path: 'src/b.ts', oldString: 'x', newString: 'y' }))!;
    v = applyWorkspaceEvent(v, call('3', { kind: 'edit', path: 'a.md', oldString: 'hello', newString: 'hi' }))!;
    v = applyWorkspaceEvent(v, call('4', { kind: 'delete', path: 'old.txt' }))!;
    // Nothing is listed until its call has finished: a delete awaiting approval deleted nothing yet.
    expect(collectChangedFiles(v)).toEqual([]);
    for (const id of ['1', '2', '3', '4']) v = applyWorkspaceEvent(v, { type: 'result', runId: 'r1', id, tool: 'file_edit', ok: true })!;
    const files = collectChangedFiles(v);
    expect(files.map((f) => f.path)).toEqual(['a.md', 'src/b.ts', 'old.txt']);
    expect(files[0]!.ops.map((o) => o.kind)).toEqual(['write', 'edit']);
  });
  it('drops a call whose tool failed, and a file with nothing left', () => {
    let v = start();
    v = applyWorkspaceEvent(v, call('1', { kind: 'delete', path: 'keep.txt' }))!;
    v = applyWorkspaceEvent(v, { type: 'result', runId: 'r1', id: '1', tool: 'file_delete', ok: false })!;
    expect(collectChangedFiles(v)).toEqual([]);
  });
  it('does not count a repeated call twice', () => {
    let v = start();
    v = applyWorkspaceEvent(v, call('1', { kind: 'write', path: 'a', content: 'x' }))!;
    v = applyWorkspaceEvent(v, call('1', { kind: 'write', path: 'a', content: 'x' }))!;
    v = applyWorkspaceEvent(v, { type: 'result', runId: 'r1', id: '1', tool: 'file_write', ok: true })!;
    expect(collectChangedFiles(v)[0]!.ops).toHaveLength(1);
  });
  it('keeps the changed-since-read note, once, and reads the file names out of it', () => {
    const note = '[Files in the workspace changed since you read them: a.txt, b/c.ts — read them again before relying on them.]';
    let v = applyWorkspaceEvent(start(), { type: 'result', runId: 'r1', id: '1', tool: 'file_list', ok: true, note })!;
    v = applyWorkspaceEvent(v, { type: 'result', runId: 'r1', id: '2', tool: 'file_list', ok: true, note })!;
    expect(v.notes).toEqual([note]);
    expect(changedSinceReadFiles(note)).toEqual(['a.txt', 'b/c.ts']);
  });
  it('returns nothing for no view', () => { expect(collectChangedFiles(undefined)).toEqual([]); });
  it('a wait replayed after a reconnect is the one already held, not a second', () => {
    let v = start();
    v = applyWorkspaceEvent(v, { type: 'waiting', runId: 'r1', tool: 'shell', worker: 'T3-a' })!;
    v = applyWorkspaceEvent(v, { type: 'waiting', runId: 'r1', tool: 'shell', worker: 'T3-a' })!;
    expect(v.waiting).toHaveLength(1);
    v = applyWorkspaceEvent(v, { type: 'result', runId: 'r1', id: 'y', tool: 'shell', ok: true, worker: 'T3-a' })!;
    expect(v.waitingTool).toBeUndefined();
  });
  it("clears only the wait of the call that finished: another worker's result leaves it showing", () => {
    let v = start();
    v = applyWorkspaceEvent(v, { type: 'waiting', runId: 'r1', tool: 'shell', worker: 'T3-a' })!;
    v = applyWorkspaceEvent(v, { type: 'waiting', runId: 'r1', tool: 'file_delete', worker: 'T3-b' })!;
    expect(v.waitingTool).toBe('shell');
    // Worker c's read finishing answers no one's question.
    v = applyWorkspaceEvent(v, { type: 'result', runId: 'r1', id: 'x', tool: 'file_read', ok: true, worker: 'T3-c' })!;
    expect(v.waitingTool).toBe('shell');
    v = applyWorkspaceEvent(v, { type: 'result', runId: 'r1', id: 'y', tool: 'shell', ok: true, worker: 'T3-a' })!;
    expect(v.waitingTool).toBe('file_delete');
    v = applyWorkspaceEvent(v, { type: 'result', runId: 'r1', id: 'z', tool: 'file_delete', ok: false, worker: 'T3-b' })!;
    expect(v.waitingTool).toBeUndefined();
    expect(v.waiting).toBeUndefined();
  });
});

describe('parseWorkspaceEvent', () => {
  it('reads the server\'s payloads and drops malformed ones', () => {
    expect(parseWorkspaceEvent('attached', { conversationId: 'c', runId: 'r1', label: 'p', device: { id: 'd', name: 'N' }, tools: ['file_read'] }))
      .toEqual({ conversationId: 'c', event: { type: 'attached', runId: 'r1', label: 'p', device: { id: 'd', name: 'N' } } });
    expect(parseWorkspaceEvent('attached', { runId: 'r1', label: 'p' })).toBeNull();
    expect(parseWorkspaceEvent('waiting', 'nope')).toBeNull();
    expect(parseWorkspaceEvent('call', { runId: 'r', id: 'i', tool: 'file_write', change: { kind: 'chmod', path: 'a' } })).toBeNull();
    expect(parseWorkspaceEvent('result', { runId: 'r', id: 'i', tool: 'shell', ok: false })?.event).toMatchObject({ ok: false });
  });
});

describe('editDiff', () => {
  it('shows the lines removed and added, with a little context', () => {
    const d = editDiff('a\nb\nold\nc\nd', 'a\nb\nnew1\nnew2\nc\nd');
    expect(d.map((l) => `${l.kind}:${l.text}`)).toEqual(['same:a', 'same:b', 'del:old', 'add:new1', 'add:new2', 'same:c', 'same:d']);
  });
  it('handles a one-line replacement and an insertion', () => {
    expect(editDiff('x', 'y').map((l) => l.kind)).toEqual(['del', 'add']);
    expect(editDiff('', 'new').map((l) => l.kind)).toEqual(['del', 'add']);
  });
});

describe('the sandbox in this browser, as an environment', () => {
  it('is offered after Auto and Cloud when the server allows it, and not otherwise', () => {
    expect(pickerOptions([], undefined, { sandbox: true }).map((o) => o.value)).toEqual([AUTO_ENV, CLOUD_ENV, SANDBOX_PYTHON]);
    expect(pickerOptions([], undefined).map((o) => o.value)).toEqual([CLOUD_ENV]);
    expect(pickerOptions([], undefined, { sandbox: true })[2]).toMatchObject({ label: 'Python sandbox (this browser)', disabled: false });
  });

  it('goes in the payload as `sandbox`, never as a computer', () => {
    expect(environmentForRun(SANDBOX_PYTHON)).toEqual({ sandbox: 'python' });
    expect(environmentForRun('dev-1')).toEqual({ workspaceDeviceId: 'dev-1' });
    expect(environmentForRun(undefined)).toEqual({});
    expect(workspaceDeviceForRun(SANDBOX_PYTHON)).toBeUndefined();
    expect(chosenDeviceName([], SANDBOX_PYTHON)).toBe('Python sandbox');
  });
});

describe('the Linux VM choice', () => {
  it('shows each sandbox only when the server offers it: Python and the Linux VM are off alone', () => {
    expect(pickerOptions([], undefined, { sandbox: true, python: false, linux: true }).map((o) => o.value)).toEqual([AUTO_ENV, CLOUD_ENV, SANDBOX_LINUX]);
    expect(pickerOptions([], undefined, { sandbox: true, python: true, linux: false }).map((o) => o.value)).toEqual([AUTO_ENV, CLOUD_ENV, SANDBOX_PYTHON]);
    expect(pickerOptions([], undefined, { sandbox: false, python: true, linux: true }).map((o) => o.value)).toEqual([CLOUD_ENV]);
  });

  it('is offered after the Python sandbox when this build has the VM, and maps to sandbox: linux', () => {
    const rows = pickerOptions([], undefined, { sandbox: true, linux: true });
    expect(rows.map((r) => r.value)).toEqual([AUTO_ENV, CLOUD_ENV, SANDBOX_PYTHON, SANDBOX_LINUX]);
    expect(rows[3]).toMatchObject({ label: LINUX_LABEL, disabled: false });
    expect(rows[3]!.sub).toMatch(/600 MB of memory/);
    expect(environmentForRun(SANDBOX_LINUX)).toEqual({ sandbox: 'linux' });
    expect(chosenDeviceName([], SANDBOX_LINUX)).toBe('Linux VM');
  });
  it('is not offered without the VM in the build, nor without the sandbox', () => {
    expect(pickerOptions([], undefined, { sandbox: true, linux: false }).map((r) => r.value)).not.toContain(SANDBOX_LINUX);
    expect(pickerOptions([], undefined, { sandbox: false, linux: true }).map((r) => r.value)).not.toContain(SANDBOX_LINUX);
  });
  it('is shown but not choosable on a device that reports too little memory, unless already chosen', () => {
    const row = pickerOptions([], undefined, { sandbox: true, linux: true, deviceMemoryGB: 2 }).find((r) => r.value === SANDBOX_LINUX)!;
    expect(row.disabled).toBe(true);
    expect(row.sub).toMatch(/at least 4 GB/);
    expect(pickerOptions([], SANDBOX_LINUX, { sandbox: true, linux: true, deviceMemoryGB: 2 }).find((r) => r.value === SANDBOX_LINUX)!.disabled).toBe(false);
    expect(pickerOptions([], undefined, { sandbox: true, linux: true, deviceMemoryGB: 8 }).find((r) => r.value === SANDBOX_LINUX)!.disabled).toBe(false);
  });
});

describe('Auto: a sandbox only when a request needs one', () => {
  it('is there with a sandbox to offer, as this device allows', () => {
    expect(sandboxesHere({ sandbox: true, python: true, linux: true })).toEqual(['python', 'linux']);
    expect(sandboxesHere({ sandbox: true, python: true, linux: true, deviceMemoryGB: 2 })).toEqual(['python']);
    expect(sandboxesHere({ sandbox: true, python: false, linux: true, deviceMemoryGB: 2 })).toEqual([]);
    expect(sandboxesHere({ sandbox: false, python: true, linux: true })).toEqual([]);
    expect(pickerOptions([], undefined, { sandbox: true, python: false, linux: true, deviceMemoryGB: 2 }).map((o) => o.value)).not.toContain(AUTO_ENV);
  });

  it('tells the run what this tab can start, and is no place of its own', () => {
    expect(environmentForRun(autoEnvironment(['python', 'linux']))).toEqual({ sandbox: 'auto', sandboxCan: ['python', 'linux'] });
    expect(environmentForRun(autoEnvironment([]))).toEqual({});
    expect(environmentForRun(CLOUD_ENV)).toEqual({});
    for (const none of [undefined, CLOUD_ENV, AUTO_ENV, autoEnvironment(['python'])]) {
      expect([isPlace(none), isComputer(none), chosenDeviceName([], none), workspaceDeviceForRun(none)]).toEqual([false, false, null, undefined]);
    }
    expect([isPlace(SANDBOX_PYTHON), isComputer(SANDBOX_PYTHON), isPlace('d1'), isComputer('d1')]).toEqual([true, false, true, true]);
  });

  it('follows what becomes of the question', () => {
    const asked = applyOfferEvent(null, 'offer', { requestId: 'r1', runtime: 'python', why: 'to draw the chart' })!;
    expect(asked).toEqual({ requestId: 'r1', runtime: 'python', why: 'to draw the chart', state: 'asking' });
    expect(applyOfferEvent(asked, 'offer-closed', { requestId: 'r1', outcome: 'on' })).toMatchObject({ state: 'starting' });
    expect(applyOfferEvent(asked, 'offer-closed', { requestId: 'r1', outcome: 'timeout' })).toMatchObject({ state: 'late' });
    for (const outcome of ['off', 'stopped']) expect(applyOfferEvent(asked, 'offer-closed', { requestId: 'r1', outcome })).toBeNull();
    expect(applyOfferEvent(asked, 'offer-closed', { requestId: 'another', outcome: 'off' })).toBe(asked);
    expect(applyOfferEvent(asked, 'not-started', { error: 'No room.' })).toMatchObject({ state: 'failed', error: 'No room.' });
    // A page that has reloaded meanwhile never saw the question.
    const about = { requestId: 'r1', runtime: 'python', why: 'to draw the chart' };
    expect(applyOfferEvent(null, 'offer-closed', { ...about, outcome: 'timeout' })).toMatchObject({ runtime: 'python', state: 'late' });
    expect(applyOfferEvent(null, 'not-started', { ...about, error: 'No room.' })).toMatchObject({ runtime: 'python', state: 'failed' });
    expect(applyOfferEvent(null, 'offer-closed', { ...about, outcome: 'off' })).toBeNull();
    expect(applyOfferEvent(null, 'offer-closed', {})).toBeNull();
    for (const bad of [null, 'x', {}, { requestId: 'r2' }, { requestId: 'r2', runtime: 'windows' }]) expect(applyOfferEvent(asked, 'offer', bad)).toBe(asked);
  });
});
