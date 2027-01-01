import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import Composer from './Composer.js';
import { CHECKING, type BrowserAllowanceView } from './browserAllowance.js';

vi.mock('../lib/api.js', () => ({
  uploadImage: vi.fn().mockResolvedValue({ id: 'img 1', mime: 'image/png' }),
  uploadUrl: (id: string) => `/api/uploads/${encodeURIComponent(id)}`,
  uploadDocument: vi.fn(),
  fetchMcpServers: vi.fn().mockResolvedValue({ servers: [] }),
  setMcpServerEnabled: vi.fn(),
}));

function renderWith(browserAllowance: BrowserAllowanceView) {
  render(
    <Composer
      skills={[]}
      skillId=""
      onSkillChange={vi.fn()}
      hasProviders
      busy={false}
      onSend={vi.fn()}
      onStop={vi.fn()}
      routingMode="auto"
      onRoutingModeChange={vi.fn()}
      forceTier="auto"
      onForceTierChange={vi.fn()}
      webSearch={false}
      onWebSearchChange={vi.fn()}
      browserMode={false}
      onBrowserModeChange={vi.fn()}
      browserAvailable
      browserAllowance={browserAllowance}
    />,
  );
  // The Browser switch lives in the Tools menu.
  fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
  return screen.getByRole('menuitemcheckbox', { name: /browser/i }) as HTMLButtonElement;
}

afterEach(cleanup);

describe('the Browser chip', () => {
  it('can be pressed while today’s allowance is still being read', () => {
    const chip = renderWith(CHECKING);
    expect(chip.disabled).toBe(false);
    expect(chip.getAttribute('title')).toContain('Checking how many browser sessions are left today');
  });

  it('can be pressed once the read says sessions remain', () => {
    expect(renderWith({ used: 1, limit: 5 }).disabled).toBe(false);
  });

  it('can stay enabled once they are used up because the quota is checked on session open', () => {
    const chip = renderWith({ used: 5, limit: 5 });
    expect(chip.disabled).toBe(false);
    expect(chip.getAttribute('title')).toContain("you'll be asked to upgrade");
  });

  it('can be pressed where the deployment rations nothing', () => {
    expect(renderWith(null).disabled).toBe(false);
  });
});

describe('the Browser chip with only the user’s own Chrome', () => {
  it('is offered, says what it needs, and is never disabled by an allowance', () => {
    renderComposer({ browserOwnOnly: true, browserAllowance: { used: 5, limit: 5 } });
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    const chip = screen.getByRole('menuitemcheckbox', { name: /browser/i }) as HTMLButtonElement;
    expect(chip.disabled).toBe(false);
    expect(chip).toHaveTextContent('Your Chrome, with the Cascade extension on');
    expect(chip.getAttribute('title')).toContain('Cascade extension');
  });

  it('is absent where the deployment has no browser of either kind', () => {
    renderComposer({ browserAvailable: false });
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    expect(screen.queryByRole('menuitemcheckbox', { name: /browser/i })).toBeNull();
  });
});

function renderComposer(over: Partial<React.ComponentProps<typeof Composer>> = {}) {
  const props = {
    skills: [{ id: 'auto', name: 'Automatic skill' }, { id: 'general', name: 'General assistant' }, { id: 'code-reviewer', name: 'Code reviewer' }] as never,
    skillId: 'general',
    onSkillChange: vi.fn(),
    hasProviders: true,
    busy: false,
    onSend: vi.fn(),
    onStop: vi.fn(),
    routingMode: 'auto' as const,
    onRoutingModeChange: vi.fn(),
    forceTier: 'auto' as const,
    onForceTierChange: vi.fn(),
    webSearch: false,
    onWebSearchChange: vi.fn(),
    browserMode: false,
    onBrowserModeChange: vi.fn(),
    browserAvailable: true,
    browserAllowance: null,
    ...over,
  };
  const { rerender } = render(<Composer {...props} />);
  return { ...props, rerender };
}

