import { describe, expect, it } from 'vitest';
import { attachedDirFor } from './attached-images.js';
import { GIVEN_DIRS, isGiven } from './given-files.js';

describe('the files the user gave', () => {
  it('are known by where they are put', () => {
    for (const path of [`${attachedDirFor('run 1')}/image-1.png`, `${GIVEN_DIRS.documents}/list.csv`, './attached/list.csv']) expect(isGiven(path), path).toBe(true);
    for (const path of ['attached.png', 'site/attached/a.png', '.cascade/skills/x.md', 'index.html']) expect(isGiven(path), path).toBe(false);
  });
});
