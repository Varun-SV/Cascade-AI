import { describe, it, expect } from 'vitest';
import benchmarkData from '../../../src/core/router/benchmark-data.json' with { type: 'json' };
import { buildImageGenerationBoard, displayName, imageGenerationBoard } from './image-leaderboard.js';

const source = { label: 'Arena Text-to-Image Elo', url: 'https://arena.ai/leaderboard/text-to-image', capturedAt: '2026-09-21', models: { a: 1300, b: 1200, c: 1100, extra: 1500 } };

describe('buildImageGenerationBoard', () => {
  it('ranks by the snapshot percentile, best first, with the Elo from the capture beside it', () => {
    const board = buildImageGenerationBoard({ modalities: { 'image-generation': { c: 10, a: 90, b: 50 } } }, source);
    expect(board.models).toEqual([
      { rank: 1, model: 'a', name: 'A', score: 90, elo: 1300 },
      { rank: 2, model: 'b', name: 'B', score: 50, elo: 1200 },
      { rank: 3, model: 'c', name: 'C', score: 10, elo: 1100 },
    ]);
    expect(board.source).toEqual({ name: 'Arena text-to-image', label: 'Arena Text-to-Image Elo', url: source.url, capturedAt: '2026-09-21' });
  });

  it('keeps a scored model without an Elo, drops one only the capture has, and ignores bad scores', () => {
    const board = buildImageGenerationBoard({ modalities: { 'image-generation': { a: 60, nope: 'x', big: 140, z: 70 } } }, source);
    expect(board.models.map((r) => r.model)).toEqual(['z', 'a']);
    expect(board.models[0]).not.toHaveProperty('elo');
  });

  it('breaks a tie on the Elo', () => {
    const board = buildImageGenerationBoard({ modalities: { 'image-generation': { b: 40, a: 40 } } }, source);
    expect(board.models.map((r) => r.model)).toEqual(['a', 'b']);
  });

  it('no modality in the snapshot: an empty table, not an error', () => {
    expect(buildImageGenerationBoard({}, null).models).toEqual([]);
    expect(buildImageGenerationBoard(null, undefined).models).toEqual([]);
  });
});

describe('displayName', () => {
  it('makes a readable name from the id, versions kept as written', () => {
    expect(displayName('gpt-image-2.5-sunburst')).toBe('GPT Image 2.5 Sunburst');
    expect(displayName('dall-e-3')).toBe('DALL·E 3');
    expect(displayName('mai-image-2.6')).toBe('MAI Image 2.6');
    expect(displayName('recraft-v4')).toBe('Recraft v4');
    expect(displayName('gemini-3.1-flash-image-nano-banana-2')).toBe('Gemini 3.1 Flash Image Nano Banana 2');
  });
});

describe('imageGenerationBoard (the committed snapshot)', () => {
  it('serves every image model the snapshot scores, best first, each with its Arena Elo', () => {
    const board = imageGenerationBoard();
    const scored = Object.keys(benchmarkData.modalities['image-generation']);
    expect(board.models).toHaveLength(scored.length);
    expect(board.models[0]).toMatchObject({ rank: 1, model: 'gpt-image-2.5-sunburst', score: 98, elo: 1421 });
    for (let i = 1; i < board.models.length; i++) expect(board.models[i]!.score).toBeLessThanOrEqual(board.models[i - 1]!.score);
    expect(board.models.every((r) => typeof r.elo === 'number')).toBe(true);
    expect(board.source).toMatchObject({ capturedAt: '2026-09-21', url: 'https://arena.ai/leaderboard/text-to-image' });
  });

  it('is attributed to one source: a second image source would make the percentile an aggregate this label no longer describes', () => {
    // If this fails, image-generation now aggregates more than the Arena capture:
    // update the source attribution in image-leaderboard.ts (and the landing page) with it.
    expect(benchmarkData.modalityComparability['image-generation'].sources).toBe(1);
  });
});
