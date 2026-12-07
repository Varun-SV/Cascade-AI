// ─────────────────────────────────────────────
//  Cascade AI — OpenAI strict function schemas
// ─────────────────────────────────────────────
//
//  GPT-6 Luna sometimes called a tool with no arguments at all (`shell {}`,
//  "missing required parameter(s)") — on 3 of 12 tasks in one benchmark run.
//  A bare loop sending the same tools in OpenAI's strict mode never did: with
//  `strict: true` the model's arguments are constrained to the schema.
//
//  Strict mode only takes a schema in which every object lists ALL of its
//  properties in `required` and sets `additionalProperties: false`, and which
//  uses only the keywords it supports. Cascade's tool schemas are not written
//  that way, so each one is converted here when it can be:
//
//    - an optional property becomes nullable (`type: [T, 'null']`) and is
//      listed in `required` — the model sends `null` for "not given";
//    - `additionalProperties: false` is set on every object;
//    - keywords strict mode does not support are removed.
//
//  A schema that can't be converted without changing what it accepts (an open
//  object, a `oneOf`, a `$ref`, a property with no type…) is sent as it was,
//  non-strict. On the way back, `dropNullOptionals` turns each `null` for a
//  field the ORIGINAL schema had as optional back into "absent", so a strict
//  call with `cwd: null` behaves exactly like one with no `cwd`.

type Schema = Record<string, unknown>;

/** Kept as they are: what strict mode supports, besides the structure handled below. */
const KEPT = new Set([
  'type', 'description', 'title', 'enum', 'const', 'pattern',
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
  'minItems', 'maxItems',
]);
/** Constraints strict mode does not take: still told to the model, in the description. */
const DESCRIBED: Array<[string, (v: unknown) => string]> = [
  ['format', (v) => `format: ${String(v)}`],
  ['minLength', (v) => `at least ${String(v)} character${v === 1 ? '' : 's'}`],
  ['maxLength', (v) => `at most ${String(v)} character${v === 1 ? '' : 's'}`],
  ['default', (v) => `default: ${JSON.stringify(v)}`],
];
/** Cannot be expressed in strict mode without changing what the schema accepts. */
const UNCONVERTIBLE = new Set([
  'oneOf', 'allOf', 'not', 'if', 'then', 'else', '$ref', '$defs', 'definitions',
  'patternProperties', 'dependentSchemas', 'dependentRequired', 'dependencies', 'prefixItems',
]);
/** OpenAI's limits on a strict schema (conservative: past them, stay non-strict). */
const MAX_DEPTH = 5;
const MAX_PROPERTIES = 100;

class Unconvertible extends Error {}

const isObj = (v: unknown): v is Schema => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The strict-mode form of a tool's input schema, or null when it has none
 * that accepts the same calls. Never modifies `schema`.
 */
export function toStrictSchema(schema: unknown): Schema | null {
  if (!isObj(schema) || schema['type'] !== 'object' || !isObj(schema['properties'])) return null;
  const count = { properties: 0 };
  try {
    return convert(schema, 0, count);
  } catch (err) {
    if (err instanceof Unconvertible) return null;
    throw err;
  }
}

