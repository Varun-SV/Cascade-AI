import { describe, it, expect } from 'vitest';
import { buildTitlePrompt, cleanTitle } from './titler.js';
import { detectLocalModelCapability } from './capability.js';

describe('cleanTitle', () => {
  it('strips quotes, a Title: label, and trailing punctuation', () => {
    expect(cleanTitle('"Weekend Trip Plan."')).toBe('Weekend Trip Plan');
    expect(cleanTitle('Title: Debugging the router')).toBe('Debugging the router');
    expect(cleanTitle('`SQL join help`')).toBe('SQL join help');
  });

  it('takes only the first line and caps to 8 words', () => {
    expect(cleanTitle('One two three four five six seven eight nine ten')).toBe('One two three four five six seven eight');
    expect(cleanTitle('Real title\nsome rambling after')).toBe('Real title');
  });

  it('returns empty for blank/garbage', () => {
    expect(cleanTitle('')).toBe('');
    expect(cleanTitle('   ')).toBe('');
    expect(cleanTitle('""')).toBe('');
  });
});

describe('buildTitlePrompt', () => {
  it('titles the request alone while there is no answer yet', () => {
    const p = buildTitlePrompt('plan a trip to Goa', '');
    expect(p).toContain('a chat that starts with the request below');
    expect(p).toContain('User: plan a trip to Goa');
    expect(p).not.toContain('Assistant:');
  });
  it('includes both turns and bounds the length', () => {
    const p = buildTitlePrompt('hello there', 'general kenobi');
    expect(p).toContain('hello there');
    expect(p).toContain('general kenobi');
    const long = buildTitlePrompt('x'.repeat(5000), 'y'.repeat(5000));
    expect(long.length).toBeLessThan(1700);
  });
});

describe('detectLocalModelCapability', () => {
  it('requires WebGPU', () => {
    expect(detectLocalModelCapability({}).supported).toBe(false);
    expect(detectLocalModelCapability({ gpu: {} }).supported).toBe(true);
  });

  it('rejects clearly low-memory devices when memory is reported', () => {
    expect(detectLocalModelCapability({ gpu: {}, deviceMemory: 2 }).supported).toBe(false);
    expect(detectLocalModelCapability({ gpu: {}, deviceMemory: 8 }).supported).toBe(true);
    // Unknown memory (non-Chrome) doesn't block.
    expect(detectLocalModelCapability({ gpu: {} }).supported).toBe(true);
  });
});

describe('cleanTitle with a chatty model', () => {
  // As the sidebar showed them: the model's preamble kept as the title.
  it('gives no title for a line that is only preamble, so the chat keeps the one it has', () => {
    expect(cleanTitle("Sure, here's a specific title that captures the conversation")).toBe('');
    expect(cleanTitle("Here's the short, specific title for this chat")).toBe('');
  });

  it('finds the title after the preamble: quoted, after a colon, or on the next line', () => {
    expect(cleanTitle("Sure, here's a title: \"Clockmaker's Workshop\"")).toBe("Clockmaker's Workshop");
    expect(cleanTitle("Here's a short title: Potoo Identification")).toBe('Potoo Identification');
    expect(cleanTitle("Sure, here's a specific title for it:\n\nSand-burrowing Viper")).toBe('Sand-burrowing Viper');
  });

  it('keeps a plain title as it was', () => {
    expect(cleanTitle('Identify and Annotate Moth')).toBe('Identify and Annotate Moth');
    expect(cleanTitle('Here Comes the Sun lyrics')).toBe('Here Comes the Sun lyrics');
  });

  it('keeps real titles that start like a reply', () => {
    expect(cleanTitle('Oklahoma Travel Guide')).toBe('Oklahoma Travel Guide');
    expect(cleanTitle('Great Gatsby Themes')).toBe('Great Gatsby Themes');
    expect(cleanTitle('Surety Bond Basics')).toBe('Surety Bond Basics');
    expect(cleanTitle('Certainly Uncertain Physics')).toBe('Certainly Uncertain Physics');
    expect(cleanTitle('Here Is New York essay')).toBe('Here Is New York essay');
    expect(cleanTitle('A Good Day to Die Hard review')).toBe('A Good Day to Die Hard review');
    expect(cleanTitle('How About Tomorrow chords')).toBe('How About Tomorrow chords');
  });

  it('still drops the preamble with a reply\'s punctuation', () => {
    expect(cleanTitle('Okay! Here is a title:\nBudget Trip to Goa')).toBe('Budget Trip to Goa');
    expect(cleanTitle('Great!\nTax Slabs Explained')).toBe('Tax Slabs Explained');
    expect(cleanTitle('Sure')).toBe('');
    expect(cleanTitle("Here's one: Moth Camouflage")).toBe('Moth Camouflage');
    expect(cleanTitle('How about: "Potoo Facts"')).toBe('Potoo Facts');
    expect(cleanTitle("I'd suggest \"Viper Habitats\"")).toBe('Viper Habitats');
  });
});
