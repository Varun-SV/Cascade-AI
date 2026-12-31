import { expect, it, vi } from 'vitest';
import { mountViewer } from '@cascade/preview';

it('shows an empty folder on first open and replaces the notice when its first page appears', async () => {
  const root = document.createElement('div');
  const files = vi.fn(async () => [] as Array<{ path: string; size: number }>);
  const { view, dispose } = mountViewer(root, { source: { files, read: async () => new TextEncoder().encode('<h1>Hello</h1>') } });
  try {
    await vi.waitFor(() => expect(files).toHaveBeenCalledOnce(), { timeout: 3000 });
    expect(root.querySelector('.cp-page')?.textContent).toContain('There is no web page here yet.');
    files.mockResolvedValue([{ path: 'index.html', size: 14 }]);
    view.reload();
    await vi.waitFor(() => expect(root.querySelector<HTMLIFrameElement>('.cp-page iframe')?.title).toBe('Preview of index.html'));
    expect(root.querySelector('.cp-none')).toBeNull();
  } finally { dispose(); }
});