function convert(s: Schema, depth: number, count: { properties: number }): Schema {
  if (depth > MAX_DEPTH) throw new Unconvertible();
  for (const k of Object.keys(s)) if (UNCONVERTIBLE.has(k)) throw new Unconvertible();
  const out: Schema = {};
  for (const [k, v] of Object.entries(s)) if (KEPT.has(k)) out[k] = v;
  const notes = DESCRIBED.filter(([k]) => s[k] !== undefined).map(([k, say]) => say(s[k]));
  if (notes.length) {
    const d = typeof out['description'] === 'string' ? out['description'] : '';
    out['description'] = `${d}${d ? ' ' : ''}(${notes.join('; ')})`;
  }

  if (Array.isArray(s['anyOf'])) {
    out['anyOf'] = (s['anyOf'] as unknown[]).map((b) => {
      if (!isObj(b)) throw new Unconvertible();
      return convert(b, depth + 1, count);
    });
    return out;
  }

  const types = Array.isArray(s['type']) ? s['type'] as unknown[] : [s['type']];
  // Strict mode needs a type to constrain; an enum or const alone is fine.
  if (s['type'] === undefined && !Array.isArray(s['enum']) && !('const' in s)) throw new Unconvertible();

  if (types.includes('object')) {
    const props = s['properties'];
    // An object with no listed properties, or one open to others, accepts
    // keys strict mode would refuse.
    if (!isObj(props)) throw new Unconvertible();
    const extra = s['additionalProperties'];
    if (extra !== undefined && extra !== false) throw new Unconvertible();
    const required = new Set(Array.isArray(s['required']) ? (s['required'] as unknown[]).filter((r): r is string => typeof r === 'string') : []);
    const converted: Schema = {};
    for (const [name, p] of Object.entries(props)) {
      if (!isObj(p)) throw new Unconvertible();
      if (++count.properties > MAX_PROPERTIES) throw new Unconvertible();
      const c = convert(p, depth + 1, count);
      converted[name] = required.has(name) ? c : nullable(c);
    }
    out['properties'] = converted;
    out['required'] = Object.keys(converted);
    out['additionalProperties'] = false;
  }
  if (types.includes('array')) {
    if (!isObj(s['items'])) throw new Unconvertible();
    out['items'] = convert(s['items'], depth + 1, count);
  }
  return out;
}

/** The same schema, also accepting null. */
function nullable(s: Schema): Schema {
  if (Array.isArray(s['anyOf'])) {
    const branches = s['anyOf'] as Schema[];
    return branches.some((b) => b['type'] === 'null') ? s : { ...s, anyOf: [...branches, { type: 'null' }] };
  }
  const out: Schema = { ...s };
  if (out['type'] !== undefined) {
    const types = Array.isArray(out['type']) ? [...out['type'] as unknown[]] : [out['type']];
    if (!types.includes('null')) types.push('null');
    out['type'] = types;
  }
  if (Array.isArray(out['enum']) && !(out['enum'] as unknown[]).includes(null)) out['enum'] = [...out['enum'] as unknown[], null];
  if ('const' in out) return { anyOf: [s, { type: 'null' }] };
  return out;
}

/**
 * A tool call's input with every `null` the ORIGINAL schema had as an optional
 * field removed, at every level the schema describes: a strict-mode model
 * sends `null` for "not given", and the tool must see it as not given. A
 * `null` for a required field, or one the schema itself allows, is left. The
 * input is not modified; the same object comes back when nothing changed.
 */
export function dropNullOptionals<T extends Record<string, unknown>>(input: T, schema: unknown): T {
  return strip(input, schema) as T;
}

function strip(value: unknown, schema: unknown): unknown {
  if (!isObj(schema)) return value;
  if (Array.isArray(value)) {
    if (!isObj(schema['items'])) return value;
    let changed = false;
    const out = value.map((v) => { const s = strip(v, schema['items']); if (s !== v) changed = true; return s; });
    return changed ? out : value;
  }
  if (!isObj(value) || !isObj(schema['properties'])) return value;
  const props = schema['properties'] as Schema;
  const required = new Set(Array.isArray(schema['required']) ? schema['required'] as unknown[] : []);
  let out: Record<string, unknown> | null = null;
  for (const [k, v] of Object.entries(value)) {
    const p = props[k];
    if (v === null && !required.has(k) && isObj(p) && !allowsNull(p)) {
      out ??= { ...value };
      delete out[k];
      continue;
    }
    const s = strip(v, p);
    if (s !== v) { out ??= { ...value }; out[k] = s; }
  }
  return out ?? value;
}

function allowsNull(s: Schema): boolean {
  const t = s['type'];
  if (t === 'null' || (Array.isArray(t) && t.includes('null'))) return true;
  if (Array.isArray(s['enum']) && (s['enum'] as unknown[]).includes(null)) return true;
  return Array.isArray(s['anyOf']) && (s['anyOf'] as unknown[]).some((b) => isObj(b) && allowsNull(b));
}
