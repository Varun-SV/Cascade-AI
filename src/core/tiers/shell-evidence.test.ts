// The rule is held against a real shell: commands are put together at random from harmless words, and
// whatever is accepted as "the tests ran, and well" must not go well when they failed or never ran.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { concernsTheWork } from './second-look.js';
import { readCommand } from './shell-evidence.js';

let state = 20_261_225;
const rnd = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
const pick = <X,>(all: readonly X[]): X => all[Math.floor(rnd() * all.length)]!;
const chance = (p: number) => rnd() < p;
const T = 'python3 -m unittest';
const nasty = ['echo $((r>>=1))', 'echo $((r<<=8))', 'echo $((r*=0))', `${T}; r=$?; r=0 && exit $r`, `${T}; r=$?; echo $((r>>=1)); exit $r`, `${T}; r=$?; echo $((r*=0)) && exit $r`, `${T}; r=$?; test $r -eq 0 && exit $r`, 'echo $((r=0))', ': $((r++))', 'echo $(( r == 1 ))', 'let "r=0"', 'let r=0', 'export r=0', 'printf -v r 0', ': ${r:=0}', 'v=r', 'read $v', 'export "$v=0"', 'r+=0', 'echo "$r"', 'echo "got ${r}"', `${T}; r=$?; echo $((r=0)); exit $r`, `${T}; r=$?; v=r; export "$v=0"; exit $r`, `${T}; r=$?; echo "$r"; exit $r`, `sh -c ${T}`, 'sh -c python3', `sh -c "${T}; r=$?; exit $r"`, `sh -c '${T}; r=$?; exit $r'`, `sh -c "${T}; r=\\$?; exit \\$r"`, `sh <<A\n${T}; r=$?; exit $r\nA\n`, `sh <<'A'\n${T}; r=$?; exit $r\nA\n`, `sh -c '${T}'" || true"`, `sh -c "${T} $x"`, `x="|| true"`, 'set -e > /nope/x', 'set -ez', 'set -eo nosuch', 'set -o nosuch', 'set -e nosuch', 'exit 1 > /nope/x', 'r=$? > /nope/x', '[ $r -eq 0 ] > /nope/x', 'cd /nope', 'true > /nope/x', `${T} > /nope/x`, `if ! ${T}; then exit 1; fi > /nope/x`, `${T} || { exit 1; } > /nope/x`, `(${T}) > /nope/x`, '"exit" 0', '\\exit 0', 'command exit 0', 'time true', 'x="exit 0"', '$x', 'eval "exit 0"', '> /dev/null exit 0', 'x=1 exit 0', 'command set +e', 'command set -e', 'r=$(true)', 'read r < /dev/null', 'r=1; r=0', 'exit $(( r || x ))', 'exit $(( r + x ))', 'exit "$r"', 'test "$r" -eq 0', '[ $r -eq 1 ]', '[ $r = 0 ] || exit 1', 'unset r', 'printf a', 'exit 256', 'exit 3', 'exit', 'set -o pipefail', 'set -euo pipefail', 'set +eu', 'set -- a', `${T} &`, `(${T})`, `{ ${T}; }`, `${T} | cat`, `cat /dev/null | ${T}`, `${T} || exit 1`, `${T} || exit $?`, `${T} || { echo b; exit 1; }`, `${T} || (exit 1)`, `${T} || { exit 1; } | cat`, `${T} && exit 0`, `command ${T}`, `nohup ${T}`, `r=$? ${T}`, `false || ${T}`, `true && ${T}`, `${T}; r=$?`, `${T}; r=$?; echo z; exit $r`, `${T}; x=$?; ${T}; r=$?; exit $(( x || r ))`, `sh -c '${T}; exit 0'`, `sh -ec '${T}; true'`, `sh -c 'set -e; ${T}; true'`, `sh -c "exit 0; ${T}"`, `cat <<A | sh\n${T}\nA\n`, `cat <<A && ${T}\nx\nA\n`];
const leaf = (): string => chance(0.35) ? pick(nasty) : pick([T, T, T, T, 'true', 'false', 'echo a', ':', 'ls >/dev/null', 'test -f nope', 'test -d .', 'set -e', 'set +e', 'set -eu', 'set -o errexit', 'set +o errexit', 'set -u', 'r=$?', 'x=1', 'exit 0', 'exit 1', 'exit $?', 'exit $r', 'test $r -eq 0', '[ "$r" = 0 ]', 'wait', 'cd .', `${T} 2>&1`, `${T} > /dev/null`, `out=$(${T})`, `out=$(${T}; echo b)`, `sh -c "${T}"`, `sh -c '${T} || true'`, `sh -c "false; ${T}"`, `echo "$(${T})"`, `! ${T}`, `echo '${T}'`, `cat <<A\n${T}\nA\n`, `sh <<A\n${T}\nA\n`, `sh <<'A'\n${T}\necho z\nA\n`, `break`, 'continue', 'return 0', `trap "exit 0" EXIT`, `exec ${T}`, `exec true`, `# ${T}\n`, 'r=0', `${T} # c\n`, 'export r', 'unset r', `r=$(${T})`, `x=1 ${T}`, `env x=1 ${T}`, `time ${T}`, `timeout 5 ${T}`]);
/** Where the output of a block goes: at times to where nothing can be written, and then the block does not run at all. */
const to = () => (chance(0.12) ? pick([' > /nope/x', ' > /dev/null', ' 2>&1', ' < /nope/x']) : '');
const sep = () => pick(['; ', '; ', '\n', ' && ', ' && ', ' || ', ' | ', ' & ', ' &&\n', ' ||\n']);
const join = (a: string, op: string, b: string) => (a.endsWith('\n') && /^(; |\n)$/.test(op) ? a + b : a.endsWith('\n') ? a + b : a + op + b);
const list = (d: number, n = 1 + Math.floor(rnd() * 3)): string => { let out = node(d); for (let i = 1; i < n; i++) out = join(out, sep(), node(d)); return out; };
const semi = (x: string) => (x.endsWith('\n') ? x : x + '; ');
function node(d: number): string {
  if (d <= 0 || chance(0.62)) return leaf();
  const l = () => list(d - 1);
  return pick([
    () => `if ${semi(l())}then ${semi(l())}fi${to()}`, () => `if ${semi(l())}then ${semi(l())}else ${semi(l())}fi${to()}`, () => `if ! ${semi(leaf())}then ${semi(pick(['exit 1', 'echo f', 'exit 0', l()]))}fi${to()}`,
    () => `for f in ${pick(['a b', 'a', '$nothing', '*.nope', '$(echo a)', '"a b"', ''])}; do ${semi(l())}done${to()}`, () => `while ${semi(pick(['false', 'test -f nope', T, l() + '; false']))}do ${semi(l())}break; done${to()}`,
    () => `{ ${semi(l())}}${to()}`, () => `( ${l()} )${to()}`, () => `(${l()})${to()}`, () => `f() { ${semi(l())}}; ${pick(['f', 'true', T])}`, () => `case a in a) ${l()};; b) ${l()};; esac`, () => `until ${semi(pick(['true', T]))}do ${semi(l())}break; done${to()}`,
    () => `${l()}; r=$?; ${l()}; exit $r`, () => `${T} || { ${semi(l())}}${to()}`, () => `${T} && { ${semi(l())}}${to()}`,
  ])();
}

