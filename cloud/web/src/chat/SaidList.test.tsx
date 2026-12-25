import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { SaidInChat, UpNextList, standing } from './SaidList.js';
import type { Said } from './useSaid.js';

afterEach(cleanup);
const said = (status: Said['status'], more: Partial<Said> = {}): Said => ({ id: status, text: 'Use Rust', status, ...more });

describe('where a message to a run stands', () => {
  it.each([
    [said('sorting'), false, 'Reading it…'],
    [said('passed', { to: ['Backend'] }), false, 'Passed to “Backend”'],
    [said('passed'), false, 'Passed on'],
    [said('working', { to: ['Backend'] }), false, '“Backend” is working it in'],
    [said('working', { to: ['Backend', 'Docs'] }), false, '“Backend” and “Docs” are working it in'],
    [said('done', { to: ['Backend', 'Docs', 'Site', 'Tests'] }), true, 'Worked in by “Backend”, “Docs” and 2 more'],
    [said('done'), true, 'Worked in'],
    // Nobody said it is in, and the run is over: the answer is where to look.
    [said('working', { to: ['Backend'] }), true, 'Passed to “Backend”. Check the answer for it'],
    [said('done', { to: ['x'.repeat(80)] }), true, `Worked in by “${'x'.repeat(47)}…”`],
  ])('is said in plain words: %j', (s, over, words) => {
    expect(standing(s, over)).toBe(words);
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
