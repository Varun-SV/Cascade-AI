import { describe, expect, it, vi } from 'vitest';
import { attachSandboxBridge, type SandboxSocket } from './bridge';
import { createPythonSandbox, type BrowserSandbox } from './sandbox';
import { PYTHON_SANDBOX_TOOLS } from './tools';

function fakeSocket() {
  const handlers = new Map<string, Set<(m: unknown) => void>>();
  const sent: Array<{ event: string; msg: { key: string; frame: string } }> = [];
  const socket: SandboxSocket = {
    on: (e, fn) => { if (!handlers.has(e)) handlers.set(e, new Set()); handlers.get(e)!.add(fn); },
    off: (e, fn) => { handlers.get(e)?.delete(fn); },
    emit: (event, msg) => { sent.push({ event, msg: msg as { key: string; frame: string } }); },
  };
  const fire = (e: string, m: unknown) => { for (const fn of handlers.get(e) ?? []) fn(m); };
  const frames = () => sent.filter((s) => s.event === 'sandbox:frame').map((s) => ({ key: s.msg.key, ...JSON.parse(s.msg.frame) }));
  return { socket, fire, frames, handlers };
}

function fakeSandbox(over: Partial<BrowserSandbox> = {}): BrowserSandbox {
  return {
    runtime: 'python', label: 'Python sandbox in this browser', tools: PYTHON_SANDBOX_TOOLS, status: 'ready',
    boot: vi.fn(async () => {}),
    call: vi.fn(async (tool: string) => (tool === 'shell' ? { ok: true as const, output: 'hi\n' } : { ok: false as const, error: 'nope' })),
    files: async () => [], read: async () => new Uint8Array(), onStatus: () => () => {}, dispose: () => {},
    ...over,
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('attachSandboxBridge', () => {
  it('answers a run\'s open with the protocol\'s ready frame, after booting the sandbox', async () => {
    const { socket, fire, frames } = fakeSocket();
    const sandbox = fakeSandbox();
    attachSandboxBridge(socket, () => sandbox);
    fire('sandbox:open', { key: 'sb:1', runtime: 'python' });
    await tick();
    expect(sandbox.boot).toHaveBeenCalled();
    expect(frames()).toEqual([{ key: 'sb:1', v: 1, t: 'ready', tools: PYTHON_SANDBOX_TOOLS, label: 'Python sandbox in this browser' }]);
  });

  it('runs a call and sends its result under the same key and id, failures as errors', async () => {
    const { socket, fire, frames } = fakeSocket();
    const sandbox = fakeSandbox();
    attachSandboxBridge(socket, () => sandbox);
    fire('sandbox:open', { key: 'sb:1', runtime: 'python' });
    await tick();
    fire('sandbox:frame', { key: 'sb:1', frame: JSON.stringify({ v: 1, t: 'call', id: 'c1', tool: 'shell', input: { command: 'echo hi' } }) });
    fire('sandbox:frame', { key: 'sb:1', frame: JSON.stringify({ v: 1, t: 'call', id: 'c2', tool: 'file_read', input: { path: 'x' } }) });
    await tick();
    expect(sandbox.call).toHaveBeenCalledWith('shell', { command: 'echo hi' });
    expect(frames().slice(1)).toEqual([
      { key: 'sb:1', v: 1, t: 'result', id: 'c1', ok: true, output: 'hi\n' },
      { key: 'sb:1', v: 1, t: 'result', id: 'c2', ok: false, error: 'nope' },
    ]);
  });

  it('refuses a tool the sandbox does not have, and ignores frames for a key it never opened or has closed', async () => {
    const { socket, fire, frames } = fakeSocket();
    const sandbox = fakeSandbox();
    attachSandboxBridge(socket, () => sandbox);
    fire('sandbox:frame', { key: 'sb:other', frame: JSON.stringify({ v: 1, t: 'call', id: 'c0', tool: 'shell', input: {} }) });
    fire('sandbox:open', { key: 'sb:1', runtime: 'python' });
    await tick();
    fire('sandbox:frame', { key: 'sb:1', frame: JSON.stringify({ v: 1, t: 'call', id: 'c1', tool: 'git', input: {} }) });
    await tick();
    expect(frames().at(-1)).toEqual({ key: 'sb:1', v: 1, t: 'result', id: 'c1', ok: false, error: 'This sandbox has no git tool.' });
    fire('sandbox:close', { key: 'sb:1' });
    fire('sandbox:frame', { key: 'sb:1', frame: JSON.stringify({ v: 1, t: 'call', id: 'c2', tool: 'shell', input: {} }) });
    await tick();
    expect(sandbox.call).not.toHaveBeenCalled();
  });

  it('sends no ready frame when the sandbox cannot start or this browser has none, and tells the server why', async () => {
    const { socket, fire, frames } = fakeSocket();
    const failedTo: unknown[] = [];
    const emit = socket.emit;
    socket.emit = (event, msg) => { if (event === 'sandbox:failed') failedTo.push(msg); return emit(event, msg); };
    const errors: string[] = [];
    attachSandboxBridge(socket, (rt) => (rt === 'python' ? fakeSandbox({ boot: async () => { throw new Error('no wasm'); } }) : null), { onError: (_k, m) => errors.push(m) });
    fire('sandbox:open', { key: 'sb:1', runtime: 'python' });
    fire('sandbox:open', { key: 'sb:2', runtime: 'vm' });
    fire('sandbox:open', { key: 'bad key!', runtime: 'python' });
    await tick();
    expect(frames()).toEqual([]);
    expect(errors).toEqual(['This browser cannot run a vm sandbox here.', 'no wasm']);
    expect(failedTo).toEqual([{ key: 'sb:2', error: 'This browser cannot run a vm sandbox here.' }, { key: 'sb:1', error: 'no wasm' }]);
  });

  it('stops listening when detached', () => {
    const { socket, handlers } = fakeSocket();
    const detach = attachSandboxBridge(socket, () => fakeSandbox());
    detach();
    expect([...handlers.values()].every((s) => s.size === 0)).toBe(true);
  });
});

describe('the pages a run may have changed', () => {
  const old = Array.from({ length: 60 }, (_, n) => `p${n}.html`);
  async function list(site: Record<string, string>, touched?: string[]) {
    const { socket, fire, frames } = fakeSocket();
    const sandbox = fakeSandbox({
      files: async () => Object.entries(site).map(([path, text]) => ({ path, size: text.length })),
      read: vi.fn(async (path: string) => new TextEncoder().encode(site[path])),
    });
    attachSandboxBridge(socket, () => sandbox);
    fire('sandbox:open', { key: 'sb:1', runtime: 'python' });
    await tick();
    fire('sandbox:frame', { key: 'sb:1', frame: JSON.stringify({ v: 1, t: 'call', id: 'a', tool: '_pages', input: { touched } }) });
    await tick();
    const result = frames().find((f) => f.id === 'a');
    expect(result.ok).toBe(true);
    return { pages: JSON.parse(result.output), read: sandbox.read };
  }

  it('selects only the edited HTML file before truncating a long list, in the same spelling as a snapshot', async () => {
    const site = { ...Object.fromEntries(old.map((p) => [p, ''])), 'z.html': '', 'site/z.html': '', 'node_modules/index.html': '' };
    const { pages, read } = await list(site, ['/home/sandbox/site/z.html', './site//z.html', 'node_modules/index.html']);
    expect(pages).toEqual(['site/z.html']);
    expect(read).not.toHaveBeenCalled();
    expect((await list(site, ['missing/z.html'])).pages).toEqual([]);
  });

  it('checks a directly edited page first, then the pages using a shared asset, including relative references', async () => {
    const site = { 'index.html': '', 'a.html': '<link href="shared/main.css">', 'shop/b.html': '<link href="../shared/main.css?dark">', 'z.html': '', 'shared/main.css': '' };
    expect((await list(site, ['./shared/main.css', 'z.html'])).pages).toEqual(['z.html', 'a.html', 'shop/b.html']);
  });

  it('checks the index that imports a changed script even when another page names it directly', async () => {
    const site = {
      'index.html': '<script type="module" src="scripts/boot.js">', 'scripts/boot.js': 'import "../shared.js"',
      'about.html': '<script src="shared.js">', 'shared.js': '',
      'shop/index.html': '<script src="unrelated.js">', 'shop/unrelated.js': '',
    };
    const { pages, read } = await list(site, ['shared.js']);
    expect(pages.sort()).toEqual(['about.html', 'index.html']);
    expect(read).not.toHaveBeenCalledWith('shop/unrelated.js');
  });

  it('checks the non-index page that imports a changed script instead of an unrelated index', async () => {
    const site = {
      'index.html': '<h1>Home</h1>', 'about.html': '<script type="module" src="boot.js"></script>',
      'boot.js': 'import "./shared.js"', 'shared.js': '', 'other.js': '',
    };
    expect((await list(site, ['shared.js'])).pages).toEqual(['about.html']);
    expect((await list(site, ['other.js'])).pages).toEqual(['index.html']);
  });

  it('distinguishes same-named scripts imported by pages in different folders', async () => {
    const site = {
      'docs/index.html': '', 'docs/about.html': '<script type="module" src="boot.js"></script>',
      'docs/boot.js': 'import "./shared.js"', 'docs/shared.js': '',
      'shop/index.html': '', 'shop/about.html': '<script type="module" src="boot.js"></script>',
      'shop/boot.js': 'import "./shared.js"', 'shop/shared.js': '',
    };
    expect((await list(site, ['docs/shared.js'])).pages).toEqual(['docs/about.html']);
    expect((await list(site, ['shop/shared.js'])).pages).toEqual(['shop/about.html']);
  });

  it.each([
    'fetch("./items.json")',
    'new Request("./items.json")',
    'const xhr = new XMLHttpRequest(); xhr.open("GET", "./items.json"); xhr.send()',
    "const req = new XMLHttpRequest(); const method = 'GET'; req.open(method,\n './items.json?v=2', true); req.send()",
    'fetch(new URL("./items.json", document.baseURI))',
  ])('resolves a nested script’s request relative to its document: %s', async (code) => {
    const site = {
      'index.html': '', 'about.html': '<script src="scripts/boot.js"></script>',
      'scripts/boot.js': code, 'items.json': '[]', 'scripts/items.json': '[]',
    };
    expect((await list(site, ['items.json'])).pages).toEqual(['about.html']);
    expect((await list(site, ['scripts/items.json'])).pages).toEqual([]);
  });

  it('keeps a request explicitly based on import.meta.url relative to its module', async () => {
    const site = {
      'about.html': '<script type="module" src="scripts/app.js"></script>',
      'scripts/app.js': 'fetch(new URL("./items.json", import.meta.url))', 'items.json': '[]', 'scripts/items.json': '[]',
    };
    expect((await list(site, ['items.json'])).pages).toEqual([]);
    expect((await list(site, ['scripts/items.json'])).pages).toEqual(['about.html']);
  });

  it('leaves existing pages alone when analysis saves unrelated data or a chart', async () => {
    const site = {
      'index.html': '<script src="app.js">', 'app.js': 'fetch("items.json")',
      'old.html': '', 'items.json': '', 'report.json': '', 'plot.svg': '',
    };
    expect((await list(site, ['report.json', 'plot.svg'])).pages).toEqual([]);
    expect((await list(site, ['items.json'])).pages).toEqual(['index.html']);
    expect((await list({ 'old.html': '', 'report.json': '' }, ['report.json'])).pages).toEqual([]);
  });

  it('checks all consumers of a stylesheet once, including shared cyclic imports', async () => {
    const { pages, read } = await list({
      'index.html': '<p>Home</p>', 'a.html': '<link href="style/base.css">', 'b.html': '<link href="style/base.css">',
      'style/base.css': '@import "./theme.css"', 'style/theme.css': '@import "./base.css";p{background:url(../logo.svg)}',
      'logo.svg': '',
    }, ['b.html', 'style/theme.css', 'logo.svg']);
    expect(pages).toEqual(['b.html', 'a.html']);
    expect(vi.mocked(read).mock.calls.filter(([name]) => name === 'style/base.css')).toHaveLength(1);
    expect(vi.mocked(read).mock.calls.filter(([name]) => name === 'style/theme.css')).toHaveLength(1);
  });

  it('leaves an unrelated index alone and bounds dependency reads', async () => {
    const site = {
      'index.html': '<script src="loop.js"></script><script src="big.js">', 'loop.js': 'import "./loop.js"; import "./.private.js"',
      '.private.js': 'import "./shared.js"',
      'big.js': 'import "./shared.js"' + ' '.repeat(2 * 1024 * 1024),
      'about.html': '<script src="shared.js">', 'shared.js': '',
    };
    const { pages, read } = await list(site, ['shared.js']);
    expect(pages).toEqual(['about.html']);
    expect(read).not.toHaveBeenCalledWith('big.js');
    expect(read).not.toHaveBeenCalledWith('.private.js');
    expect(read).toHaveBeenCalledTimes(3); // the two pages and one read of loop.js
  });

  it('counts scripts and pages against the same scan limit', async () => {
    const chain = Object.fromEntries(old.map((_, i) => [`part${i}.js`, `import "./part${i + 1}.js"`]));
    const { read } = await list({
      'index.html': '<script src="part0.js">', 'about.html': '<script src="shared.js">', 'shared.js': '', ...chain,
    }, ['shared.js']);
    expect(read).toHaveBeenCalledTimes(60);
    expect(read).not.toHaveBeenCalledWith('part58.js');
  });

  it('keeps a same-named script in a subfolder from displacing the index that uses it indirectly', async () => {
    const site = {
      'index.html': '<script src="boot.js">', 'boot.js': 'import "./app.js"', 'app.js': '',
      'docs/index.html': '<script src="app.js">', 'docs/app.js': '',
    };
    expect((await list(site, ['app.js'])).pages).toEqual(['index.html']);
  });

  it('uses the root file for absolute references, falling back to a nested site’s root if absent', async () => {
    const site = {
      'shop/index.html': '', 'shop/details/item.html': '<link href="/main.css?dark"><script src=/app.js>',
      'shop/main.css': '', 'shop/app.js': '', 'app.js': '',
    };
    expect((await list(site, ['shop/main.css'])).pages).toEqual(['shop/details/item.html']);
    expect((await list(site, ['app.js'])).pages).toEqual(['shop/details/item.html']);
    expect((await list(site, ['shop/app.js'])).pages).toEqual(['shop/index.html']);
  });

  it('keeps the normal page listing for scripts whose output files are unknown', async () => {
    const site = { 'z.html': '', 'index.html': '', 'node_modules/app.html': '' };
    for (const touched of [undefined, [], ['make.py']]) expect((await list(site, touched)).pages).toEqual(['index.html', 'z.html']);
  });
});

describe('which sandbox a run gets', () => {
  it('passes the chat the server names and the run id it stamps, and drops malformed ones', async () => {
    const { socket, fire } = fakeSocket();
    const asked: Array<{ chat?: string; run?: string }> = [];
    attachSandboxBridge(socket, (_runtime, owner) => { asked.push(owner); return fakeSandbox(); });
    fire('sandbox:open', { key: 'sb:1', runtime: 'python', chat: 'conv-a', runId: 'r1' });
    fire('sandbox:open', { key: 'sb:2', runtime: 'python', runId: 'r2' });
    fire('sandbox:open', { key: 'sb:3', runtime: 'python', chat: { not: 'a string' }, runId: 7 });
    await tick();
    expect(asked).toEqual([{ chat: 'conv-a', run: 'r1' }, { run: 'r2' }, {}]);
  });
});

describe('holding a sandbox for a run', () => {
  it('holds it from open until the run closes, and lets go of every one when the connection drops', async () => {
    const { socket, fire } = fakeSocket();
    const released: string[] = [];
    attachSandboxBridge(socket, () => fakeSandbox(), { hold: () => { const k = `h${released.length}`; return () => released.push(k); } });
    fire('sandbox:open', { key: 'sb:1', runtime: 'python', runId: 'r1' });
    fire('sandbox:open', { key: 'sb:2', runtime: 'python', runId: 'r2' });
    await tick();
    expect(released).toEqual([]);
    fire('sandbox:close', { key: 'sb:1' });
    expect(released).toHaveLength(1);
    fire('disconnect', undefined);
    expect(released).toHaveLength(2);
  });
});

describe('the server\'s _snapshot call', () => {
  it('answers with a picture of the file, never passing the call to the sandbox, and an error when there is none', async () => {
    const { socket, fire, frames } = fakeSocket();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const sandbox = fakeSandbox({ files: async () => [{ path: 'cover.png', size: png.length }], read: async () => png });
    const image = vi.fn(async () => ({ width: 40, height: 30, encode: async () => new Uint8Array([1]) }));
    attachSandboxBridge(socket, () => sandbox, { snapshot: { image, pdfPage: vi.fn(), webPage: vi.fn() } });
    fire('sandbox:open', { key: 'sb:1', runtime: 'python' });
    await tick();
    fire('sandbox:frame', { key: 'sb:1', frame: JSON.stringify({ v: 1, t: 'call', id: 'a', tool: '_snapshot', input: { path: 'cover.png' } }) });
    fire('sandbox:frame', { key: 'sb:1', frame: JSON.stringify({ v: 1, t: 'call', id: 'b', tool: '_snapshot', input: { path: 'gone.png' } }) });
    await tick(); await tick();
    expect(sandbox.call).not.toHaveBeenCalled();
    const results = frames().filter((f) => f.t === 'result');
    const a = results.find((f) => f.id === 'a')!;
    expect(a.ok).toBe(true);
    expect(JSON.parse(a.output)).toMatchObject({ mime: 'image/png', width: 40, height: 30 });
    expect(results.find((f) => f.id === 'b')).toMatchObject({ ok: false, error: 'No such file in the sandbox: gone.png' });
  });
});

describe('web files changed by a script in this run', () => {
  const encode = (s: string) => new TextEncoder().encode(s);
  function setup(site: Record<string, string>, over: Partial<BrowserSandbox> = {}) {
    const { socket, fire, frames } = fakeSocket();
    const sandbox = fakeSandbox({
      files: async () => Object.entries(site).map(([path, text]) => ({ path, size: encode(text).length })),
      read: vi.fn(async (path: string) => encode(site[path]!)),
      call: async (_tool, input) => {
        Object.assign(site, input['writes']);
        if (typeof input['remove'] === 'string') delete site[input['remove']];
        return input['fail'] ? { ok: false, error: 'failed' } : { ok: true, output: 'ok' };
      },
      ...over,
    });
    attachSandboxBridge(socket, () => sandbox);
    const open = (key: string) => fire('sandbox:open', { key, runtime: 'python' });
    open('one');
    let n = 0;
    const start = (tool: string, input: object = {}, key = 'one') => {
      const id = String(++n);
      fire('sandbox:frame', { key, frame: JSON.stringify({ v: 1, t: 'call', id, tool, input }) });
      return { id, result: () => frames().find((m) => m.id === id) };
    };
    const call = (...args: Parameters<typeof start>) => vi.waitUntil(start(...args).result, { interval: 1 });
    const changes = async (key = 'one') => JSON.parse((await call('_pages', { scriptChanges: true }, key)).output);
    return { sandbox, open, call, start, changes, fire };
  }

  it('reports nothing for ordinary analysis and git status in an existing broken site', async () => {
    const { call, changes } = setup({ 'index.html': '<script src="missing.js">', 'app.js': 'oops(' });
    await call('run_code', { code: 'print(2 + 2)', writes: { 'report.txt': '4' } });
    await call('shell', { command: 'git status' });
    expect(await changes()).toEqual({ changed: [] });
    expect(JSON.parse((await call('_pages', { touched: ['index.html'] })).output)).toEqual(['index.html']);
  });

  it('tracks new files, size changes and same-size edits across commands, excluding deletes, packages and attachments', async () => {
    const { call, changes } = setup({ 'site/app.js': 'old', 'theme.css': 'a{}', 'gone.html': '' });
    await call('run_code', { writes: { 'site/app.js': 'new', 'index.html': 'hi', '.cache/test.js': '', 'node_modules/a/index.html': '' } });
    await call('shell', { writes: { 'theme.css': 'body{}', 'attached/file.json': '{}', 'site/.secret.js': '', 'data.json': '{}', 'img.svg': '<svg/>' }, remove: 'gone.html' });
    expect((await changes()).changed.sort()).toEqual(['data.json', 'img.svg', 'index.html', 'site/app.js', 'theme.css']);
  });

  it('keeps calls ordered under concurrent keys on the same sandbox and leaves direct writes to their own tracking', async () => {
    const { call, changes, open } = setup({});
    open('two');
    await Promise.all([
      call('shell', { writes: { 'one.js': 'a' } }),
      call('file_write', { writes: { 'direct.html': 'b' } }),
      call('run_code', { writes: { 'two.js': 'c' } }, 'two'),
    ]);
    expect(await changes()).toEqual({ changed: ['one.js'] });
    expect(await changes('two')).toEqual({ changed: ['two.js'] });
  });

  it.each(['app.js', 'module.mjs', 'theme.css', 'data.json', 'logo.svg'])('checks surviving consumers of a removed %s', async (asset) => {
    const { call, changes } = setup({ 'index.html': `<script src="${asset}"></script>`, [asset]: 'old', 'other.html': '' });
    await call('shell', { command: `rm ${asset}`, remove: asset });
    await call('run_code', { code: 'print(2)' });
    expect(await changes()).toEqual({ changed: [asset] });
    expect(JSON.parse((await call('_pages', { touched: (await changes()).changed })).output)).toEqual(['index.html']);
    await call('shell', { writes: { [asset]: 'old' } });
    expect(await changes()).toEqual({ changed: [] });
  });

  it.each([
    { name: 'direct nested reference', boot: false, root: false, remove: 'site/app.js', affected: true },
    { name: 'nested module import', boot: true, root: false, remove: 'site/app.js', affected: true },
    { name: 'root script removed with a nested fallback', boot: false, root: true, remove: 'app.js', affected: true },
    { name: 'nested script shadowed by the root', boot: false, root: true, remove: 'site/app.js', affected: false },
  ])('resolves /app.js as it was before deletion ($name)', async ({ boot, root, remove, affected }) => {
    const { sandbox, call, changes } = setup({
      'site/about.html': boot ? '<script type="module" src="boot.js"></script>' : '<script src="/app.js"></script>',
      'site/app.js': 'nested', 'site/index.html': '<p>Unrelated</p>',
      ...(boot ? { 'site/boot.js': 'import "/app.js"' } : {}),
      ...(root ? { 'app.js': 'root' } : {}),
    });
    await call('shell', { command: `rm ${remove}`, remove });
    const { changed } = await changes();
    expect(changed).toEqual([remove]);
    vi.mocked(sandbox.read).mockClear(); // The script tracker read the file while it still existed.
    const result = await call('_pages', { touched: changed });
    expect(sandbox.read).not.toHaveBeenCalledWith(remove);
    expect(JSON.parse(result.output)).toEqual(affected ? ['site/about.html'] : []);
  });

  it('tracks both sides of a rename and drops dependencies created and removed in this run', async () => {
    const { call, changes } = setup({ 'about.html': '<script src="app.js">', 'app.js': 'old' });
    await call('shell', { remove: 'app.js', writes: { 'renamed.js': 'old' } });
    expect((await changes()).changed.sort()).toEqual(['app.js', 'renamed.js']);
    await call('shell', { remove: 'renamed.js' });
    await call('file_write', { path: 'temp.css', writes: { 'temp.css': 'temp' } });
    await call('run_code', { remove: 'temp.css' });
    expect(await changes()).toEqual({ changed: ['app.js'] });
    expect(JSON.parse((await call('_pages', { touched: (await changes()).changed })).output)).toEqual(['about.html']);
  });

  it('does not guess that an unrelated page used a deleted script', async () => {
    const { call, changes } = setup({ 'index.html': '<h1>Home</h1>', 'tools.js': 'old' });
    await call('shell', { remove: 'tools.js' });
    expect(await changes()).toEqual({ changed: ['tools.js'] });
    expect(JSON.parse((await call('_pages', { touched: ['tools.js'] })).output)).toEqual([]);
  });

  it('checks the page that lost a dependency to file_delete without a script call', async () => {
    const { sandbox, call, changes } = setup({
      'index.html': '<script src="assets/app.js">', 'assets/app.js': 'old',
      'other.html': '<script src="other.js">', 'other.js': 'unrelated',
    });
    await call('file_delete', { path: '/home/sandbox/assets/app.js', remove: 'assets/app.js' });
    const { changed } = await changes();
    expect(changed).toEqual(['assets/app.js']);
    expect(sandbox.read).not.toHaveBeenCalledWith('other.js');
    expect(JSON.parse((await call('_pages', { touched: changed })).output)).toEqual(['index.html']);
    await call('run_code', { writes: { 'assets/app.js': 'old' } });
    expect(await changes()).toEqual({ changed: [] });
  });

  it('includes only removed dependencies in a deleted Linux folder and preserves earlier changes', async () => {
    const site: Record<string, string> = { 'assets/a.css': 'old', 'assets/b.js': 'old', 'assets/old.html': '', 'assets-old/x.js': '' };
    const { call, changes } = setup(site, { runtime: 'linux', call: async (tool) => {
      if (tool === 'shell') site['new.html'] = 'new';
      if (tool === 'file_delete') for (const path of Object.keys(site)) if (path.startsWith('assets/')) delete site[path];
      return { ok: true, output: 'ok' };
    } });
    await call('shell');
    await call('file_delete', { path: './assets/' });
    expect((await changes()).changed.sort()).toEqual(['assets/a.css', 'assets/b.js', 'new.html']);
  });

  it('ignores failed or unverified direct deletes, scratch files and hidden dependencies', async () => {
    const { call, changes } = setup({ 'kept.css': 'old', '.cache/app.js': 'private', 'failed.js': 'old' });
    await call('file_delete', { path: 'kept.css' });
    await call('file_delete', { path: 'failed.js', fail: true });
    await call('file_delete', { path: '.cache/app.js', remove: '.cache/app.js' });
    await call('file_write', { path: 'temp.js', writes: { 'temp.js': 'new' } });
    await call('file_delete', { path: 'temp.js', remove: 'temp.js' });
    expect(await changes()).toEqual({ changed: [] });
  });

  it('keeps large files out of the digest reads and drops reverted edits and temporary files', async () => {
    const { sandbox, call, changes } = setup({ 'large.js': ' '.repeat(300_000), 'app.js': 'old' });
    await call('shell', { writes: { 'large.js': ' '.repeat(300_001), 'app.js': 'new', 'temp.html': 'tmp' } });
    await call('shell', { writes: { 'app.js': 'old' }, remove: 'temp.html' });
    expect(await changes()).toEqual({ changed: ['large.js'] });
    expect(sandbox.read).not.toHaveBeenCalledWith('large.js');
  });

  it('does not guess from a failed listing, a failed read or an unsuccessful command', async () => {
    const listing = setup({}, { files: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([{ path: 'old.html', size: 4 }]) });
    expect((await listing.call('shell')).ok).toBe(true);
    expect(await listing.changes()).toEqual({ changed: [] });
    const failed = setup({ 'x.js': 'old' }, { read: vi.fn().mockRejectedValueOnce(new Error('missing')).mockResolvedValue(encode('new')) });
    await failed.call('shell', { writes: { 'x.js': 'new' } });
    await failed.call('run_code', { fail: true, writes: { 'oops.html': 'bad' } });
    expect(await failed.changes()).toEqual({ changed: [] });
  });

  it('drops its evidence on a reset, a close or cancellation during a command', async () => {
    const { sandbox, call, changes, fire, open, start } = setup({});
    await call('shell', { writes: { 'page.htm': 'hello' } });
    Object.assign(sandbox, { life: 1 });
    expect(await changes()).toEqual({ changed: [] });
    fire('sandbox:close', { key: 'one' });
    open('one');
    const cancelled = start('shell', { writes: { 'gone.js': 'x' } });
    fire('sandbox:frame', { key: 'one', frame: JSON.stringify({ v: 1, t: 'cancel', id: cancelled.id }) });
    expect(await changes()).toEqual({ changed: [] });
    expect(cancelled.result()).toBeUndefined();
  });

  it.each([
    { stop: 'timeout', next: 'run_code', status: 'idle' },
    { stop: 'crash', next: 'shell', status: 'failed' },
  ])('tracks the first $next after a worker $stop on the same bridge key', async ({ stop, next, status }) => {
    // Exercise the real sandbox queue, timeout, life counter and lazy boot. Only the worker is stubbed.
    const sandbox = createPythonSandbox({
      runnerOrigin: 'https://runner.test', callLimitMs: 25,
      makeWorker() {
        const site: Record<string, string> = { 'existing.html': 'untouched', 'app.js': 'old' };
        return {
          onmessage: null, onerror: null, terminate() {},
          postMessage(message) {
            const { type, id, path, input } = message as { type: string; id: string; path: string; input: string };
            const reply = (data: object) => queueMicrotask(() => this.onmessage?.({ data: { id, ...data } } as MessageEvent));
            if (type === 'boot') return reply({ type: 'booted' });
            if (type === 'files') return reply({ type, json: JSON.stringify(Object.entries(site).map(([path, text]) => ({ path, size: text.length }))) });
            if (type === 'read') return reply({ type, bytes: encode(site[path]!) });
            const command = JSON.parse(input);
            if (command.stop === 'timeout') return;
            if (command.stop === 'crash') return this.onerror?.(new Event('error'));
            Object.assign(site, command.writes);
            reply({ type: 'result', json: JSON.stringify({ ok: true, output: 'done' }) });
          },
        };
      },
    });
    const { socket, fire, frames } = fakeSocket();
    attachSandboxBridge(socket, () => sandbox);
    const key = 'recover';
    fire('sandbox:open', { key, runtime: 'python' });
    await vi.waitUntil(() => frames().find((f) => f.t === 'ready'), { interval: 1 });
    let n = 0;
    const call = (tool: string, input: object) => {
      const id = String(++n);
      fire('sandbox:frame', { key, frame: JSON.stringify({ v: 1, t: 'call', id, tool, input }) });
      return vi.waitUntil(() => frames().find((f) => f.id === id), { interval: 1 });
    };
    const changes = async () => JSON.parse((await call('_pages', { scriptChanges: true })).output).changed;
    await call('shell', { writes: { 'old.html': 'old worker' } });
    expect(await changes()).toEqual(['old.html']);
    expect((await call('shell', { stop })).ok).toBe(false);
    expect(sandbox.life).toBe(1);
    expect(await changes()).toEqual([]);
    expect(sandbox.status).toBe(status);
    expect((await call(next, { writes: { 'app.js': 'new', 'fresh.html': 'fresh' } })).ok).toBe(true);
    expect((await changes()).sort()).toEqual(['app.js', 'fresh.html']);
    sandbox.dispose();
  });
});