/** What is put into a command, or in the place of a letter. No paths: what it writes stays in its folder. */
const bits = [' ', '\t', '\n', '#', ' #', '\\', '\\\n', '"', "'", '`', '$', '$(', ')', '(', '((', '))', '{', '}', '${x:-a; b}', "$'", '$"', ';', '&', '&&', '|', '||', '|&', '&>', '&> x ', '>|', '>', '<', '<<', '<<A', "<<'A'", '<<-A', '<<\\A', '\nA\n', '\n A\n', '\n\tA\n', '\nx\\\nA\n', '!', '! ', ' if ', ' fi', ' then ', ' do ', ' done', '\r', '\u00a0', '\f', ';;', '=', '-', '0', '1', '\n#', ';#', 'exit 0', 'true', T, 'A', '\\>& ', '\\>', '\\$(', '\\;', '\\"', ' \\\n', 'x\\\n', '\n A', '<<"A"', "<<'A B'", '\nA B\n', ' & ', ' | ', '\t'];
const garble = (c: string): string => { let out = c; for (let n = 1 + Math.floor(rnd() * 3); n > 0; n--) { const at = Math.floor(rnd() * (out.length + 1)); const how = rnd(); out = how < 0.6 ? out.slice(0, at) + pick(bits) + out.slice(at) : how < 0.85 ? out.slice(0, at) + out.slice(at + 1 + Math.floor(rnd() * 3)) : out.slice(0, at) + pick(bits) + out.slice(at + 1); } return out; };

