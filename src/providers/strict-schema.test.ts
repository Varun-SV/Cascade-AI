// ─────────────────────────────────────────────
//  Cascade AI — OpenAI strict function schemas
// ─────────────────────────────────────────────

import { describe, expect, it } from 'vitest';
import { toStrictSchema, dropNullOptionals } from './strict-schema.js';
import { toOpenAITools, toResponsesTools } from './openai.js';
import type { ToolDefinition } from '../types.js';

const SHELL = {
  type: 'object',
  properties: {
    command: { type: 'string', description: 'The command', minLength: 1 },
    cwd: { type: 'string', description: 'Working directory' },
    timeout: { type: 'number', minimum: 1 },
    mode: { type: 'string', enum: ['fg', 'bg'], default: 'fg' },
  },
  required: ['command'],
};

describe('toStrictSchema', () => {
  it('lists every property in required, makes the optional ones nullable, and closes the object', () => {
    expect(toStrictSchema(SHELL)).toEqual({
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command (at least 1 character)' },
        cwd: { type: ['string', 'null'], description: 'Working directory' },
        timeout: { type: ['number', 'null'], minimum: 1 },
        mode: { type: ['string', 'null'], enum: ['fg', 'bg', null], description: '(default: "fg")' },
      },
      required: ['command', 'cwd', 'timeout', 'mode'],
      additionalProperties: false,
    });
  });

  it('closes every nested object, inside arrays too, and leaves the input untouched', () => {
    const schema = {
      type: 'object',
      properties: {
        edits: {
          type: 'array',
          items: {
            type: 'object',
            properties: { find: { type: 'string' }, replace: { type: 'string' }, all: { type: 'boolean' } },
            required: ['find', 'replace'],
          },
        },
        opts: { type: 'object', properties: { dry: { type: 'boolean' } } },
      },
      required: ['edits'],
    };
    const before = JSON.stringify(schema);
    const strict = toStrictSchema(schema)!;
    expect(JSON.stringify(schema)).toBe(before);
    const item = (strict['properties'] as any).edits.items;
    expect(item).toEqual({
      type: 'object',
      properties: { find: { type: 'string' }, replace: { type: 'string' }, all: { type: ['boolean', 'null'] } },
      required: ['find', 'replace', 'all'],
      additionalProperties: false,
    });
    const opts = (strict['properties'] as any).opts;
    expect(opts.type).toEqual(['object', 'null']);
    expect(opts.additionalProperties).toBe(false);
    expect(opts.required).toEqual(['dry']);
  });

  it('a tool with no parameters converts to an empty closed object', () => {
    expect(toStrictSchema({ type: 'object', properties: {} })).toEqual({ type: 'object', properties: {}, required: [], additionalProperties: false });
  });

  it('keeps anyOf, adding a null branch for an optional one', () => {
    const strict = toStrictSchema({
      type: 'object',
      properties: { v: { anyOf: [{ type: 'string' }, { type: 'number' }] } },
    })!;
    expect((strict['properties'] as any).v).toEqual({ anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }] });
  });

  it('falls back (null) for a schema it cannot make strict without changing what it accepts', () => {
    const cases: unknown[] = [
      { type: 'object', properties: { env: { type: 'object', additionalProperties: { type: 'string' } } } },
      { type: 'object', properties: { meta: { type: 'object' } } },
      { type: 'object', properties: { x: { oneOf: [{ type: 'string' }, { type: 'number' }] } } },
      { type: 'object', properties: { x: { $ref: '#/$defs/x' } } },
      { type: 'object', properties: { list: { type: 'array' } } },
      { type: 'object', properties: { anything: { description: 'any value' } } },
      { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: true },
      { type: 'object' },
      { type: 'string' },
      undefined,
    ];
    for (const c of cases) expect(toStrictSchema(c), JSON.stringify(c)).toBeNull();
  });

  it('stays non-strict past the nesting limit', () => {
    let s: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < 8; i++) s = { type: 'object', properties: { n: s }, required: ['n'] };
    expect(toStrictSchema(s)).toBeNull();
  });
});

describe('tools sent to OpenAI', () => {
  const tools: ToolDefinition[] = [
    { name: 'shell', description: 'Run a command', inputSchema: SHELL } as ToolDefinition,
    { name: 'http', description: 'Free-form', inputSchema: { type: 'object', properties: { headers: { type: 'object', additionalProperties: true } } } } as ToolDefinition,
  ];

  it('Chat Completions: strict where the schema converts, as written where it does not', () => {
    const [shell, http] = toOpenAITools(tools, true);
    expect(shell!.function.strict).toBe(true);
    expect((shell!.function.parameters as any).additionalProperties).toBe(false);
    expect(http!.function.strict).toBeUndefined();
    expect(http!.function.parameters).toBe(tools[1]!.inputSchema);
  });

  it('Chat Completions for Azure and OpenAI-compatible gateways: unchanged', () => {
    const [shell] = toOpenAITools(tools);
    expect(shell!.function.strict).toBeUndefined();
    expect(shell!.function.parameters).toBe(SHELL);
  });

  it('Responses: strict where the schema converts', () => {
    const [shell, http] = toResponsesTools(tools);
    expect(shell!.strict).toBe(true);
    expect((shell!.parameters as any).required).toEqual(['command', 'cwd', 'timeout', 'mode']);
    expect(http!.strict).toBe(false);
    expect(http!.parameters).toBe(tools[1]!.inputSchema);
  });
});

describe('dropNullOptionals — null for an optional field is absent', () => {
  it('a strict call with cwd: null is the call with no cwd', () => {
    const strictCall = { command: 'ls', cwd: null, timeout: null, mode: null };
    expect(dropNullOptionals(strictCall, SHELL)).toEqual({ command: 'ls' });
    expect('cwd' in dropNullOptionals(strictCall, SHELL)).toBe(false);
  });

  it('leaves a null for a required field (so it is still reported missing), and one the schema allows', () => {
    const schema = { type: 'object', properties: { command: { type: 'string' }, note: { type: ['string', 'null'] } }, required: ['command'] };
    expect(dropNullOptionals({ command: null, note: null }, schema)).toEqual({ command: null, note: null });
  });

  it('works at every level the schema describes, and returns the same object when nothing changes', () => {
    const schema = {
      type: 'object',
      properties: {
        edits: { type: 'array', items: { type: 'object', properties: { find: { type: 'string' }, all: { type: 'boolean' } }, required: ['find'] } },
      },
    };
    expect(dropNullOptionals({ edits: [{ find: 'a', all: null }, { find: 'b', all: true }] }, schema))
      .toEqual({ edits: [{ find: 'a' }, { find: 'b', all: true }] });
    const unchanged = { edits: [{ find: 'a' }] };
    expect(dropNullOptionals(unchanged, schema)).toBe(unchanged);
  });
});

describe('toStrictSchema — constraints the model is still told', () => {
  it('keeps pattern, and says format and length limits in the description', () => {
    const out = toStrictSchema({
      type: 'object',
      properties: { branch: { type: 'string', description: 'Branch name', pattern: '^[a-z0-9-]+$', maxLength: 40, format: 'hostname' } },
      required: ['branch'],
    })!;
    const branch = (out['properties'] as Record<string, Record<string, unknown>>)['branch']!;
    expect(branch['pattern']).toBe('^[a-z0-9-]+$');
    expect(branch['description']).toBe('Branch name (format: hostname; at most 40 characters)');
    expect(branch).not.toHaveProperty('maxLength');
  });
});
