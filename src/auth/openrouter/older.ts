// OpenRouter as Cascade up to 1.4 knows it: an OpenAI-compatible endpoint. Those versions refuse settings
// that name a provider they don't know. The desktop app updates itself and the terminal doesn't, and both
// read the same key file, so what is saved or synced keeps the older form and is recognized on reading.
// Whoever set OpenRouter up as such an endpoint is recognized the same way.
//
// Runs in the browser too.

interface Row { type: string; baseUrl?: string; label?: string }

const BASE_URL = 'https://openrouter.ai/api/v1';
const LABEL = 'OpenRouter';
const OLDER = 'openai-compatible';

function atOpenRouter(row: Row): boolean {
  if (row.type !== OLDER || !row.baseUrl) return false;
  try { return new URL(row.baseUrl).hostname === 'openrouter.ai'; } catch { return false; }
}
const isRow = (row: unknown): row is Row => !!row && typeof row === 'object' && typeof (row as Row).type === 'string';

/** The rows as they are saved. OpenRouter's goes last: older versions send every compatible model to the first such endpoint. */
export function openRouterRowsForOlder<T extends object>(rows: readonly T[]): T[] {
  const mine = rows.filter((row) => isRow(row) && row.type === 'openrouter');
  if (!mine.length) return [...rows];
  return [...rows.filter((row) => !mine.includes(row)), ...mine.map((row) => ({ ...row, type: OLDER, baseUrl: BASE_URL, label: (row as Row).label ?? LABEL }))];
}

/** The rows as this version uses them. One is enough: another at OpenRouter stays the endpoint it was. */
export function openRouterRowsFromOlder<T extends object>(rows: readonly T[]): T[] {
  if (rows.some((row) => isRow(row) && row.type === 'openrouter')) return [...rows];
  const found = rows.find((row) => isRow(row) && atOpenRouter(row));
  return rows.map((row) => {
    if (row !== found) return row;
    const { baseUrl: _address, label, ...rest } = row as T & Row;
    return { ...rest, type: 'openrouter', ...(label && label !== LABEL ? { label } : {}) } as unknown as T;
  });
}

/** Models pinned to a tier name their provider: `openrouter:vendor/model`. */
function pinsMoved(models: unknown, from: string, to: string): unknown {
  if (!models || typeof models !== 'object' || Array.isArray(models)) return models;
  return Object.fromEntries(Object.entries(models).map(([tier, pin]) => [tier, typeof pin === 'string' && pin.startsWith(`${from}:`) ? `${to}${pin.slice(from.length)}` : pin]));
}

/** Settings, or a synced bundle, as they are saved: rows and pins. */
export function openRouterForOlder<T extends object>(settings: T): T {
  const { providers, models } = settings as { providers?: unknown; models?: unknown };
  if (!Array.isArray(providers) || !providers.some((row) => isRow(row) && row.type === 'openrouter')) return settings;
  // With another endpoint beside it, an older version would send the pinned model there.
  const alone = !providers.some((row) => isRow(row) && row.type === OLDER);
  return { ...settings, providers: openRouterRowsForOlder(providers as object[]), ...(models !== undefined && alone ? { models: pinsMoved(models, 'openrouter', OLDER) } : {}) };
}

/** Saved settings, or a synced bundle, as this version uses them. Anything else is returned as it came. */
export function openRouterFromOlder<T>(settings: T): T {
  if (!settings || typeof settings !== 'object') return settings;
  const { providers, models } = settings as { providers?: unknown; models?: unknown };
  if (!Array.isArray(providers)) return settings;
  const rows = openRouterRowsFromOlder(providers as object[]);
  if (rows.every((row, i) => row === providers[i])) return settings;
  const first = providers.find((row) => isRow(row) && row.type === OLDER) as Row;
  return { ...settings, providers: rows, ...(models !== undefined && atOpenRouter(first) ? { models: pinsMoved(models, OLDER, 'openrouter') } : {}) };
}
