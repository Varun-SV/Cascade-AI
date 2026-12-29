// @vitest-environment node
// sandbox.py in real Pyodide (the npm package, in Node): the shell and the tools as a run uses them.
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type Call = (tool: string, input: Record<string, unknown>) => Promise<{ ok: boolean; output?: string; error?: string }>;
let call: Call;
let setPackages: (names: string[]) => void;
let listed: () => string[];

beforeAll(async () => {
  const { loadPyodide } = await import('pyodide');
  const py = await loadPyodide();
  py.runPython(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'sandbox.py'), 'utf8'));
  const fn = py.globals.get('call') as (tool: string, input: string) => Promise<string>;
  call = async (tool, input) => JSON.parse(await fn(tool, JSON.stringify(input)));
  listed = () => (JSON.parse((py.globals.get('list_files') as () => string)()) as Array<{ path: string }>).map((f) => f.path);
  setPackages = (names) => py.globals.set('AVAILABLE_PACKAGES', py.toPy(names));
}, 60_000);

const sh = async (command: string) => (await call('shell', { command })).output;

describe('the sandbox shell', () => {
  it('runs commands with redirects, pipes, && || and ;', async () => {
    expect(await sh('echo hello > a.txt && cat a.txt')).toBe('hello\n');
    expect(await sh('printf "b\\na\\nb\\n" > l.txt; sort l.txt | uniq')).toBe('a\nb\n');
    expect(await sh('cat missing.txt || echo fallback')).toBe('cat: missing.txt: No such file or directory\nfallback\n');
    expect(await sh('false && echo no; echo yes')).toBe('yes\n');
    expect(await sh('grep -n hel a.txt')).toBe('1:hello\n');
    expect(await sh('mkdir -p d/e && touch d/e/f.py && find . -name "*.py"')).toBe('./d/e/f.py\n');
  });

  it('runs Python: -c, scripts with arguments and exit codes, and stdin', async () => {
    expect(await sh('python -c "print(6*7)"')).toBe('42\n');
    await call('file_write', { path: 's.py', content: 'import sys\nprint(sys.argv[1:])\nsys.exit(3)\n' });
    expect(await sh('python s.py x y')).toBe("Exit 3:\n['x', 'y']\n");
    expect(await sh('echo 5 | python -c "import sys; print(int(sys.stdin.read())*2)"')).toBe('10\n');
  });

  it('lists the files there are, a link that leads nowhere or not', async () => {
    await sh('mkdir links && echo x > links/real.txt');
    await call('run_code', { code: "import os\nos.symlink('/nowhere', 'links/broken')" });
    expect(listed().filter((f) => f.startsWith('links/'))).toEqual(['links/real.txt']);
  });

  it('writes a file from a here-document, even one full of > and quotes, and makes no other files', async () => {
    // As a run wrote a web page: every `=>` in its script had become a `>` redirect, and
    // the sandbox filled with empty files named after the code (`drag=null)`, `EOF`, …).
    const page = [
      '<!doctype html><script>',
      "window.addEventListener('mouseup',()=>drag=null);",
      'nodes=nodes.filter(n=>n.id!==sel); if(a<b&&c>d){let x="q\'s"}',
      '</script>',
    ].join('\n');
    const before = (await call('file_list', { path: '.' })).output;
    expect(await sh(`cat > page.html <<'EOF'\n${page}\nEOF`)).toBe('(no output)');
    // Exactly the page, with the line break a here-document ends on (as in bash).
    expect(await sh('cat page.html')).toBe(`${page}\n`);
    expect((await call('file_list', { path: '.' })).output).toBe([...new Set([...(before ?? '').split('\n').filter((f) => f && f !== '(empty directory)'), 'page.html'])].sort().join('\n'));
    // The other common shapes: <<EOF, <<-EOF (leading tabs dropped), and into a command's stdin.
    expect(await sh('cat <<EOF > b.txt\none\ntwo\nEOF\ncat b.txt')).toBe('one\ntwo\n');
    expect(await sh('cat <<-END\n\tindented\n\tEND')).toBe('indented\n');
    expect(await sh('python3 - <<"PY"\nprint(6*7)\nPY')).toBe('42\n');
  });

  it('gives a here-document to the command that wrote it, in a chain too', async () => {
    // `mkdir` came first and took the body; `cat` then wrote an empty file and said nothing.
    expect(await sh("mkdir -p out && cat > out/page.html <<'EOF'\n<p>a=>b</p>\nEOF\ncat out/page.html")).toBe('<p>a=>b</p>\n');
    expect(await sh('echo first; cat <<EOF | sort\nb\na\nEOF')).toBe('first\na\nb\n');
    // Two on one line, each to its own command.
    expect(await sh('cat > x1 <<A && cat > x2 <<B\none\nA\ntwo\nB\ncat x1 x2')).toBe('one\ntwo\n');
  });

  it('reads the whole delimiter word', async () => {
    expect(await sh('cat <<END-HTML\nEND\nstill the body\nEND-HTML')).toBe('END\nstill the body\n');
  });

  it('refuses a here-document that is malformed or never closes, and writes nothing', async () => {
    await call('file_write', { path: 'keep.txt', content: 'original\n' });
    const unclosed = await sh('cat > keep.txt <<EOF\nnew content\nEFO');
    expect(unclosed).toMatch(/^Exit 2:\nhere-document never closed: no line `EOF`/);
    expect(await sh('cat keep.txt')).toBe('original\n');
    // What ran before the broken line stays done; nothing after it runs.
    expect(await sh('echo before\ncat > keep.txt <<"Q\nbody')).toMatch(/^Exit 2:\nbefore\n/);
    expect(await sh('cat keep.txt')).toBe('original\n');
    expect(await sh('cat > keep.txt <<')).toMatch(/`<<` needs a delimiter word/);
    expect(await sh('cat <<< hello')).toMatch(/here-strings \(<<<\) are not supported/);
    expect(await sh('cat <<EO$F\nx\nEO$F')).toMatch(/unsupported here-document delimiter/);
    expect(await sh('cat keep.txt')).toBe('original\n');
  });

  it('runs a script line by line: a line break ends a command, as in sh', async () => {
    expect(await sh('echo one > lines.txt\necho two >> lines.txt\n# a comment, isn\'t it\ncat lines.txt')).toBe('one\ntwo\n');
    // A line break inside quotes is part of the argument.
    expect(await sh("python -c 'import sys\nprint(\"multi\")'")).toBe('multi\n');
    // A trailing backslash continues the line.
    expect(await sh('echo con \\\n tinued')).toBe('con tinued\n');
  });

  it('loads only the packages the runner ships: pip says what is there and cannot fetch anything else', async () => {
    setPackages(['numpy', 'Pillow', 'scikit-learn']);
    expect(await sh('pip list')).toBe('numpy\nPillow\nscikit-learn\n');
    const refused = await sh('pip install requests==2.0 numpy');
    expect(refused).toMatch(/^Exit 1:\npip install requests==2\.0: not available\. This sandbox has no internet access/);
    expect(refused).toMatch(/it can load only these: numpy, Pillow, scikit-learn/);
    expect(await sh('python -m pip install leftpad')).toMatch(/leftpad: not available/);
    setPackages([]);
    expect(await sh('pip install anything')).toMatch(/it can load only these: none/);
  });

  it('says plainly what it lacks, and points to Python', async () => {
    expect(await sh('curl https://example.com')).toMatch(/^Exit 127:\ncurl: command not found\. .*Python/);
  });
});

