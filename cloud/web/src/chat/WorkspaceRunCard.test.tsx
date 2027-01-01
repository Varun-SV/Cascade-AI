import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import WorkspaceRunCard from './WorkspaceRunCard.js';
import SandboxFiles from './SandboxFiles.js';
import { applyWorkspaceEvent, type WorkspaceEvent, type WorkspaceRunView } from '../lib/workspaceRun.js';

afterEach(cleanup);

function viewOf(...events: WorkspaceEvent[]): WorkspaceRunView {
  let v: WorkspaceRunView | undefined;
  for (const e of events) v = applyWorkspaceEvent(v, e);
  return v!;
}
const attached: WorkspaceEvent = { type: 'attached', runId: 'r1', label: 'my-project', device: { id: 'd1', name: 'Work PC' } };

describe('WorkspaceRunCard', () => {
  it('keeps the decision on the paired computer alongside a web summary', () => {
    const view = viewOf(attached, { type: 'waiting', runId: 'r1', tool: 'git', reviewId: 'one' },
      { type: 'review', runId: 'r1', reviewId: 'one', commandSummary: 'Sends local commits to the remote.' });
    render(<WorkspaceRunCard view={view} awaitingConsent={false} awaitingDeviceName="x" />);
    expect(screen.getByText('Waiting for your approval on Work PC (git)')).toBeInTheDocument();
    expect(screen.getByText(/Sends local commits/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /allow/i })).toBeNull();
  });

  it('shows nothing for a cloud run', () => {
    const { container } = render(<WorkspaceRunCard view={undefined} awaitingConsent={false} awaitingDeviceName="x" />);
    expect(container).toBeEmptyDOMElement();
  });
  it('says the computer is being asked, before the workspace attaches', () => {
    render(<WorkspaceRunCard view={undefined} awaitingConsent awaitingDeviceName="Work PC" />);
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for Work PC to allow this run…');
  });
  it('shows the folder label and the computer, then the approval wait, then marks the run ended', () => {
    const { rerender } = render(<WorkspaceRunCard view={viewOf(attached)} awaitingConsent={false} awaitingDeviceName="x" />);
    expect(screen.getByText(/Working in/)).toHaveTextContent('Working in my-project on Work PC');
    rerender(<WorkspaceRunCard view={viewOf(attached, { type: 'waiting', runId: 'r1', tool: 'shell' })} awaitingConsent={false} awaitingDeviceName="x" />);
    expect(screen.getByText('Waiting for your approval on Work PC (shell)')).toBeInTheDocument();
    rerender(<WorkspaceRunCard view={viewOf(attached, { type: 'detached', runId: 'r1' })} awaitingConsent={false} awaitingDeviceName="x" />);
    expect(screen.queryByText(/Waiting for your approval/)).toBeNull();
    expect(screen.getByText(/Worked in/)).toBeInTheDocument();
    expect(screen.getByText('· ended')).toBeInTheDocument();
  });
  it('lists the changed files, with a red/green diff for an edit, new content for a write, and "deleted"', () => {
    const view = viewOf(
      attached,
      { type: 'call', runId: 'r1', id: '1', tool: 'file_edit', change: { kind: 'edit', path: 'src/a.ts', oldString: 'const a = 1;', newString: 'const a = 2;' } },
      { type: 'call', runId: 'r1', id: '2', tool: 'file_write', change: { kind: 'write', path: 'notes.md', content: 'brand new text' } },
      { type: 'call', runId: 'r1', id: '3', tool: 'file_delete', change: { kind: 'delete', path: 'old.txt' } },
      { type: 'result', runId: 'r1', id: '1', tool: 'file_edit', ok: true },
      { type: 'result', runId: 'r1', id: '2', tool: 'file_write', ok: true },
      { type: 'result', runId: 'r1', id: '3', tool: 'file_delete', ok: true },
    );
    const { container } = render(<WorkspaceRunCard view={view} awaitingConsent={false} awaitingDeviceName="x" />);
    expect(screen.getByRole('region', { name: 'Files changed in your workspace' })).toBeInTheDocument();
    expect(screen.getByText('src/a.ts')).toBeInTheDocument();
    expect(screen.getByText('old.txt').parentElement).toHaveTextContent('deleted');
    fireEvent.click(screen.getByText('src/a.ts'));
    expect(container.querySelector('[data-diff="del"]')).toHaveTextContent('const a = 1;');
    expect(container.querySelector('[data-diff="add"]')).toHaveTextContent('const a = 2;');
    fireEvent.click(screen.getByText('notes.md'));
    expect(screen.getByText('New content')).toBeInTheDocument();
  });
  it('surfaces the changed-since-read note', () => {
    const note = '[Files in the workspace changed since you read them: a.txt — read them again before relying on them.]';
    render(<WorkspaceRunCard view={viewOf(attached, { type: 'result', runId: 'r1', id: '1', tool: 'file_read', ok: true, note })} awaitingConsent={false} awaitingDeviceName="x" />);
    expect(screen.getByText(/changed on your computer since the run read them: a\.txt/)).toBeInTheDocument();
  });

  it('a run in the sandbox reads as the sandbox in this browser, and lists its files to download', async () => {
    const sandbox = {
      files: vi.fn(async () => [{ path: 'out/chart.png', size: 2048 }, { path: 'data.csv', size: 12 }]),
      read: vi.fn(async () => new Uint8Array([1, 2, 3])),
    };
    const inSandbox: WorkspaceEvent = { type: 'attached', runId: 'r2', label: 'Python sandbox in this browser', device: { id: 'sandbox', name: 'this browser' } };
    render(<WorkspaceRunCard view={viewOf(inSandbox)} awaitingConsent={false} awaitingDeviceName="x" sandboxFor={() => sandbox} />);
    expect(screen.getByText(/Working in/)).toHaveTextContent('Working in the Python sandbox in this browser');
    expect(screen.getByText(/Working in/)).not.toHaveTextContent('on this browser');
    const list = await screen.findByRole('region', { name: 'Files in the sandbox' });
    await waitFor(() => expect(list).toHaveTextContent('out/chart.png'));
    expect(list).toHaveTextContent('2.0 KB');
  });
  it('a run in the Linux VM reads as the Linux VM, and lists that VM\'s files', async () => {
    const files = vi.fn(async () => [{ path: 'out.txt', size: 3 }]);
    const asked: string[] = [];
    const inVm: WorkspaceEvent = { type: 'attached', runId: 'r9', label: 'Linux VM in this browser', device: { id: 'sandbox', name: 'this browser' } };
    render(<WorkspaceRunCard view={viewOf(inVm)} awaitingConsent={false} awaitingDeviceName="x" sandboxFor={(_run, runtime) => { asked.push(runtime); return { files, read: async () => new Uint8Array() }; }} />);
    expect(screen.getByText(/Working in/)).toHaveTextContent('Working in the Linux VM in this browser');
    await screen.findByText('out.txt');
    expect(asked[0]).toBe('linux');
  });
});

