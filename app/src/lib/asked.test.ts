import { describe, expect, it } from 'vitest';
import type { AgentNode } from '../store/index.js';
import { whoAsks, wishOf } from './asked.js';

const agents = [{ id: 'T3_1', label: 'Fix the refresh' }, { id: 'T3_2', label: 'Direct Request' }, { id: 'T3_3', label: 'Your request' }] as AgentNode[];

describe('a tool that waits for leave', () => {
  it('is asked for by the one who needs it, by their work, never by an inner name', () => {
    expect(whoAsks({ requestedBy: 'T3_1' }, agents)).toBe('Fix the refresh');
    for (const requestedBy of ['T3_2', 'T3_3', 'T3_unknown', '']) expect(whoAsks({ requestedBy }, agents)).toBe('Cascade');
    expect(whoAsks({ requestedBy: 'T3_2', subtaskContext: 'Direct Request' }, [])).toBe('Cascade');
    expect(whoAsks({ requestedBy: 'T3_9', subtaskContext: 'Write the test' }, [])).toBe('Write the test');
    expect(whoAsks({ requestedBy: 'dynamic_tool:sort_files' }, [])).toBe('sort_files, a tool made for this run,');
  });

  it('says what it would do, and shows the lines', () => {
    expect(wishOf('file_edit', { path: '/w/src/a.ts', old_string: 'one\n', new_string: 'two\nthree' }, '/w')).toMatchObject({ does: 'change', what: 'src/a.ts', lines: ['-one', '+two', '+three'], rest: '' });
    expect(wishOf('file_write', { path: 'a.md', content: '# A\r\n\r\nB\r\n' }, '/w')).toMatchObject({ does: 'write', what: 'a.md', lines: ['+# A', '+', '+B'] });
    expect(wishOf('file_delete', { path: 'a.md' }, '/w')).toMatchObject({ does: 'delete', what: 'a.md', lines: [], rest: '' });
    expect(wishOf('shell', { command: 'npm test' }, '/w')).toMatchObject({ does: 'run a command', all: 'commands', typed: 'npm test', rest: '' });
  });

  it('leaves nothing out that it was given', () => {
    expect(wishOf('file_edit', { path: 'a', old_string: 'x', new_string: 'y', replace_all: true }, '')).toMatchObject({ rest: '{\n  "replace_all": true\n}' });
    expect(wishOf('shell', { command: 'ls', cwd: '/etc' }, '')).toMatchObject({ rest: '{\n  "cwd": "/etc"\n}' });
    expect(wishOf('pdf_create', { path: 'a.pdf', pages: 3 }, '')).toMatchObject({ does: 'use pdf_create', typed: 'a.pdf', rest: '{\n  "pages": 3\n}' });
    expect(wishOf('file_edit', { path: 'a', old_string: 'l\n'.repeat(250), new_string: 'new' }, '').lines).toHaveLength(251); // all of it can be seen before it is allowed
    // What is not the text it should be is shown as it came.
    expect(wishOf('file_write', { path: 'a', content: { odd: 1 } }, '')).toMatchObject({ lines: [], rest: '{\n  "content": {\n    "odd": 1\n  }\n}' });
  });
});
