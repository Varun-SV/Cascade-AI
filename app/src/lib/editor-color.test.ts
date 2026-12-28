import { expect, it } from 'vitest';
import { editorColor } from './editor-color.js';

it('gives the editor a colour in the length it takes, whatever the build made of it', () => {
  expect(['#fff', ' #FFFFFF ', '#0f8a', '#0e111780'].map((c) => editorColor(c, '#000000'))).toEqual(['#ffffff', '#FFFFFF', '#00ff88aa', '#0e111780']);
  expect(['', 'rgba(0, 0, 0, 0.5)', 'white', '#ff', 'var(--x)'].map((c) => editorColor(c, '#1b1c1e'))).toEqual(Array(5).fill('#1b1c1e'));
});