describe('the sandbox tools', () => {
  it('writes text and base64 files, reads them numbered, edits, lists and deletes', async () => {
    expect(await call('file_write', { path: 'w/t.txt', content: 'one\ntwo' })).toEqual({ ok: true, output: 'Written 7 characters to w/t.txt' });
    expect(await call('file_write', { path: 'w/b.bin', content: Buffer.from([0, 255]).toString('base64'), encoding: 'base64' })).toEqual({ ok: true, output: 'Written 2 bytes to w/b.bin' });
    expect(await call('file_read', { path: 'w/t.txt', offset: 2 })).toEqual({ ok: true, output: '2\ttwo' });
    expect(await call('file_edit', { path: 'w/t.txt', old_string: 'two', new_string: 'three' })).toEqual({ ok: true, output: 'Edited w/t.txt' });
    expect(await call('file_list', { path: 'w' })).toEqual({ ok: true, output: 'b.bin\nt.txt' });
    expect(await call('file_delete', { path: 'w/b.bin' })).toEqual({ ok: true, output: 'Deleted w/b.bin' });
    expect(await call('file_read', { path: 'w/b.bin' })).toEqual({ ok: false, error: 'No such file or directory: w/b.bin' });
    expect(await call('file_edit', { path: 'w/t.txt', old_string: 'absent', new_string: 'x' })).toEqual({ ok: false, error: 'old_string not found in w/t.txt' });
  });

  it('runs code in Python only, reporting failures with their trace', async () => {
    expect(await call('run_code', { language: 'python', code: 'print(2**10)' })).toEqual({ ok: true, output: expect.stringMatching(/^Execution successful \(\d+ms\):\nStdout: 1024\n$/) });
    const failed = await call('run_code', { language: 'python', code: '1/0' });
    expect(failed.output).toMatch(/^Execution failed .*ZeroDivisionError/s);
    expect(failed.output).not.toMatch(/run_python/);
    expect(await call('run_code', { language: 'nodejs', code: '1' })).toEqual({ ok: false, error: 'Only Python runs in this sandbox. Write the script in Python.' });
  });
});

describe('a package that cannot be loaded', () => {
  it('says so, and points to the standard library, instead of a bare "No module named"', async () => {
    const { loadPyodide } = await import('pyodide');
    // Nothing listens there: the download fails on any machine, as it does in a browser that cannot reach the CDN.
    const py = await loadPyodide({ packageBaseUrl: 'http://127.0.0.1:9/' } as never);
    py.runPython(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'sandbox.py'), 'utf8'));
    const fn = py.globals.get('call') as (tool: string, input: string) => Promise<string>;
    const r = JSON.parse(await fn('run_code', JSON.stringify({ language: 'python', code: 'import PIL' }))) as { output: string };
    expect(r.output).toMatch(/No module named 'PIL'/);
    expect(r.output).toMatch(/could not load the packages this script imports .*no internet access.*the standard library/s);
    // A script that needs no package says nothing of the kind.
    const ok = JSON.parse(await fn('run_code', JSON.stringify({ language: 'python', code: 'import json; print(json.dumps(1))' }))) as { output: string };
    expect(ok.output).not.toMatch(/could not load/);
  }, 120_000);
});
