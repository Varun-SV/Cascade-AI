// ─────────────────────────────────────────────
//  Cascade Cloud — image-generation quality, beside the model leaderboard
// ─────────────────────────────────────────────
//
//  The text leaderboard ranks what Cascade's own runs measured. Image models
//  are not routed through that pool, so this table is the published ranking
//  only: `modalities["image-generation"]` in the committed benchmark snapshot
//  (core/router/benchmark-data.json), a 0–100 percentile within the Arena
//  (formerly LMArena) Text-to-Image leaderboard, with the raw Elo from the
//  capture it was made from (scripts/benchmarks/sources/).
//
//  Both files are bundled at build time, the same snapshot the SDK bundles for
//  routing: no network fetch, and nothing read from disk at runtime. A modality
//  score is a rank within ONE source and means nothing next to a text score
//  (docs/benchmark-aggregation.md, "Non-text modalities"), so it is served as a
//  field of its own and never mixed into the text rows.

import benchmarkData from '../../../src/core/router/benchmark-data.json' with { type: 'json' };
import arenaSource from '../../../scripts/benchmarks/sources/image-generation-arena.json' with { type: 'json' };

export interface ImageGenerationRow {
  rank: number;
  /** The model id as the source names it. */
  model: string;
  /** A readable name made from the id. */
  name: string;
  /** Percentile within the source's own model set, 0–100. Not comparable with text scores. */
  score: number;
  /** The source's raw Elo, when the capture has the model. */
  elo?: number;
}

export interface ImageGenerationBoard {
  source: {
    /** Short name for a caption: "Arena text-to-image". */
    name: string;
    /** The capture's own label. */
    label: string;
    url: string;
    /** YYYY-MM-DD. */
    capturedAt: string;
  };
  /** Best first. */
  models: ImageGenerationRow[];
}

interface SnapshotShape { modalities?: Record<string, Record<string, unknown>> }
interface SourceShape { label?: unknown; url?: unknown; capturedAt?: unknown; models?: Record<string, unknown> }

const UPPER = new Set(['gpt', 'mai']);

/**
 * "gpt-image-2.5-sunburst" → "GPT Image 2.5 Sunburst", "dall-e-3" → "DALL·E 3".
 * Words are capitalised, versions ("2.5", "v4", "2k", "001") kept as written.
 */
export function displayName(id: string): string {
  const words = id.replace(/^dall-e(?=-|$)/i, 'DALL·E').split('-').filter(Boolean);
  return words.map((w) => {
    if (w === 'DALL·E' || /\d/.test(w)) return w;
    return UPPER.has(w.toLowerCase()) ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1);
  }).join(' ');
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const text = (s: unknown, fallback: string): string => (typeof s === 'string' && s ? s : fallback);

/**
 * The ranking, best first: the snapshot's percentile decides the order, the Elo
 * breaks a tie. A model the snapshot scores is kept even if the capture lacks
 * its Elo; one the capture has but the snapshot doesn't score is left out.
 */
export function buildImageGenerationBoard(snapshot: unknown, source: unknown): ImageGenerationBoard {
  const scores = (snapshot as SnapshotShape | null)?.modalities?.['image-generation'] ?? {};
  const src = (source ?? {}) as SourceShape;
  const elos = src.models && typeof src.models === 'object' ? src.models : {};
  const rows = Object.entries(scores)
    .filter((e): e is [string, number] => finite(e[1]) && e[1] >= 0 && e[1] <= 100)
    .map(([model, score]) => {
      const elo = elos[model];
      return { model, name: displayName(model), score: Math.round(score), ...(finite(elo) ? { elo: Math.round(elo) } : {}) };
    })
    .sort((a, b) => b.score - a.score || (b.elo ?? 0) - (a.elo ?? 0) || a.model.localeCompare(b.model));
  return {
    source: {
      name: 'Arena text-to-image',
      label: text(src.label, 'Arena Text-to-Image Elo'),
      url: text(src.url, 'https://arena.ai/leaderboard/text-to-image'),
      capturedAt: text(src.capturedAt, ''),
    },
    models: rows.map((r, i) => ({ rank: i + 1, ...r })),
  };
}

let built: ImageGenerationBoard | null = null;

/** The committed snapshot's image-generation ranking. Made once: it only changes with a release. */
export function imageGenerationBoard(): ImageGenerationBoard {
  built ??= buildImageGenerationBoard(benchmarkData, arenaSource);
  return built;
}
