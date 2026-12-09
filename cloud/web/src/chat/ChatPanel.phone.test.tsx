import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import ChatPanel from './ChatPanel.js';
import type { ActivityNode, PlanApproval } from './useChatSession.js';

vi.mock('../lib/api.js', () => ({
  fetchMcpServers: vi.fn().mockResolvedValue({ servers: [] }),
  setMcpServerEnabled: vi.fn(),
  uploadImage: vi.fn(),
  uploadDocument: vi.fn(),
  uploadUrl: (id: string) => `/api/uploads/${id}`,
}));

let phone = true;
beforeEach(() => {
  phone = true;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width: 639px') ? phone : false, media: query, addEventListener: () => {}, removeEventListener: () => {},
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const approval: PlanApproval = { t2Count: 1, t3Count: 1, plan: { sections: [{ title: 'Stories' }] } };
const activity: ActivityNode[] = [{ tierId: 'T3-1', role: 'T3', label: 'write the stories', status: 'ACTIVE', order: 0, currentAction: 'Using tool: shell' }];

function renderPanel(over: Partial<React.ComponentProps<typeof ChatPanel>> = {}) {
  const noop = () => {};
  render(
    <ChatPanel
      messages={[{ id: 'u1', role: 'user', content: 'Make a PDF of stories' }]}
      busy error={null} status="Running commands…" hasProviders skills={[]} skillId="general"
      onSkillChange={noop} onSend={noop} onStop={noop} onRegenerate={noop} onEditMessage={noop}
      onDeleteMessage={noop} onSelectSibling={noop} routingMode="auto" onRoutingModeChange={noop}
      forceTier="auto" onForceTierChange={noop} webSearch={false} onWebSearchChange={noop}
      clarifications={[]} onAnswerClarification={noop} browserMode={false} onBrowserModeChange={noop}
      browserAvailable={false} runDetail approval={approval} compactionNotice={null} providerNotice={null}
      knowledgeNotice={null} activity={activity}
      {...over}
    />,
  );
}

describe('ChatPanel on a phone — a live run', () => {
  it('folds the plan and the tree behind the status line, even with run details on', () => {
    renderPanel();
    expect(screen.queryByLabelText('Cascade planned this run')).not.toBeInTheDocument();
    expect(screen.queryByText('Running commands')).not.toBeInTheDocument();
    const status = screen.getByRole('button', { name: /Running commands…/ });
    expect(status).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(status);
    expect(screen.getByLabelText('Cascade planned this run')).toBeInTheDocument();
    // The tree says what the worker does in plain words, not "Using tool: shell".
    expect(screen.getByText('Running commands')).toBeInTheDocument();
    expect(screen.queryByText(/Using tool/)).not.toBeInTheDocument();
  });

  it('still has a line to open them by when the status has cleared', () => {
    renderPanel({ status: null });
    fireEvent.click(screen.getByRole('button', { name: /Working…/ }));
    expect(screen.getByText('Running commands')).toBeInTheDocument();
  });

  it('keeps them open on a wider screen with run details on', () => {
    phone = false;
    renderPanel();
    expect(screen.getByLabelText('Cascade planned this run')).toBeInTheDocument();
    expect(screen.getByText('Running commands')).toBeInTheDocument();
  });
});
