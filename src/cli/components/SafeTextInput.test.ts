import { PassThrough } from 'node:stream';
import React, { useState } from 'react';
import { render } from 'ink';
import { afterEach, expect, it } from 'vitest';
import { SafeTextInput } from './SafeTextInput.js';

let unmount = () => {};
afterEach(() => unmount());

const settle = () => new Promise((r) => setTimeout(r, 30));

function setup() {
  let value = '';
  let setValue: (v: string) => void = () => {};
  function Host() {
    const [v, set] = useState('');
    value = v;
    setValue = set;
    return React.createElement(SafeTextInput, { value: v, onChange: set, manageMouseReporting: false });
  }
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const stdout = Object.assign(new PassThrough(), { columns: 80, rows: 24 });
  stdout.resume();
  ({ unmount } = render(React.createElement(Host), { stdin: stdin as never, stdout: stdout as never, patchConsole: false }));
  return {
    value: () => value,
    put: async (v: string) => { setValue(v); await settle(); },
    type: async (keys: string) => { stdin.write(keys); await settle(); },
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
