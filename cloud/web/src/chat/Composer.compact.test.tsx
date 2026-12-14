import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import Composer from './Composer.js';
import type { WorkspacePicker } from './Composer.js';

vi.mock('../lib/api.js', () => ({
  uploadImage: vi.fn(),
  uploadUrl: (id: string) => `/api/uploads/${id}`,
  uploadDocument: vi.fn(),
  fetchMcpServers: vi.fn().mockResolvedValue({ servers: [] }),
  setMcpServerEnabled: vi.fn(),
}));

// A phone: the composer's (max-width: 639px) query matches.
beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width: 639px'), media: query, addEventListener: () => {}, removeEventListener: () => {},
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPhone(over: Partial<Parameters<typeof Composer>[0]> = {}) {
  const props = {
    skills: [{ id: 'general', name: 'General' }, { id: 'writer', name: 'Writing editor' }] as never,
    skillId: 'general', onSkillChange: vi.fn(), hasProviders: true, busy: false, onSend: vi.fn(), onStop: vi.fn(),
    routingMode: 'auto' as const, onRoutingModeChange: vi.fn(), forceTier: 'auto' as const, onForceTierChange: vi.fn(),
    webSearch: true, onWebSearchChange: vi.fn(), browserMode: false, onBrowserModeChange: vi.fn(), browserAvailable: false,
    ...over,
  };
  render(<Composer {...props} />);
  return props;
}

const workspace = (over: Partial<WorkspacePicker> = {}): WorkspacePicker => ({
  devices: [], known: true, loading: false, selected: undefined, onSelect: vi.fn(), onOpen: vi.fn(), sandbox: true, python: true, linux: true, ...over,
});

describe('the composer on a phone', () => {
  it('fits in one row: attach, one options chip naming what is set, and send', () => {
    renderPhone({ workspace: workspace() });
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeInTheDocument();
    expect(screen.getByTestId('options-summary')).toHaveTextContent('Cloud · Web · Auto');
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
    // The desktop's separate menu buttons are not there.
    expect(screen.queryByRole('button', { name: 'Tools' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Environment' })).toBeNull();
  });

  it('opens on a short summary: one row per part, each naming what is set', () => {
    const ws = workspace();
    renderPhone({ workspace: ws });
    fireEvent.click(screen.getByRole('button', { name: 'Options' }));
    expect(ws.onOpen).toHaveBeenCalled();
    const sheet = screen.getByRole('dialog', { name: 'Options for this chat' });
    for (const row of ['Where it works: Cloud', 'Tools: Web', 'Routing: Auto', 'Depth: Auto', 'Thinking: Auto', 'Skill: General']) {
      expect(within(sheet).getByRole('button', { name: row })).toBeInTheDocument();
    }
    expect(within(sheet).getByRole('menuitemcheckbox', { name: /fast answer/i })).toBeInTheDocument();
    // The long lists wait behind their rows, and attaching has its own button in the row.
    expect(within(sheet).queryByRole('menuitemradio')).toBeNull();
    expect(within(sheet).queryByText('Attach files')).toBeNull();
    expect(within(sheet).queryByRole('button', { name: 'Back' })).toBeNull();
  });

  it('opens one part from its row, and a change there reaches the chat', () => {
    const props = renderPhone({ workspace: workspace() });
    fireEvent.click(screen.getByRole('button', { name: 'Options' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tools: Web' }));
    let sheet = screen.getByRole('dialog', { name: 'Tools' });
    // A switch leaves the part open: several may be flipped in a row.
    fireEvent.click(within(sheet).getByRole('menuitemcheckbox', { name: /web search/i }));
    expect(props.onWebSearchChange).toHaveBeenCalledWith(false);
    expect(screen.getByRole('dialog', { name: 'Tools' })).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Back' }));
    // A choice goes back to the summary, which shows it.
    fireEvent.click(screen.getByRole('button', { name: /^Skill: / }));
    sheet = screen.getByRole('dialog', { name: 'Skill' });
    expect(within(sheet).queryByText('Code reviewer')).toBeNull();
    fireEvent.click(within(sheet).getByRole('menuitemradio', { name: /writing editor/i }));
    expect(props.onSkillChange).toHaveBeenCalledWith('writer');
    expect(screen.getByRole('dialog', { name: 'Options for this chat' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Depth: Auto' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Depth' })).getByRole('menuitemradio', { name: /thorough/i }));
    expect(props.onForceTierChange).toHaveBeenCalledWith('T1');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes the sheet on a tap outside it, or Escape', () => {
    renderPhone();
    fireEvent.click(screen.getByRole('button', { name: 'Options' }));
    fireEvent.click(screen.getByTestId('sheet-scrim'));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Options' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('puts Stop where Send was while a run works, and locks the options', () => {
    const props = renderPhone({ busy: true });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(props.onStop).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Options' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });
});