describe('the composer menus', () => {
  it('confirms Complete Autonomous for only the task shown and leaves the draft intact on Cancel', () => {
    const { onSend } = renderComposer();
    const box = screen.getByLabelText('Message Cascade');
    fireEvent.change(box, { target: { value: 'first' } });
    const review = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Complete Autonomous/ }));
      expect(screen.getByRole('dialog', { name: /Complete Autonomous/ })).toHaveTextContent('Some actions can’t be undone');
    };
    review();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(box).toHaveValue('first');
    expect(onSend).not.toHaveBeenCalled();
    review();
    fireEvent.click(screen.getByRole('button', { name: 'Run without prompts' }));
    fireEvent.change(box, { target: { value: 'second' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(vi.mocked(onSend).mock.calls.map(([input]) => [input.prompt, input.completeIn])).toEqual([
      ['first', { chat: '', place: 'cloud' }], ['second', undefined],
    ]);
  });

  it('Fast answer applies to the next message only', () => {
    const { onSend } = renderComposer();
    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /Fast answer/ }));
    // Switched on, it shows as a chip beside the menus.
    expect(screen.getByRole('button', { name: 'Remove Fast answer' })).toBeInTheDocument();
    const box = screen.getByLabelText('Message Cascade');
    fireEvent.change(box, { target: { value: 'first' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.change(box, { target: { value: 'second' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(vi.mocked(onSend).mock.calls.map(([input]) => [input.prompt, input.fast])).toEqual([['first', true], ['second', false]]);
    expect(screen.queryByRole('button', { name: 'Remove Fast answer' })).not.toBeInTheDocument();
  });

  it('shows a billed capability that is on, with its own way off', () => {
    const { onBrowserModeChange } = renderComposer({ browserMode: true });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Browser' }));
    expect(onBrowserModeChange).toHaveBeenCalledWith(false);
  });

  it('picks a skill from the + menu, and the chip puts Automatic back', () => {
    const { onSkillChange } = renderComposer({ skillId: 'code-reviewer' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Code reviewer' }));
    expect(onSkillChange).toHaveBeenLastCalledWith('auto');
    fireEvent.click(screen.getByRole('button', { name: 'Attach and skills' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'General assistant' }));
    expect(onSkillChange).toHaveBeenLastCalledWith('general');
  });

  it('has a chip for a skill that was picked, not for Automatic or General assistant', () => {
    for (const [skillId, name] of [['auto', 'Automatic skill'], ['general', 'General assistant']] as const) {
      renderComposer({ skillId });
      expect(screen.queryByRole('button', { name: `Remove ${name}` }), name).not.toBeInTheDocument();
      cleanup();
    }
  });

  it('locks the run’s options while it runs, since the run already took them', () => {
    renderComposer({ busy: true, browserMode: true, skillId: 'code-reviewer' });
    for (const name of ['Attach and skills', 'Tools', /^Auto/]) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
    // The chips still say what this run has, without a way to switch it off.
    expect(screen.getByText('Browser')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Browser' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Code reviewer' })).not.toBeInTheDocument();
  });

  it('waits, and says why, while other chats use every run the plan allows', () => {
    const { onSend } = renderComposer({ elsewhereBusy: true });
    const box = screen.getByLabelText('Message Cascade');
    expect(box).toHaveAttribute('placeholder', 'Your other chats are using every run your plan allows at once. Send when one finishes.');
    // The person can still type; Send waits, and there is no Stop for a run that is not this chat's.
    fireEvent.change(box, { target: { value: 'a second question' } });
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('closes an open menu when a run starts', () => {
    const { rerender, ...props } = renderComposer();
    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }));
    expect(screen.getByRole('menu', { name: 'Routing and depth' })).toBeInTheDocument();
    rerender(<Composer {...props} busy />);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('sets routing and depth from the mode menu', () => {
    const { onRoutingModeChange, onForceTierChange } = renderComposer();
    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Quality/ }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Standard/ }));
    expect(onRoutingModeChange).toHaveBeenCalledWith('quality');
    // Depth is stored as the run's root tier: Standard is a manager and workers.
    expect(onForceTierChange).toHaveBeenCalledWith('T2');
  });

  it('names depths for what they do, and calls cheaper models Economy, not Fast', () => {
    const { onForceTierChange } = renderComposer();
    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }));
    expect(screen.getByRole('menuitemradio', { name: /^Economy/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitemradio', { name: /^Fast\b/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitemradio', { name: /T\d only/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Thorough/ }));
    expect(onForceTierChange).toHaveBeenCalledWith('T1');
  });

  it('shows the chosen depth by name beside the routing', () => {
    renderComposer({ forceTier: 'T3' });
    // The space comes from the layout (flex), which jsdom does not load; Chrome names it with one.
    expect(screen.getByRole('button', { name: /^Auto\s*· Quick/ })).toBeInTheDocument();
  });
});

