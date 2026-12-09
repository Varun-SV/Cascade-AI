import { describe, it, expect } from 'vitest';
import { plainAction } from './plainStatus.js';

describe('plainAction', () => {
  it('says what a known tool does', () => {
    expect(plainAction('Using tool: shell')).toBe('Running commands');
    expect(plainAction('Using tool: web_search')).toBe('Searching the web');
    expect(plainAction('using tool:  generate_image ')).toBe('Drawing a picture');
  });

  it('names any other tool in words', () => {
    expect(plainAction('Using tool: linear__create_issue')).toBe('Using linear create issue');
    expect(plainAction('Using tool: mcp_jira.search')).toBe('Using jira search');
    expect(plainAction('Using tool: [unknown tool — name withheld]')).toBe('Using a tool');
  });

  it('leaves any other status as it is', () => {
    expect(plainAction('Reviewing the draft')).toBe('Reviewing the draft');
  });
});
