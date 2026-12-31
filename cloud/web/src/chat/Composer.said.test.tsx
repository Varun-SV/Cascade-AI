// While a run is going on, the box is for talking to it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import Composer from './Composer.js';

vi.mock('../lib/api.js', () => ({
  uploadImage: vi.fn().mockResolvedValue({ id: 'img1', mime: 'image/png' }), uploadUrl: (id: string) => `/api/uploads/${id}`, uploadDocument: vi.fn(),
  fetchMcpServers: vi.fn().mockResolvedValue({ servers: [] }), setMcpServerEnabled: vi.fn(),
}));
afterEach(cleanup);

function box(over: Partial<React.ComponentProps<typeof Composer>> = {}) {
  const acts = { onSay: vi.fn(), onSend: vi.fn(), onStop: vi.fn() };
  render(<Composer skills={[]} skillId="" onSkillChange={vi.fn()} hasProviders busy {...acts} routingMode="auto" onRoutingModeChange={vi.fn()} forceTier="auto" onForceTierChange={vi.fn()}
    webSearch={false} onWebSearchChange={vi.fn()} browserMode={false} onBrowserModeChange={vi.fn()} browserAvailable={false} {...over} />);
  return { ...acts, text: screen.getByRole('textbox', { name: 'Message Cascade' }) as HTMLTextAreaElement };
}

describe('the message box while a run is going on', () => {
  it('sends what is typed to the run, with Enter or the button, and keeps Stop in reach', () => {
    const { onSay, onSend, onStop, text } = box();
    expect(text.placeholder).toBe('Ask for progress, change the task, or queue another');
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull(); // nothing to send yet
    fireEvent.change(text, { target: { value: 'Use Rust' } });
    fireEvent.keyDown(text, { key: 'Enter' });
    expect(onSay).toHaveBeenCalledWith('Use Rust');
    expect(text.value).toBe('');
    fireEvent.change(text, { target: { value: 'And tabs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSay).toHaveBeenLastCalledWith('And tabs');
    fireEvent.change(text, { target: { value: 'More' } });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(text.value).toBe('More');
  });

  it('keeps a message with a file for when the run is over, and says so', async () => {
    const { onSay, onSend, text } = box();
    fireEvent.change(text, { target: { value: 'What is in this?' } });
    fireEvent.paste(text, { clipboardData: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } });
    expect(await screen.findByAltText('pending')).toBeInTheDocument();
    fireEvent.keyDown(text, { key: 'Enter' });
    expect(onSay).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(text.value).toBe('What is in this?');
    expect(screen.getByText('A message with a file can go once this answer is done.')).toBeInTheDocument();
  });

  it('waits, as before, where nobody listens', () => {
    const { onSend, text } = box({ onSay: undefined });
    fireEvent.change(text, { target: { value: 'Use Rust' } });
    fireEvent.keyDown(text, { key: 'Enter' });
    expect(text.value).toBe('Use Rust');
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });
});
