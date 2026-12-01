import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import LeaderboardSection from './LeaderboardSection.js';
import type { Leaderboard } from '../lib/leaderboard.js';

const row = (model: string, extra: Record<string, unknown> = {}) => ({
  rank: 1, model, runs: 420, successRate: 0.94, score: 0.93, low: 0.91, high: 0.95, confidence: 'high', avgCostUsd: 0.012, avgRetries: 0.1, ...extra,
});
const board: Leaderboard = {
  generatedAt: '2026-11-20T10:00:00Z', totalRuns: 12_400, models: 9,
  tasks: {
    code: [row('claude-sonnet-5-5', { benchmark: 96, trend7d: 1.4 }) as never, row('old-model', { rank: 2, inactive: true, lastRun: '2026-09-01' }) as never],
    analysis: [], creative: [row('gpt-6.2', { runs: 12, confidence: 'low' }) as never], data: [], mixed: [],
  },
};

const withImages: Leaderboard = {
  ...board,
  imageGeneration: {
    source: { name: 'Arena text-to-image', label: 'Arena Text-to-Image Elo', url: 'https://arena.ai/leaderboard/text-to-image', capturedAt: '2026-09-21' },
    models: [
      { rank: 1, model: 'gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst', score: 98, elo: 1421 },
      { rank: 2, model: 'reve-2.1', name: 'Reve 2.1', score: 79 },
    ],
  },
};

afterEach(() => vi.unstubAllGlobals());
const serve = (body: unknown, ok = true) => vi.stubGlobal('fetch', vi.fn(async () => ({ ok, status: ok ? 200 : 503, json: async () => body })));

describe('LeaderboardSection', () => {
  it('shows the measured ranking, the published benchmark beside it, and inactive models kept', async () => {
    serve(board);
    render(<LeaderboardSection h2="" />);
    expect(await screen.findByText('claude-sonnet-5-5')).toBeTruthy();
    expect(screen.getByText(/12k runs across 9 models/)).toBeTruthy();
    expect(screen.getByText('96')).toBeTruthy();
    expect(screen.getByTitle('Last run 2026-09-01').textContent).toBe('inactive');
    expect(screen.getAllByText('91%').length).toBeGreaterThan(0);
  });

  it('switches kind of task, and says when one has nothing ranked yet', async () => {
    serve(board);
    render(<LeaderboardSection h2="" />);
    await screen.findByText('claude-sonnet-5-5');
    fireEvent.click(screen.getByRole('tab', { name: /Writing/ }));
    expect(screen.getByText('gpt-6.2')).toBeTruthy();
    expect(screen.getByText('low confidence')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /Data/ }));
    expect(screen.getByText(/No model has enough runs of this kind yet/)).toBeTruthy();
  });

  it('says so when it cannot load', async () => {
    serve({}, false);
    render(<LeaderboardSection h2="" />);
    await waitFor(() => expect(screen.getByText(/couldn't be loaded/)).toBeTruthy());
  });

  it('explains how it scores, including that no prompt or answer is in it', async () => {
    serve(board);
    render(<LeaderboardSection h2="" />);
    expect(screen.getByText('How we score')).toBeTruthy();
    expect(screen.getByText(/No prompt, answer or account is stored in it/)).toBeTruthy();
  });

  it('shows image generation in a tab of its own: best first, its source, and that it is not comparable', async () => {
    serve(withImages);
    render(<LeaderboardSection h2="" />);
    await screen.findByText('claude-sonnet-5-5');
    const tab = screen.getByRole('tab', { name: /Image generation/ });
    expect(tab.getAttribute('aria-selected')).toBe('false');
    fireEvent.click(tab);
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByText('claude-sonnet-5-5')).toBeNull();

    const table = screen.getByRole('table', { name: /Image-generation models ranked within the Arena text-to-image leaderboard/ });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell')[1]!.textContent)).toEqual(['GPT Image 2.5 Sunburstgpt-image-2.5-sunburst', 'Reve 2.1reve-2.1']);
    expect(within(rows[0]!).getByText('98')).toBeTruthy();
    expect(within(rows[0]!).getByText('1421')).toBeTruthy();
    expect(within(rows[1]!).getByText('—')).toBeTruthy();
    expect(within(table).getByRole('columnheader', { name: /Score/ })).toBeTruthy();

    const source = screen.getByRole('link', { name: 'Arena text-to-image, captured 2026-09-21' });
    expect(source.getAttribute('href')).toBe('https://arena.ai/leaderboard/text-to-image');
    expect(screen.getByText(/ranked within that leaderboard only and are not comparable with the LLM scores/)).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /Coding/ }));
    expect(screen.getByText('claude-sonnet-5-5')).toBeTruthy();
  });

  it('a server without image scores shows no image tab', async () => {
    serve(board);
    render(<LeaderboardSection h2="" />);
    await screen.findByText('claude-sonnet-5-5');
    expect(screen.queryByRole('tab', { name: /Image generation/ })).toBeNull();
  });
});