describe('SandboxFiles', () => {
  it('downloads a file from the sandbox, says when there are none, and reads again when the run moves on', async () => {
    let files = [{ path: 'report.csv', size: 5 }];
    const sandbox = { files: vi.fn(async () => files), read: vi.fn(async () => new Uint8Array([104, 105])) };
    const save = vi.fn();
    const { rerender } = render(<SandboxFiles sandbox={sandbox} version="a" save={save} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Download report.csv' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('report.csv', new Uint8Array([104, 105])));
    expect(sandbox.read).toHaveBeenCalledWith('report.csv');
    files = [];
    rerender(<SandboxFiles sandbox={sandbox} version="b" save={save} />);
    expect(await screen.findByText(/No files yet/)).toBeInTheDocument();
    expect(sandbox.files).toHaveBeenCalledTimes(2);
  });
  it('shows nothing without a sandbox, and says so when the files cannot be listed', async () => {
    const { container, rerender } = render(<SandboxFiles sandbox={null} version="a" />);
    expect(container).toBeEmptyDOMElement();
    rerender(<SandboxFiles sandbox={{ files: async () => { throw new Error('The sandbox was closed.'); }, read: async () => new Uint8Array() }} version="a" />);
    expect(await screen.findByText('The sandbox was closed.')).toBeInTheDocument();
  });
  it('lists no files of another chat when its own cannot be read', async () => {
    const view = viewOf({ type: 'attached', runId: 'r1', label: 'Python', device: { id: 'sandbox', name: 'this browser' } });
    const one = { files: async () => [{ path: 'secret.csv', size: 1 }], read: async () => new Uint8Array() };
    const two = { files: async () => { throw new Error('gone'); }, read: async () => new Uint8Array() };
    const card = (sandbox: typeof one | typeof two) => <WorkspaceRunCard view={view} awaitingConsent={false} awaitingDeviceName="x" sandboxFor={() => sandbox} />;
    const { rerender } = render(card(one));
    await screen.findByText('secret.csv');
    rerender(card(two));
    await waitFor(() => { expect(screen.queryByText('secret.csv')).toBeNull(); });
  });
});
