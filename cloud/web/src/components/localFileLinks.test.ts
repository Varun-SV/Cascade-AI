import { describe, it, expect } from 'vitest';
import { localFilePath } from './localFileLinks.js';

describe('localFilePath', () => {
  it('reads a relative link as a file in the run\'s workspace', () => {
    expect(localFilePath('stories.pdf')).toBe('stories.pdf');
    expect(localFilePath('./out/stories.pdf')).toBe('out/stories.pdf');
    expect(localFilePath('my%20stories.pdf')).toBe('my stories.pdf');
    expect(localFilePath('agents.md#top')).toBe('agents.md');
  });

  it('reads a sandbox: link and a path in the sandbox\'s home folder as workspace files', () => {
    expect(localFilePath('sandbox:stories.pdf')).toBe('stories.pdf');
    expect(localFilePath('sandbox:/home/sandbox/stories.pdf')).toBe('stories.pdf');
    expect(localFilePath('sandbox:/tmp/x.csv')).toBe('/tmp/x.csv');
    expect(localFilePath('/home/sandbox/report.csv')).toBe('report.csv');
  });

  it('leaves real links alone: web addresses, site paths, anchors', () => {
    for (const href of ['https://example.com/a.pdf', 'mailto:a@example.com', '/api/files/abc', '//cdn.example.com/x.js', '#section', '?q=1', '', undefined]) {
      expect(localFilePath(href)).toBeNull();
    }
  });
});