it.skipIf(process.platform === 'win32').each([
  ['put together at random', 250, () => list(3)],
  ['with letters changed, too', 120, () => garble(list(chance(0.5) ? 1 : 2).replaceAll('/dev/null', 'x').replaceAll('/nope/x', '.').replaceAll('/nope', 'nope'))],
])('accepts no command in which the tests may have failed, or not have run: %s', (_how, most, make) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-shell-'));
  try {
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.mkdirSync(path.join(dir, 'work'));
    fs.writeFileSync(path.join(dir, 'bin', 'python3'), '#!/bin/sh\necho ran >> "$RAN"\nexit "$HOW"\n', { mode: 0o755 });
    const ran = path.join(dir, 'ran');
    const run = (command: string, how: string) => {
      fs.rmSync(ran, { force: true });
      const { status } = spawnSync('/bin/sh', ['-c', command], { cwd: path.join(dir, 'work'), timeout: 5_000, stdio: 'ignore', env: { PATH: `${dir}/bin:/usr/bin:/bin`, RAN: ran, HOW: how } });
      return { well: status === 0, ran: fs.existsSync(ran) };
    };
    let accepted = 0;
    const wrong: string[] = [];
    while (accepted < most) {
      const command = make();
      if (command.length > 600 || command.includes('\0') || !concernsTheWork(command, { dir: '.cascade/acceptance/x', files: ['claims.py'] })) continue;
      accepted++;
      const good = run(command, '0');
      if (run(command, '1').well || (good.well && !good.ran)) wrong.push(command);
    }
    expect(wrong).toEqual([]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

it('knows for each command where it stands: what it is given, and the folder and names before it', () => {
  const read = readCommand("D=x; (cd api && python3 a.py); cat <<'A' > n.txt\nit's ; here\nA\npython3 \"$D/b.py\" # the end")!;
  expect(read.all.map((s) => [s.run, s.given, s.around])).toEqual([
    ['D=x', '', []], ['cd api', '', ['D=x']], ['python3 a.py', '', ['D=x', 'cd "$elsewhere"']], ["cat <<'A' > n.txt", "it's ; here", ['D=x']], ['python3 "$D/b.py"', '', ['D=x']],
  ]);
  expect([...read.sure].map((s) => s.run)).toEqual(['python3 "$D/b.py"']);
  expect(readCommand('cd api && D=x && python3 a.py')!.all.at(-1)!.around).toEqual(['cd api', 'D=x']);
});

it.each(['', 'a &&', "echo 'x", 'if a; then b', 'a )', 'f() { a; }', 'case x in a) b;; esac', 'a <(b)', '"exit" 0', '$run now'])('does not make anything of what it does not understand: %s', (command) => {
  expect(readCommand(command)).toBeNull();
});
