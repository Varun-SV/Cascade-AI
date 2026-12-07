import { describe, expect, it } from 'vitest';
import { SUPPORTED_PROVIDERS, checkModelSpec } from './models.js';
import { compareVersions, updatePlan } from './update.js';
import { parseExportFormat } from './export.js';

describe('models set', () => {
  it('refuses an unknown provider, with the list', () => {
    const r = checkModelSpec('nosuchprov:foo');
    expect(r).toEqual({ ok: false, error: `Unknown provider "nosuchprov". Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}.` });
    expect(checkModelSpec('openai:').ok).toBe(false);
  });

  it('accepts a model id it doesn\'t know on a known provider, with a warning', () => {
    expect(checkModelSpec('openai:gpt-9-imaginary')).toEqual({
      ok: true, warnings: ["gpt-9-imaginary is not in Cascade's catalogue for openai; it will be checked when a run starts."],
    });
  });

  it('accepts a catalogued model, and any id on a provider with no catalogue, without a word', () => {
    expect(checkModelSpec('openai:gpt-4o-mini')).toEqual({ ok: true, warnings: [] });
    expect(checkModelSpec('ollama:my-local-model')).toEqual({ ok: true, warnings: [] });
    expect(checkModelSpec('gpt-4o-mini')).toEqual({ ok: true, warnings: [] });
  });
});

describe('update', () => {
  it('compares versions as numbers', () => {
    expect(compareVersions('0.99.14', '0.100.0')).toBe(-1);
    expect(compareVersions('0.100.0', '0.99.14')).toBe(1);
    expect(compareVersions('1.0.0-beta.2', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0.0-beta.10', '1.0.0-beta.2')).toBe(1);
    expect(compareVersions('1.2.3', 'v1.2.3')).toBe(0);
    expect(compareVersions('1.2', '1.2.3')).toBeNull();
  });

  it('never downgrades a newer build', () => {
    expect(updatePlan('0.100.0', '0.99.14')).toBe('newer-here');
    expect(updatePlan('0.99.14', '0.99.14')).toBe('up-to-date');
    expect(updatePlan('0.99.14', '0.99.15')).toBe('update');
    expect(updatePlan('0.99.14', 'npm ERR!')).toBe('unknown');
  });
});

describe('export', () => {
  it('takes markdown and json, and refuses anything else', () => {
    expect(parseExportFormat(undefined)).toBe('markdown');
    expect(parseExportFormat('md')).toBe('markdown');
    expect(parseExportFormat('JSON')).toBe('json');
    expect(parseExportFormat('xml')).toBeNull();
  });
});
