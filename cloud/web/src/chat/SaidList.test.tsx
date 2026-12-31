import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { SaidInChat, UpNextList } from './SaidList.js';
import type { Said } from './useSaid.js';

afterEach(cleanup);
const said = (status: Said['status'], more: Partial<Said> = {}): Said => ({ id: status, text: 'Use Rust', status, ...more });

describe('where a message to a run stands', () => {
  it('shows a status answer as a reply both live and in the saved chat', () => {
    const reply = said('answered', { text: 'Status?', answer: 'A worker is checking the tests.' });
    const { rerender } = render(<SaidInChat items={[reply]} live onLater={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent(reply.answer!);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<SaidInChat items={[reply]} />);
    expect(screen.getByText(reply.answer!)).toBeInTheDocument();
  });

  it('is shown under the words themselves, and can be put off until someone has started on it', () => {
    const onLater = vi.fn();
    const { rerender } = render(<SaidInChat items={[said('passed', { to: ['Backend'] })]} live onLater={onLater} />);
    expect(screen.getByText('Use Rust')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Passed to “Backend”');
    fireEvent.click(screen.getByRole('button', { name: 'After this run instead' }));
    expect(onLater).toHaveBeenCalledWith('passed');
    rerender(<SaidInChat items={[said('working')]} live onLater={onLater} />);
    expect(screen.queryByRole('button')).toBeNull();
    // Read as only a thank-you: nothing is done about it, unless the user says it is the next message.
    rerender(<SaidInChat items={[said('noted', { text: 'Thanks!' })]} live onLater={onLater} />);
    expect(screen.getByRole('status')).toHaveTextContent('Nothing to do for this one');
    fireEvent.click(screen.getByRole('button', { name: 'Send it after this run' }));
    expect(onLater).toHaveBeenLastCalledWith('noted');
    rerender(<SaidInChat items={[said('done'), said('next')]} />);
    expect(screen.getAllByText('Use Rust')).toHaveLength(1); // what was for later is not part of this answer
  });
});

describe('what goes next', () => {
  const on = () => ({ onNow: vi.fn(), onSend: vi.fn(), onRemove: vi.fn() });

  it('can be used now while the run goes on, unless it came too late for it', () => {
    const acts = on();
    render(<UpNextList items={[said('next', { id: 'a', text: 'A tweet' }), said('next', { id: 'b', text: 'Late one', late: true })]} {...acts} />);
    const list = screen.getByRole('list', { name: 'Up next' });
    const [first, second] = within(list).getAllByRole('listitem');
    fireEvent.click(within(first!).getByRole('button', { name: 'Use it now' }));
    expect(acts.onNow).toHaveBeenCalledWith('a');
    expect(second).toHaveTextContent('too late for this answer');
    expect(within(second!).queryByRole('button', { name: 'Use it now' })).toBeNull();
    fireEvent.click(within(second!).getByRole('button', { name: 'Remove: Late one' }));
    expect(acts.onRemove).toHaveBeenCalledWith('b');
  });

  it('waits to be sent by hand after a run that was stopped, and not when it goes by itself', () => {
    const acts = on();
    render(<UpNextList items={[{ ...said('next', { id: 'a', text: 'A tweet' }), waiting: 'asks' }, { ...said('next', { id: 'b', text: 'Next' }), waiting: 'goes' }]} {...acts} />);
    const [first, second] = screen.getAllByRole('listitem');
    fireEvent.click(within(first!).getByRole('button', { name: 'Send' }));
    expect(acts.onSend).toHaveBeenCalledWith('a');
    expect(within(second!).queryByRole('button', { name: /Send|Use it now/ })).toBeNull();
  });

  it('is not there when there is nothing', () => {
    const { container } = render(<UpNextList items={[]} {...on()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
