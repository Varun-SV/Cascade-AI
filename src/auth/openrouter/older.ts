// OpenRouter as Cascade up to 1.4 knows it: an OpenAI-compatible endpoint. Those versions refuse settings
// that name a provider they don't know. The desktop app updates itself and the terminal doesn't, and both
// read the same files, so what is saved or synced has a form they can read, and is recognized on reading.
//
// They also know one such endpoint at a time: with two, they give the key of neither to the other, and drop
// it at the next save. So where there is another endpoint, OpenRouter is kept apart, where they don't look.
//
// Whoever set OpenRouter up as such an endpoint is recognized the same way. Runs in the browser too.

interface Row { type: string; baseUrl?: string; label?: string }

const BASE_URL = 'https://openrouter.ai/api/v1';
const LABEL = 'OpenRouter';
const OLDER = 'openai-compatible';

function atOpenRouter(row: unknown): boolean {
  if (!isRow(row) || row.type !== OLDER || !row.baseUrl) return false;
  try { return new URL(row.baseUrl).hostname === 'openrouter.ai'; } catch { return false; }
}
const isRow = (row: unknown): row is Row => !!row && typeof row === 'object' && typeof (row as Row).type === 'string';
const isOpenRouter = (row: unknown): boolean => isRow(row) && row.type === 'openrouter';
/** Whether an older version could mix OpenRouter up with something among these. */
export const hasOtherEndpoint = (rows: readonly unknown[]): boolean => rows.some((row) => isRow(row) && row.type === OLDER);

/** The rows as they are saved, and OpenRouter's `apart` from them where there is another endpoint. */
export function openRouterRowsForOlder<T extends object>(rows: readonly T[], other = hasOtherEndpoint(rows)): { rows: T[]; apart: T[] } {
  const mine = rows.filter(isOpenRouter);
  const rest = rows.filter((row) => !isOpenRouter(row));
  if (other) return { rows: rest, apart: mine };
  return { rows: [...rest, ...mine.map((row) => ({ ...row, type: OLDER, baseUrl: BASE_URL, label: (row as Row).label ?? LABEL }))], apart: [] };
}

/** The rows as this version uses them. One is enough: another at OpenRouter stays the endpoint it was. */
export function openRouterRowsFromOlder<T extends object>(rows: readonly T[], apart: readonly T[] = []): T[] {
  if (rows.some(isOpenRouter)) return [...rows];
  const found = rows.find(atOpenRouter);
  if (!found) return [...rows, ...apart.filter(isOpenRouter).slice(0, 1)];
  return rows.map((row) => {
    if (row !== found) return row;
    const { baseUrl: _address, label, ...rest } = row as T & Row;
    return { ...rest, type: 'openrouter', ...(label && label !== LABEL ? { label } : {}) } as unknown as T;
  });
}

/** Models pinned to a tier name their provider: `openrouter:vendor/model`. */
function pinsMoved(models: unknown, from: string, to: string): Record<string, unknown> | undefined {
  if (!models || typeof models !== 'object' || Array.isArray(models)) return undefined;
  const pins = Object.entries(models);
  const prefix = new RegExp(`^(?:${from}:)+`); // a list of models has its ids with one, and a pin puts another before it
  const theirs = (pin: unknown): pin is string => typeof pin === 'string' && pin.startsWith(`${from}:`);
  return pins.some(([, pin]) => theirs(pin)) ? Object.fromEntries(pins.map(([tier, pin]) => [tier, theirs(pin) ? pin.replace(prefix, `${to}:`) : pin])) : undefined;
}

interface Settings { providers?: unknown; models?: unknown }
/** What this version adds for itself. Older ones pass over it, and drop it when they save. */
interface Marks { openRouter?: unknown; openRouterPins?: unknown }

/**
 * A project's settings as they are saved. Its keys are elsewhere, and a row without one would claim the
 * place of another endpoint's key in an older version. So there is none: only the pins, which are marked.
 */
export function openRouterSettingsForOlder<T extends object>(settings: T): T {
  const { providers, models } = settings as Settings;
  if (!Array.isArray(providers)) return settings;
  // With another endpoint beside it, an older version would send the pinned model there.
  const pins = hasOtherEndpoint(providers) ? undefined : pinsMoved(models, 'openrouter', OLDER);
  return { ...settings, providers: providers.filter((row) => !isOpenRouter(row)), ...(pins ? { models: pins, openRouterPins: true } : {}) };
}

/** A synced bundle as it is sent: rows with their keys, and pins. */
export function openRouterBundleForOlder<T extends object>(bundle: T): T {
  const { providers, models } = bundle as Settings;
  if (!Array.isArray(providers) || !providers.some(isOpenRouter)) return bundle;
  const { rows, apart } = openRouterRowsForOlder(providers as object[]);
  const pins = apart.length ? undefined : pinsMoved(models, 'openrouter', OLDER);
  return { ...bundle, providers: rows, ...(pins ? { models: pins } : {}), ...(apart.length ? { openRouter: apart } : {}) };
}

/** Saved settings, or a synced bundle, as this version uses them. Anything else is returned as it came. */
export function openRouterFromOlder<T>(settings: T): T {
  if (!settings || typeof settings !== 'object') return settings;
  const { openRouter, openRouterPins, ...rest } = settings as Settings & Marks;
  const { providers, models } = rest;
  if (!Array.isArray(providers)) return settings;
  const rows = openRouterRowsFromOlder(providers as object[], Array.isArray(openRouter) ? openRouter : []);
  const theirs = openRouterPins === true || atOpenRouter(providers.find((row) => isRow(row) && row.type === OLDER));
  const pins = theirs ? pinsMoved(models, OLDER, 'openrouter') : undefined;
  if (!pins && rows.length === providers.length && rows.every((row, i) => row === providers[i])) return settings;
  return { ...rest, providers: rows, ...(pins ? { models: pins } : {}) } as T;
}
