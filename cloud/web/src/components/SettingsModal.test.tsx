import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import SettingsModal from './SettingsModal.js';

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

it('keeps command summaries off until enabled in Advanced and remembers the choice', async () => {
  const noop = vi.fn();
  const open = async (id = 'test') => {
    const view = render(<SettingsModal
      user={{ id, name: null, email: null, avatar: null, provider: 'dev', providerId: id, createdAt: 1, plan: 'free' }}
      onClose={noop} onOpenSkills={noop} onOpenMemory={noop} onOpenConnectors={noop} onOpenKeyVault={noop}
      onOpenUpgrade={noop} onLogout={noop} onLocalModelChange={noop} onReduceMotionChange={noop} theme="light"
      onThemeChange={noop} density="compact" onDensityChange={noop} runDetail={false} onRunDetailChange={noop} onChatsCleared={noop}
    />);
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    const toggle = screen.getByRole('switch', { name: 'Command summaries' });
    await waitFor(() => expect(screen.getByText(/extra model call/i)).toBeTruthy());
    return { toggle, close: view.unmount };
  };
  const first = await open();
  expect(first.toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(first.toggle);
  first.close();
  const other = await open('other');
  expect(other.toggle.getAttribute('aria-checked')).toBe('false');
  other.close();
  const second = await open();
  expect(second.toggle.getAttribute('aria-checked')).toBe('true');
  const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable'); });
  fireEvent.click(second.toggle);
  expect(screen.getByRole('alert').textContent).toMatch(/could not save/i);
  expect(second.toggle.getAttribute('aria-checked')).toBe('true');
  blocked.mockRestore();
  fireEvent.click(second.toggle);
  expect(screen.queryByRole('alert')).toBeNull();
  second.close();
  expect((await open()).toggle.getAttribute('aria-checked')).toBe('false');
});
