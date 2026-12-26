import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import ComparisonSection from './ComparisonSection.js';
import { BUGS, COMPARED, tally } from '../lib/comparison.js';

afterEach(cleanup);

describe('ComparisonSection', () => {
  it('shows a mark for every run, in words as well, and the totals that follow from them', () => {
    render(<ComparisonSection h2="" />);
    const section = screen.getByRole('region', { name: 'Against one model on its own.' });
    const runs = within(section).getAllByRole('listitem');
    expect(runs).toHaveLength(42);
    expect(runs.filter((run) => /^All \d+ checks passed$/.test(run.title))).toHaveLength(30);
    expect(within(section).getAllByText('2 of 22 checks missed')).toHaveLength(1);
    const totals = within(section).getByRole('table', { name: 'All runs together' });
    expect(within(totals).getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual([
      'Runs with nothing missed16 of 2114 of 21', 'Missed, of 537 checks69', 'Cost of a run$0.58$0.10', 'Time of a run6 min1.5 min',
    ]);
  });

  it('says what it costs, how small the test is, and where the model alone did better', () => {
    render(<ComparisonSection h2="" />);
    expect(screen.getByText(/nothing in 16 of 21 runs, the model alone in 14\. It takes longer and costs more/)).toBeVisible();
    expect(screen.getByText(/never used them to tune Cascade\.\s+42 runs of 7 jobs are still a small test/)).toBeVisible();
    expect(screen.getByText(/single bugs that are described exactly/)).toHaveTextContent('Where the model alone did better: sports club fees and class trip handouts, and single bugs that are described exactly. Of 42 from SWE-bench Verified, Cascade fixed 34 and the model alone 36, for less.');
    expect(screen.getByRole('link', { name: 'How we measured' })).toHaveAttribute('href', expect.stringContaining('#how-cascade-compares-with-a-model-on-its-own'));
  });

  it('has the same numbers as the README', () => {
    const readme = fs.readFileSync(path.resolve(__dirname, '../../../../README.md'), 'utf8');
    const section = readme.slice(readme.indexOf('## How Cascade compares with a model on its own\n'), readme.indexOf('## Install and quick start\n'));
    const rows = section.split('\n').map((line) => line.split('|').map((cell) => cell.replace(/\*\*/g, '').trim()).slice(1, -1));
    const jobs = rows.filter((row) => row.length === 4 && /^\d+$/.test(row[1]!));
    expect(jobs.map(([, checks, ours, theirs]) => [Number(checks), ours, theirs])).toEqual(COMPARED.map((one) => [one.checks, one.cascade.join(', '), one.alone.join(', ')]));
    const [cascade, alone] = [tally('cascade'), tally('alone')];
    expect(rows).toContainEqual(['Runs with nothing missed', `${cascade.full} of ${cascade.runs}`, `${alone.full} of ${alone.runs}`]);
    expect(rows).toContainEqual([`Checks missed, of ${cascade.checks}`, `${cascade.missed}`, `${alone.missed}`]);
    expect(rows).toContainEqual(['Cost of a run, on average', `$${cascade.usd.toFixed(2)}`, `$${alone.usd.toFixed(2)}`]);
    expect(rows).toContainEqual(['Bugs fixed', `${BUGS.cascade}`, `${BUGS.alone}`]);
    expect(rows).toContainEqual(['Time of a run, on average', `${cascade.minutes} min`, `${alone.minutes} min`]);
  });
});