describe('attachments', () => {
  it('previews an image from the server’s copy of the upload, not a URL built from the picked file', async () => {
    renderComposer();
    const input = document.querySelector('input[type="file"][multiple]') as HTMLInputElement;
    const png = new File([new Uint8Array([137, 80, 78, 71])], 'pixel.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [png] } });
    const img = await waitFor(() => screen.getByAltText('pending'));
    expect(img.getAttribute('src')).toBe('/api/uploads/img%201');
  });
});

describe('the thinking level', () => {
  it('has its own button, named for the level when it is not Auto', () => {
    const { rerender, ...props } = renderComposer();
    expect(screen.getByRole('button', { name: 'Thinking' })).toBeInTheDocument();
    rerender(<Composer {...props} thinking="high" />);
    const btn = screen.getByRole('button', { name: 'Thinking: High' });
    expect(btn).toHaveTextContent('High');
    // One place for it: no chip, and nothing about it in the routing menu.
    expect(screen.queryByRole('button', { name: /Remove Thinking/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }));
    expect(screen.queryByRole('menuitemradio', { name: /^High/ })).toBeNull();
    expect(screen.queryByText('Thinking')).toBeNull();
  });

  it('opens a menu of the five levels with their sub-labels, and chooses one', () => {
    const onThinkingChange = vi.fn();
    renderComposer({ onThinkingChange });
    fireEvent.click(screen.getByRole('button', { name: 'Thinking' }));
    const levels = screen.getAllByRole('menuitemradio');
    expect(levels).toHaveLength(5);
    expect(levels.map((l) => l.textContent)).toEqual([
      "AutoEach model's default", 'OffAs little as each model allows', 'LowQuick, light reasoning', 'MediumBalanced', 'HighThinks longest; slower, costs more',
    ]);
    expect(screen.getByRole('menuitemradio', { name: /^Auto/ })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^High/ }));
    expect(onThinkingChange).toHaveBeenLastCalledWith('high');
  });

  it('is turned back to Auto from its menu', () => {
    const onThinkingChange = vi.fn();
    renderComposer({ onThinkingChange, thinking: 'low' });
    fireEvent.click(screen.getByRole('button', { name: 'Thinking: Low' }));
    expect(screen.getByRole('menuitemradio', { name: /^Low/ })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Auto/ }));
    expect(onThinkingChange).toHaveBeenLastCalledWith('auto');
  });

  it('says it is not sent to Azure deployments', () => {
    renderComposer();
    fireEvent.click(screen.getByRole('button', { name: 'Thinking' }));
    expect(screen.getByText('Not sent to Azure deployments.')).toBeInTheDocument();
  });

  it('is unavailable when every provider is an Azure deployment', () => {
    renderComposer({ thinkingUnavailable: true, thinking: 'high' });
    expect(screen.getByRole('button', { name: 'Thinking' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Thinking' }));
    expect(screen.getByText("Not available: Azure deployments don't take a thinking setting.")).toBeInTheDocument();
    const high = screen.getByRole('menuitemradio', { name: /^High/ }) as HTMLButtonElement;
    expect(high.disabled).toBe(true);
    expect(screen.getByRole('menuitemradio', { name: /^Auto/ })).toHaveAttribute('aria-checked', 'true');
  });
});
