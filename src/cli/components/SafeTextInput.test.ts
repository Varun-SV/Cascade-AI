import { PassThrough } from 'node:stream';
import React, { useState } from 'react';
import { render } from 'ink';
import { afterEach, expect, it } from 'vitest';
import { SafeTextInput } from './SafeTextInput.js';

let unmount = () => {};
afterEach(() => unmount());

const settle = () => new Promise((r) => setTimeout(r, 30));

function setup(drawMs = 0) {
  let value = '';
  const sent: string[] = [];
  let setValue: (v: string) => void = () => {};
  function Host() {
    const [v, set] = useState('');
    value = v;
    setValue = set;
    for (const end = Date.now() + drawMs; Date.now() < end;); // a screen that takes a while to draw
    return React.createElement(SafeTextInput, { value: v, onChange: set, onSubmit: (line) => { sent.push(line); if (!line.startsWith('bad')) set(''); }, manageMouseReporting: false });
  }
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const stdout = Object.assign(new PassThrough(), { columns: 80, rows: 24 });
  stdout.resume();
  ({ unmount } = render(React.createElement(Host), { stdin: stdin as never, stdout: stdout as never, patchConsole: false }));
  return {
    sent,
    value: () => value,
    put: async (v: string) => { setValue(v); await settle(); },
    type: async (keys: string) => { stdin.write(keys); await settle(); },
    /** Each key on its own, with next to nothing between them. */
    race: async (keys: string) => { for (const k of keys) { stdin.write(k); await new Promise((r) => setTimeout(r, 1)); } await new Promise((r) => setTimeout(r, 200)); },
  };
}

it('goes on typing after text that was put there from outside', async () => {
  const t = setup();
  await settle();
  await t.put('spoken words');
  await t.type('!');
  expect(t.value()).toBe('spoken words!');
});

it('leaves the cursor where it is while typing in the middle', async () => {
  const t = setup();
  await settle();
  await t.put('ac');
  await t.type('\u001b[D');
  await t.type('b');
  await t.type('b');
  expect(t.value()).toBe('abbc');
});

it('keeps every letter in its place, however quickly they come and slowly they are drawn', async () => {
  const t = setup(4);
  await settle();
  await t.race('write its documentation as a separate part');
  expect(t.value()).toBe('write its documentation as a separate part');
});

it('starts empty after a line is sent, also when the next one is typed at once', async () => {
  const t = setup(4);
  await settle();
  await t.race('first line\rsecond line\rthird');
  expect(t.sent).toEqual(['first line', 'second line']);
  expect(t.value()).toBe('third');
  // Emptied by hand and typed again, sent before that was drawn.
  await t.race('\u007f\u007f\u007f\u007f\u007fa\rb');
  expect(t.sent.at(-1)).toBe('a');
  expect(t.value()).toBe('b');
});

it('deletes and moves by what was typed, however slowly it is drawn', async () => {
  const t = setup(4);
  await settle();
  await t.race('abxd\u007f\u007fcd');
  expect(t.value()).toBe('abcd');
});

it('keeps a line that was not taken, to be put right', async () => {
  const t = setup();
  await settle();
  await t.type('bad ke');
  await t.type('\r');
  await t.type('y');
  expect(t.value()).toBe('bad key');
});

it('takes back as many letters as Backspace was held for, also when they arrive at once', async () => {
  const t = setup();
  await settle();
  await t.type('abcdef');
  await t.type('\u007f\u007f\u007f');
  expect(t.value()).toBe('abc');
  await t.type('\u007f'.repeat(9));
  await t.type('x');
  expect(t.value()).toBe('x');
});

it('lives through colour codes, the mouse and window focus, and types none of them', async () => {
  const t = setup();
  await settle();
  // Ink 6 took the whole terminal down at a colour code, as in output copied from another program.
  await t.type('a\u001b[31mred\u001b[0mb');
  await t.type('\u001b[I');
  await t.type('\u001b[<0;10;20M');
  await t.type('\u001b[O');
  await t.type('c');
  expect(t.value()).toBe('aredbc');
});
