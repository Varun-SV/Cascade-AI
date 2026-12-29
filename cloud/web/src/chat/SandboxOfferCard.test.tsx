import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import SandboxOfferCard from './SandboxOfferCard.js';
import type { SandboxOffer } from '../lib/workspaceRun.js';

afterEach(cleanup);
const offer: SandboxOffer = { requestId: 'q1', runtime: 'python', why: 'To draw the chart from sales.csv', state: 'asking' };

describe('the question whether to turn a sandbox on', () => {
  it('says which, what for, and what it can reach, and takes either answer', () => {
    const onAnswer = vi.fn();
    render(<SandboxOfferCard offer={offer} onAnswer={onAnswer} />);
    expect(screen.getByRole('group', { name: 'Turn on the Python sandbox?' })).toHaveTextContent(/To draw the chart from sales\.csv.*can't reach your files/);
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    fireEvent.click(screen.getByRole('button', { name: 'Answer without it' }));
    expect(onAnswer.mock.calls).toEqual([[true], [false]]);
  });

  it('says of the Linux VM what it takes', () => {
    render(<SandboxOfferCard offer={{ ...offer, runtime: 'linux', why: '' }} onAnswer={vi.fn()} />);
    expect(screen.getByRole('group', { name: 'Turn on the Linux VM?' })).toHaveTextContent(/600 MB of memory.*24 MB/);
  });

  it('has no button once it is answered', () => {
    for (const [state, said] of [['starting', /Starting the Python sandbox/], ['late', /Went on without the Python sandbox/], ['failed', /did not start.*No room\./]] as const) {
      const { container, unmount } = render(<SandboxOfferCard offer={{ ...offer, state, error: 'No room.' }} onAnswer={vi.fn()} />);
      expect(container).toHaveTextContent(said);
      expect(screen.queryByRole('button')).toBeNull();
      unmount();
    }
  });
});
