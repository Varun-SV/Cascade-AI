// Finished work is gone over by somebody who did not make it, where it can be tried by running it.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { FAIL, PASS, about, gate, piece, plan, section, start, type Ask, type Say, type Script } from '../test-support/engine.js';
import { RunMemory } from '../knowledge/run-memory.js';
import { BaseTool } from '../../tools/base.js';
import type { ToolRegistry } from '../../tools/registry.js';
import { LinesSeen, asCommand, concernsTheWork, evidenceOf, isProgram, ranNoTests, showsThatTestsRan, triedIt, secondLookPrompt, mayHaveChangedIt, wasOnlyScratch, whoWroteData, worthSecondLook } from './second-look.js';

// Many of these are up to three whole runs, with commands in a real sandbox: 3.5 s each on a CI machine that has nothing else to do.
vi.setConfig({ testTimeout: 20_000 });

const PROMPT = 'Build a small tool for our expense claims: staff submit them, a manager approves them. Save it as claims.py';
const LOOK = '**Second look**';
const ASKED = 'Your report is not handed over yet';
const code = (first: string) => `${first}\n${'# a line of the work\n'.repeat(200)}`;
const write = (file: string, content: string) => ({ toolCalls: [{ id: `w-${file}-${content.length}`, name: 'file_write', input: { path: file, content } }] });
const withTools = (enabledTools: string[], more: Record<string, unknown> = {}) => ({ tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools }, ...more });
const tools = ['file_write', 'file_read', 'shell'];
const REPORT = '**Gone over a second time.** Nobody can approve their own claim any more.';
/** What a worker does, step by step, each time it is given the second look or told to look again. */
const steps = (...all: Say[]) => { let at = 0; return (a: Ask): Say => { if (a.text.includes(LOOK) || a.text.includes('Go over it once more')) at = 0; return all[Math.min(at++, all.length - 1)]!; }; };
/** A check of its own in Cascade's folder, run on a file of the work: `body` is what it does with `text`. */
const checkOf = (file: string, body: string) => `mkdir -p .cascade/acceptance/x && cat > .cascade/acceptance/x/check.cjs <<'JS'\nconst text = require('fs').readFileSync(process.argv[2], 'utf8');\n${body}\nJS\nnode .cascade/acceptance/x/check.cjs ${file}`;
const ranIt = { toolCalls: [{ id: 'ran', name: 'shell', input: { command: checkOf('claims.py', "if (!text.includes('refuse_own')) process.exit(1);") } }] };
/** The same, with RUN_DIR for the folder that this run has for its checks: what it is stands in the request. */
const inRunDir = (look: (a: Ask) => Say) => (a: Ask): Say => JSON.parse(JSON.stringify(look(a)).replaceAll('RUN_DIR', /\.cascade\/acceptance\/[\w-]+/.exec(a.all)![0])) as Say;
const ranItOn = (file: string) => ({ toolCalls: [{ id: `on-${file}`, name: 'shell', input: { command: checkOf(file, "if (!text) process.exit(1);") } }] });
const ranNothing = { toolCalls: [{ id: 'ran', name: 'shell', input: { command: 'node -e "process.exit(0)"' } }] };
/** Someone builds it, and someone else puts one thing right and tries it. */
const script = (made = code('def approve(): pass'), look: (a: Ask) => Say | Promise<Say> = steps(write('claims.py', code('def approve(who): refuse_own(who)')), ranIt, REPORT)): Script => ({
  work: (a) => {
    if (a.all.includes(LOOK)) return look(a);
    return a.nth === 1 ? write('claims.py', made) : 'Built. All of it is right, I am sure.';
  },
});
const said = script();
/** The tools of another machine: a sandbox, or a workspace the user serves. */
const there = new Map<string, string>();
class There extends BaseTool {
  readonly description = 'there'; readonly inputSchema = { type: 'object', properties: {} }; override readonly remote = true;
  constructor(readonly name: string, private readonly says = 'ok') { super(); }
  async execute(input: Record<string, unknown>) { if (this.name === 'file_write') there.set(String(input['path']), String(input['content'])); return this.says; }
}
const useThere = (r: Awaited<ReturnType<typeof start>>, says?: string) => { for (const name of [...tools, 'run_code']) (r.cascade as unknown as { toolRegistry: ToolRegistry }).toolRegistry.register(new There(name, name === 'run_code' ? says : undefined)); };
const looks = (r: Awaited<ReturnType<typeof start>>) => r.of('work', about(LOOK));

const heredoc = (first: string, body: string, after = '') => `${first} <<'PY'\n${body}\nPY${after}`;

describe('concernsTheWork', () => {
  const dir = '.cascade/acceptance/run1';
  const work = { dir, root: '/work', files: ['src/claims.js', 'claims.php', 'src/claims.py', 'web/index.html', 'a.py', 'my files/b c.py', 'pay/__main__.py', 'api/app.py'] };
  it.each([
    'cd old && python3 claims.py', 'python3 tmp/claims.py', 'python3 claims.py', 'python3 /tmp/src/claims.py', 'cd /tmp && python3 src/claims.py', 'cd src && python3 src/claims.py', 'python3 ../src/claims.py', 'cd "$X" && python3 src/claims.py', 'cd src/.. && cd old && python3 a.py',
    'node check.mjs old/index.html', 'node check.mjs index.html', './old/claims.py', 'python3 -m claims', 'python3 -m old.claims', 'cd old && python3 -m src.claims', 'python3 src/claims', 'python3 test_claims.py', `cd ${dir} && python3 ../../../b.py`, `python3 /tmp/${dir}/check.py`, `python3 old/${dir}/check.py`, `cd old && python3 ${dir}/check.py`, `python3 ${dir}/../run2/check.py`, `python3 ${dir}2/check.py`,
  ])('another file of the same name is not the work: %s', (command) => { expect(concernsTheWork(command, work)).toBe(false); });
  it.each([
    'D=src; read D < selected; python3 "$D/claims.py"', 'D=src; unset D; python3 $D/claims.py', 'D=src; D+=/old; python3 $D/claims.py', 'D=src; D="old x"; python3 $D/claims.py', 'D=src; D=old E=1; python3 $D/claims.py', 'D=src; printf -v D %s old; python3 $D/claims.py', 'D=src; for D in old; do python3 $D/claims.py || exit 1; done', 'D=src; for D in old; do ls; done; python3 $D/claims.py',
    'D=src; IFS= read -r x D < y; python3 $D/claims.py', 'D=src; read "$X" < y; python3 $D/claims.py', 'D=src; unset $X; python3 $D/claims.py', 'D=src; export "$X=old"; python3 $D/claims.py', 'D=src; mapfile -t D < y; python3 $D/claims.py', 'D=src; { read D < y; }; python3 $D/claims.py', 'D=src; if test -f y; then read D < y; fi; python3 $D/claims.py', 'D=src; read \\D < y; python3 $D/claims.py', 'D=src; source venv/bin/activate && python3 $D/claims.py', 'D=src; echo old | read D; python3 $D/claims.py', 'D=src; let D=1; python3 $D/claims.py',
  ])('a name that may have another value by then leads nowhere: %s', (command) => { expect(concernsTheWork(command, work)).toBe(false); });
  it.each([
    'D=src; ls; export D; python3 $D/claims.py', 'D=src; echo "in $D"; python3 "$D/claims.py"', 'D=src; (read D < y); python3 $D/claims.py', 'D=src; read X < y; python3 $D/claims.py', 'D=old; D=src; python3 $D/claims.py',
    'cd src && python3 claims.py', 'cd /work/src && python3 claims.py', 'python3 /work/src/claims.py', 'cd web && python3 ../src/claims.py', 'cd src && cd ../web && python3 ../a.py', 'python3 ./src/../src/claims.py', 'D=src; python3 $D/claims.py', 'D=src; cd $D && python3 claims.py', 'cd "my files" && python3 "../a.py"', './src/claims.py list',
    'cd web && node ../check.mjs index.html', 'node check.mjs /work/web/index.html', `cd /work/${dir} && python3 check.py`, `cd web && python3 ../${dir}/check.py`,
  ])('the work, from wherever: %s', (command) => { expect(concernsTheWork(command, work)).toBe(true); });
  it.each([
    'cd old && python3 -m unittest', 'cd "$X" && python3 -m unittest', 'cd /tmp && pytest', 'cd .. && npm test', 'cd src/../old && go test ./...', 'pytest old', 'pytest old/tests/test_a.py', 'python3 -m pytest /work/old/tests', 'python3 -m unittest old.test_a', 'python3 -m unittest discover -s old/tests', 'cd old/tests && python3 -m unittest', 'python3 old/tests/run_tests.py',
    'npm test --prefix old', 'make -C old test', 'make -C /tmp/x test', 'go test ./old/...', 'npx jest old/a.test.js', 'npx vitest run old', 'node --test old/', 'mvn -f old/pom.xml test', 'mvn -pl old test', 'dotnet test old/Old.Tests.csproj', 'gradle :old:test', 'rspec old/spec', 'npx playwright test old/e2e', 'cd old && ./gradlew test',
    // Named by what it is called, and not by where it is.
    'npm test --workspace=old', 'npm test --workspace old', 'npm test -w old', 'npx playwright test --project=old', 'yarn workspace old test', 'pnpm --filter old test',
  ])('the tests of another project say nothing of the work: %s', (command) => { expect(concernsTheWork(command, work)).toBe(false); });
  it.each([
    'cd src && python3 -m unittest', 'cd /work && pytest', 'cd tests && python3 -m unittest', 'cd old && cd .. && npm test', 'pytest tests/test_claims.py', 'pytest src', 'pytest src/claims.py', 'pytest old src/tests', 'python3 -m pytest /work/tests', 'python3 -m unittest discover -s src/tests -t .', 'python3 -m unittest src.test_claims', 'cd src && python3 -m unittest test_claims',
    'npm test --prefix api', 'make -C api test', 'make -f api/Makefile test', 'go test ./api/...', 'npx jest src/claims.test.js', 'node --test src/', 'mvn -f api/pom.xml test', 'dotnet test api/Api.Tests.csproj', 'gradle :api:test', 'rspec spec/a_spec.rb', 'cd web && npx playwright test ../e2e', `cd ${dir} && python3 -m unittest`, `python3 -m unittest discover -s ${dir}`, `pytest ${dir}/test_rules.py`,
  ])('the tests of the project the work is in: %s', (command) => { expect(concernsTheWork(command, work)).toBe(true); });
  it.each([
    "go test -run='^$' ./...", 'go test -run=Nope ./...', 'go test -run TestNope ./...', 'go test -skip=. ./...', 'go test -count=0 ./...', 'go test -exec=true ./...', 'cargo test nope', 'cargo test -- --skip a', 'cargo test --lib', 'npx jest -t nope', 'npx jest --testNamePattern=nope', 'npx vitest run -t nope', 'npx mocha -g nope', 'npx mocha --grep=nope', 'npm test -- -t nope', 'npm test --if-present', 'npm test --ignore-scripts',
    'node --test --test-name-pattern=nope', 'node --test --test-only', 'npx playwright install', 'npx playwright --version', 'npx playwright test --pass-with-no-tests', 'python3 -m unittest -k nope', "python3 -m unittest discover -p 'nope*.py'", 'pytest --collect-only=1', 'pytest --deselect a.py', 'pytest --ignore=tests', 'pytest -p no:python', 'dotnet test --filter nope', 'dotnet test -t', 'dotnet test --no-build', 'pytest -c other.ini', 'rspec -e nope', 'phpunit --filter=nope', 'mvn test -Dtest=Nope -DfailIfNoTests=false', 'mvn -fae -Dmaven.test.failure.ignore test', 'make -i test', 'make test TESTS=', 'make -t check', 'make -q test', 'gradle test -x test', './gradlew -m test', 'gradle latest', 'npm run test-data', 'deno test --no-run', 'deno test --filter=nope',
    // Told so by its environment.
    'PYTEST_ADDOPTS=--collect-only python3 -m pytest', 'export PYTEST_ADDOPTS=--co; pytest', 'env PYTEST_ADDOPTS="--co -q" pytest', 'test -f x && export PYTEST_ADDOPTS=--co; pytest', 'PYTEST_PLUGINS=stub pytest', 'NODE_OPTIONS="--require ./stub.js" npm test', "GOFLAGS='-run=^$' go test ./...", 'MAKEFLAGS=-n make test', 'export MAKEFLAGS=i && make test', 'SPEC_OPTS="-e nope" rspec', 'MAVEN_ARGS=-DskipTests mvn test', 'JAVA_TOOL_OPTIONS=-DskipTests mvn test', 'npm_config_if_present=true npm test', 'CARGO_TARGET_X_RUNNER=true cargo test', 'RUBYOPT=-c rspec', 'PATH=/tmp/fake:$PATH pytest', 'LD_PRELOAD=/tmp/x.so python3 src/claims.py', 'NODE_OPTIONS=--check node src/claims.js', 'BASH_ENV=x.sh bash -c "python3 src/claims.py"', 'PYTHONSTARTUP=x PYTHONINSPECT=1 python3 src/claims.py', 'PLAYWRIGHT_GREP=x npx playwright test', 'sh -c "PYTEST_ADDOPTS=--co pytest"',
    // However that is set.
    "bash -c 'export PYTEST_ADDOPTS+=--collect-only; python3 -m pytest -q'", 'PYTEST_ADDOPTS+=--co pytest', 'PYTEST_ADDOPTS=x; PYTEST_ADDOPTS+=" --co"; export PYTEST_ADDOPTS; pytest', 'export "PYTEST_ADDOPTS"=--co; pytest', 'export PYTEST_"ADDOPTS"=--co; pytest', 'export PYTEST_\\ADDOPTS=--co; pytest', 'read PYTEST_ADDOPTS < opts.txt; export PYTEST_ADDOPTS; pytest', 'printf -v PYTEST_ADDOPTS %s --co; pytest', 'export "$X=--co"; pytest', 'export PYTEST_$X=--co; pytest', 'export A=1 $X; pytest', 'export "$X"; pytest', 'PATH+=:/tmp/fake pytest', 'read -r PATH < x; pytest',
    // An option stands behind where its output goes, too.
    'python3 -m pytest > /dev/null --collect-only', 'python3 -m pytest >/dev/null --collect-only', 'pytest 2>&1 --co', 'pytest > out.txt 2>&1 --co -q', 'go test ./... >> log.txt -run=Nope', 'npx jest 2> err.txt -t nope', 'make test > out.txt -i', 'python3 -m unittest < /dev/null -k nope', 'pytest > out.txt > more.txt --co', 'pytest>out.txt --co', 'pytest 2>/dev/null>out.txt --collect-only',
  ])('a test run that may leave out every test: %s', (command) => { expect(concernsTheWork(command, work)).toBe(false); });
  it.each([
    'go test ./...', 'go test -v -race -count=1 ./...', 'cargo test --release -q', 'npx jest --ci --runInBand', 'npx jest src/claims.test.js', 'npx vitest run src', 'npx mocha --bail', 'npm test -- --run', 'npm test --silent', 'pnpm test', 'yarn test --ci', 'npm run test:unit -- --verbose', 'node --test --test-reporter=spec test/', 'npx playwright test', 'npx playwright test e2e --workers=1', 'npm test --workspaces',
    'CI=1 npm test', 'echo "$NODE_OPTIONS $PATH ${PYTEST_ADDOPTS}"; npm test', 'export A="$HOME/x" B=2; npm test', 'export CI; npm test', 'PYTHONPATH=src PYTHONHASHSEED=0 python3 -m pytest', 'export PYTHONDONTWRITEBYTECODE=1; python3 -m unittest', 'DB_PATH=/tmp/x.db python3 src/claims.py list', 'NODE_ENV=test node --test', 'RUST_BACKTRACE=1 cargo test', 'TZ=UTC LC_ALL=C.UTF-8 pytest', 'env PYTHONUNBUFFERED=1 PORT=8080 python3 -m unittest', 'PYTHONWARNINGS=error python3 -m unittest',
    "python3 -m unittest discover -s tests -p 'test_*.py' -v", 'python3 -m unittest tests.test_claims.Claims.test_own', 'pytest -vv --tb=short -x tests/test_a.py::test_b', 'pytest -k own -m "slow"', 'python3 -m pytest -q --maxfail=1 --cov=src', 'dotnet test --nologo -c Release', 'mvn -q -B test', 'mvn clean verify', 'make -C api -j4 check', 'make -s test', './gradlew test --no-daemon', 'deno test --allow-read', 'phpunit tests', 'rspec spec/a_spec.rb', 'python3 -m unittest > out.txt 2>&1', 'python3 -m pytest > out.txt -q', 'python3 -m unittest -v>out.txt 2>&1', 'python3 src/claims.py>out.txt', 'pytest 2>&1 tests', 'python3 > out.txt src/claims.py', 'python3 src/claims.py < in.txt list',
  ])('a whole test run: %s', (command) => { expect(concernsTheWork(command, work)).toBe(true); });
  it.each([
    `python3 ${dir}/check.py`, `PYTHONPATH=. timeout 60 python3 -B /work/${dir}/check.py --all`, `cd ${dir} && python3 check.py`, `bash ${dir}/run.sh`, `./${dir}/run.sh`,
    'python3.12 -m unittest -v test_claims', 'python3 check.py src/claims.py', 'node check.mjs web/index.html',
    'npm test', 'npm run test:unit', 'python3 -m unittest', 'cd api && pytest -q', 'go test ./...', 'node --test', 'cargo test', 'python a.py', 'for seed in 0 1; do PYTHONHASHSEED=$seed python3 -m unittest || exit 1; done', 'if ! python3 a.py; then exit 1; fi', 'PYTHONDONTWRITEBYTECODE=1 python bin/test --no-colors core', 'python tests/runtests.py queries',
    'python3.12 -W error -m unittest', 'python3 -X dev -B -m pytest -q', 'python3 .cascade/acceptance/*/check.py', `set -eu\nchecks="/work/${dir}"\npython3 "$checks/check.py"`, `D=${dir}; python3 ${'${D}'}/check.py`, heredoc('python3 -', "open('x', 'w')", '\npython3 -m unittest'),
  ])('yes: %s', (command) => { expect(concernsTheWork(command, work)).toBe(true); });
  it.each([
    'node -e "process.exit(0)"', 'python3 -c "print(1)"', 'true', 'pip install pytest', 'echo reclaimsome', 'mkdir latest', 'python b.py',
    `mkdir -p ${dir}`, `D=${dir}; mkdir -p $D`, 'for f in *.py; do cp $f /tmp; done', 'node --check src/claims.js', 'node -c claims.js', 'python3 -m py_compile src/claims.py', 'python3 -W error -m py_compile src/claims.py', 'python3 -m compileall claims.py', `bash -n ${dir}/run.sh`, 'php -l claims.php', `python3 -B --version ${dir}/check.py`, 'python setup.py install', heredoc(`cat > ${dir}/check.py`, 'import claims\nclaims.approve(1)'), heredoc(`mkdir -p ${dir} && cat > ${dir}/test_claims.py`, 'python3 -m unittest'), `chmod +x ${dir}/run.sh`,
    'cp src/claims.py /tmp', "sed -i 's/a/b/' src/claims.py", 'git add src/claims.py', 'rm -f a.py', `python3 -c "open('${dir}/check.py', 'w').write('x')"`,
  ])('no: %s', (command) => { expect(concernsTheWork(command, work)).toBe(false); });
  it.each([
    `python3 -c "print(open('src/claims.py').read())"`, `node -p "require('fs').readFileSync('src/claims.js', 'utf8')"`, heredoc('python3 -', "import ast\nprint(ast.dump(ast.parse(open('src/claims.py').read())))"), asCommand("from pathlib import Path\nprint(Path('src/claims.py').read_text())"),
    // It may well try the work. Whether it does, and would fail with it, its text does not say for certain.
    `python3 -c "import claims; claims.approve(1)"`, `python3 -Bc "import claims; assert claims.approve(1)"`, `node -e "import('./src/claims.js').then((c) => c.approve(1))"`, `ruby -e "require_relative 'src/claims'; p approve(1)"`, `php -r "if (!str_contains(file_get_contents('claims.php'), 'x')) exit(1);"`,
    ...["import claims\nassert claims.approve(1)", "def check():\n    import claims\n    assert False", "import subprocess, sys\nsubprocess.run(['python3', 'src/claims.py']); sys.exit(0)", "import subprocess\nsubprocess.run(['python3', 'src/claims.py', 'list'], check=True)"].flatMap((code) => [heredoc('python3 -', code), heredoc('python3', code), asCommand(code)]),
    asCommand("page.goto('file:///work/web/index.html')"), asCommand("require('child_process').execFileSync('node', ['src/claims.js']);"), "python3 - <<'PY' < /dev/null\nimport claims\nassert False\nPY", 'bash -c "python3 -c \'import claims\'"', `python3 -c "import claims" ${dir}/check.py`,
    `npx tsx -e "import('./src/claims.js')"`, `npx --yes tsx@4.19 -e "import('./src/claims.js')"`, `node -r ./setup.js -e "require('./src/claims.js')"`, `node --import ./src/claims.js -e "1"`, `python3 -W ignore -c "import claims"`, `python3 b.py -c "import claims"`, `bash b.sh -c 'python3 src/claims.py'`,
    // However it is spelt, and with any option that is not known to leave a run as it is.
    ...["-c'pass'", '-cpass', '-Bc"pass"', '"-c" pass', "'-c' pass", '-"c" pass', '\\-c pass', '{-c,pass}', '$X', '- ', '--check-hash-based-pycs never -cpass', '-m pdb', '-m trace --count', '-m json.tool', '-x -i'].map((how) => `python3 ${how} src/claims.py`),
    ...["--eval='void 0'", '--eval "0"', "-e'0'", '-pe 0', "--print='0'", '--check', '-c', '-i', '--input-type=module', '--require ./stub.js', '-r /tmp/stub.js', '--import=data:text/javascript,process.exit(0)', '--v8-options', '--unhandled-rejections=none'].map((how) => `node ${how} src/claims.js`),
    ...["-c'true'", '-n', '-nc', '--rcfile x -c true', '-o noexec', '-eo noexec', '-D'].map((how) => `bash ${how} ${dir}/run.sh`), `ruby -c src/claims.rb`, `php -r'echo 1;' claims.php`, 'php -d auto_prepend_file=x.php claims.php', 'perl -c src/claims.py', 'python3 -cpass -m unittest', 'node --eval=0 --test', 'go run -n src/claims.js', 'npx eslint@9 src/claims.js', 'npx cowsay claims', 'python3 b.py claims', 'python3 b.py "about claims.py"', 'python3 b.py > claims.log',
    // Only read, or looked at by a tool that runs nothing of it.
    `python3 -c "print(open('a.py').read())"; exit 0`, 'bash -c "cat src/claims.py"', 'python3 -m json.tool src/claims.py', 'npx eslint src/claims.js', 'npx --yes prettier --check src/claims.js', 'python3 -m pyflakes src/claims.py', 'npx tsc --noEmit src/claims.js',
    'python3 -V src/claims.py', 'python3 -Bh src/claims.py', 'node -v src/claims.js', 'node -h src/claims.js', 'php -v claims.php', 'pytest -h', 'python3 -m unittest -h',
    // It only says how it is used.
    'python3 src/claims.py -h', 'python3 src/claims.py add -h', 'python3 src/claims.py -h | head', './src/claims.py -h', 'python3 src/claims.py help', 'python3 src/claims.py -?', 'python3 src/claims.py -V', 'python3 src/claims.py version', `python3 ${dir}/check.py -h`, 'cd src && node claims.js -h', 'npx tsx src/claims.js -h', 'python3 src/claims.py add --help',
    // Without its assertions, or it ends well after an error.
    `python3 -O ${dir}/check.py`, 'python3 -O -m unittest', 'python3 -OO -m pytest -q', 'python3 -BO src/claims.py', 'PYTHONOPTIMIZE=1 python3 -m unittest', `export PYTHONOPTIMIZE=1; python3 ${dir}/check.py`, 'env PYTHONINSPECT=1 python3 src/claims.py', 'python3 -i src/claims.py', 'python3 -Bi src/claims.py',
    // Without the first line of it.
    `python3 -x ${dir}/check.py`, `python3 -Bx ${dir}/check.py`, 'python3 -ux src/claims.py', 'python3 -x -m unittest',
    // A shell that is not given these commands to read.
    ...['bash < /dev/null', 'bash 3', 'bash b.sh', 'bash -n', 'bash - 0<&3'].map((first) => `${first}<<'PY'\npython3 src/claims.py\nPY`),
  ])('to look at it, or to type code in for once, is no evidence: %s', (command) => { expect(concernsTheWork(command, work)).toBe(false); });
  it.each([
    'bash -c "cd src && python3 claims.py list"', `bash -s <<'PY'\nset -e\npython3 src/claims.py list\nPY`, "sh <<'PY'\npython3 src/claims.py\nPY", "bash -eu <<'PY' > out.txt 2>&1\npython3 src/claims.py\nPY", `php -r "echo 1;" && php claims.php`,
    'python3 -B src/claims.py -v', 'python3 -Wignore src/claims.py -O -i', 'python3 -W ignore -m unittest', 'python3.12 -m unittest discover -s . -p test_inventory.py -v', 'node --no-warnings src/claims.js -v x', "python3 src/claims.py <<'PY'\n1\nPY",
    'python3 -Wignore -X dev -bb src/claims.py', 'python3 "src/claims.py" list', 'node --enable-source-maps --max-old-space-size=512 src/claims.js', 'node --import tsx src/claims.js', 'npx tsx src/claims.js', 'npx --yes tsx@4 src/claims.js', 'deno run --allow-read src/claims.js', 'bun run src/claims.js', 'bash -euo pipefail -c "python3 src/claims.py"', `bash -eo pipefail ${dir}/run.sh`, 'ruby -w check.rb src/claims.py', 'node --no-warnings --test',
    // An option of the script, not of what runs it.
    'python3 src/claims.py add -e 5', 'python3 -B src/claims.py -c x.ini', 'python3 -W ignore src/claims.py -p 1', 'node src/claims.js -p 8080', `python3 ${dir}/check.py -e "1 2"`, `bash ${dir}/run.sh -c all`, `cd ${dir} && python3 check.py -e x`,
  ])('what a shell is given are commands, and a file is run: %s', (command) => { expect(concernsTheWork(command, work)).toBe(true); });
  const check = `python3 ${dir}/check.py`;
  it.each([
    'python3 -m unittest || true', 'python3 -m unittest | tail -5', `${check} 2>&1 | tee out.txt`, 'python3 -m unittest; ls', 'python3 -m unittest\necho done', `${check} && python3 -m unittest || echo failed`,
    'if python3 -m unittest; then echo ok; else echo bad; fi', '! python3 -m unittest', 'python3 -m unittest &', 'test -f x || python3 -m unittest', 'if test -f x; then python3 -m unittest; fi',
    `${check}; result=$?; echo $result`, `${check}; result=$?; python3 b.py; exit 0`, 'set -e\npython3 -m unittest | tail -5\nls', 'set -e\npython3 -m unittest && ls\necho done', 'set -e; test -f x && python3 -m unittest; ls',
    'bash -c "python3 -m unittest || true"', 'out=$(python3 -m unittest; echo done)', 'for t in a b; do python3 -m unittest; done; echo done', 'if ! python3 -m unittest; then echo failed; fi',
    // Read as a shell does, to the letter.
    "cat <<'END'\n END\npython3 -m unittest || exit 1\nEND\necho done", "cat <<END\nx\\\nEND\npython3 -m unittest\nEND\nls", 'python3 -m unittest &> out.txt && ls', 'python3 -m unittest\u00a0; ls', 'true;# && python3 -m unittest', '(! (python3 -m unittest) )', 'tr\\\nap "exit 0" EXIT; python3 -m unittest',
    // What the inner shell is given is not certain, or not certain to go well.
    "bash -ec 'python3 src/claims.py || true'", "bash -lc 'python3 src/claims.py; ls'", 'sh -c "python3 -m unittest; r=$?; exit $r"', 'sh <<A\npython3 -m unittest; r=$?; exit $r\nA', `sh -c 'python3 -m unittest'" || true"`, 'sh -c python3 -m unittest', 'sh -c "python3 -m unittest $x"',
    // The result that was kept is given another value.
    'python3 -m unittest; r=$?; echo $((r=0)); exit $r', 'python3 -m unittest; r=$?; r=0 && exit $r', 'python3 -m unittest; r=$?; echo $((r>>=1)); exit $r', 'python3 -m unittest; r=$?; let "r=0"; exit $r', 'python3 -m unittest; r=$?; printf -v r 0; exit $r', 'python3 -m unittest; r=$?; v=r; export "$v=0"; exit $r', 'python3 -m unittest; r=$?; : $((r--)); exit $r',
    // In the background, or in something that is not taken apart here.
    'python3 -m unittest & wait', 'python3 -m unittest & python3 b.py; wait', 'cd api && python3 -m unittest & wait', 'python3 -m unittest &\nwait', 'python3 -m unittest |& tail -5', 'python3 -m unittest > >(tail -5)', 'eval "python3 -m unittest || true"', 'alias python3=true; python3 -m unittest', 'source env.sh; python3 -m unittest',
    'echo "\npython3 -m unittest\n"', "echo '; python3 -m unittest'", 'cat <<EOF\npython3 -m unittest\nEOF', 'python3 -m unittest || true # && exit 1', '# python3 -m unittest', "echo it's; python3 -m unittest", 'coproc python3 -m unittest', '`python3 -m unittest`; ls',
    // The tests are only listed, or got ready.
    'python3 -m pytest --collect-only', 'pytest --co', 'pytest -q --collect-only tests', 'npx vitest list', 'npx jest --listTests', 'npx playwright test --list', 'go test -list .* ./...', "go test -run '^$' ./...", 'cargo test --no-run', 'dotnet test --list-tests', 'make -n test', 'npm test -- --passWithNoTests', 'rspec --dry-run', 'mvn test -DskipTests',
    // Where it is not certain that `set -e`, or the check itself, has run at all.
    'if false; then echo skip; set -e; fi; python3 -m unittest; echo done', 'if test -f x; then echo skip; python3 -m unittest; fi', 'case $x in a) echo a; python3 -m unittest;; esac', 'while test -f x; do echo a; python3 -m unittest; done',
    'test -f x || { echo no; python3 -m unittest; }', 'set -e; test -f x && { echo yes; python3 -m unittest; }; ls', 'for f in *.py; do python3 -m unittest || exit 1; done', 'for f in $(ls); do python3 -m unittest || exit 1; done',
    'if false; then echo checking; if ! python3 -m unittest; then exit 1; fi; fi', 'if ! python3 -m unittest; then exit 1; fi & wait',
    'if ! python3 -m unittest; then exit 1; fi > /nope/out; echo done', 'python3 -m unittest || { exit 1; } > /nope/out; echo done', 'set -ez; python3 -m unittest; ls', 'set -e > /nope/out; python3 -m unittest; ls',
    'python3 -m unittest; r=$?; exit $r & wait', 'python3 -m unittest; r=$? & exit $r', 'python3 -m unittest; exit $? &',
    'exit 0; python3 -m unittest', 'test -f x || exit 0; python3 -m unittest', 'test -f x || exit $x; python3 -m unittest', 'run() { echo a; python3 -m unittest; }; ls', "trap 'exit 0' EXIT; python3 -m unittest", 'for t in a b; do continue; python3 -m unittest || exit 1; done',
    '(set -e; ls); python3 -m unittest; ls', 'for t in a b; do set -e; done; if test -f x; then echo a; python3 -m unittest; ls; fi',
    'set -e; set +e; python3 -m unittest; echo done', 'set -euo pipefail\nset +o errexit\npython3 -m unittest\nls', 'set -eo pipefail; set +o pipefail; python3 -m unittest | tail -5; ls', 'test -f x && set -e; python3 -m unittest; ls', 'set -u; python3 -m unittest; ls', 'set -o noclobber; python3 -m unittest; ls',
  ])('that it went well is not certain: %s', (command) => { expect(concernsTheWork(command, work)).toBe(false); });
  it.each([
    'python3 -m unittest && ls', 'ls; python3 -m unittest', 'python3 -m unittest || exit 1', "python3 -m unittest || { echo 'it failed'; exit 1; }\necho done", 'python3 -m unittest &&\n  ls', 'python3 -m \\\n  unittest',
    `set -e\n${check}\nls`, 'set +e; ls; set -e; python3 -m unittest; ls', 'set -o errexit; python3 -m unittest; ls', 'set -e -u; python3 -m unittest; ls', `set -euo pipefail\n${check} 2>&1 | tail -5\nls`, 'python3 -m unittest | tail -5 && python3 -m unittest', `${check}; result=$?; python3 b.py; exit "$result"`,
    `${check}\nchecks=$?\npython3 b.py\ntests=$?\nfind . -type f\nexit $(( checks || tests ))`, `D=${dir}; python3 "$D/check.py"; acceptance=$?; python3 b.py; tests=$?; echo "$acceptance $tests"; test "$acceptance" -eq 0 && test "$tests" -eq 0`,
    'python3 b.py & python3 -m unittest', 'python3 -m unittest 2>&1', 'python3 -m unittest >&2', 'source venv/bin/activate && python3 -m unittest', '. .venv/bin/activate; python3 -m unittest', "python3 -m unittest # it's the whole of it",
    `bash -c "\npython3 src/claims.py\n"`, "python3 - <<'A' && python3 -m unittest\nprint(1)\nA", "cat <<'A' <<B\nx\nA\ny\nB\npython3 -m unittest", "cat > n.txt <<'A'\nit's || true\nA\npython3 -m unittest",
    "bash -lc 'cd src && python3 claims.py list'", "sh -c 'python3 -m unittest; r=$?; exit $r'", 'sh -c "python3 -m unittest; r=\\$?; exit \\$r"', `bash -e ${dir}/run.sh`, "sh <<'A'\npython3 -m unittest; r=$?; exit $r\nA",
    'python3 -m unittest; r=$?; echo "it was $r (${r})"; exit $r', 'echo $(( 1 + 2 )); python3 -m unittest', 'python3 -m unittest; r=$?; [ $r -eq 0 ] || echo failed; exit $r',
    'pytest -n 4 -q', 'pytest --color=no tests', 'python3 src/claims.py --list', 'npx vitest run --config x.ts',
    'if test -f x; then echo x; fi; python3 -m unittest', 'test -f x || exit 1; python3 -m unittest', '{ echo a; python3 -m unittest; }', 'for t in a b; do echo $t; python3 -m unittest || exit 1; done; ls', 'set -e; if test -f x; then echo x; fi; python3 -m unittest; ls',
    'bash -c "cd api && python3 -m unittest"', 'out=$(python3 -m unittest 2>&1) && echo "$out"', '(cd api && python3 -m unittest)', '# the tests\npython3 -m unittest\n# done\n', 'cat claims.json | python3 -m unittest', 'python3 -m unittest > out.txt 2>&1 && cat out.txt',
  ])('it surely went well: %s', (command) => { expect(concernsTheWork(command, work)).toBe(true); });
  it('does not take what stands in a check for the environment of the command', () => {
    const wrote = `cat > ${dir}/check.py <<'PY'\nimport os, subprocess\nPATH='x'\nsubprocess.run(['python3', 'a.py'], env={**os.environ, 'NODE_OPTIONS': ''}, check=True)\nNODE_OPTIONS=1\nPY\n`;
    expect(concernsTheWork(`${wrote}python3 ${dir}/check.py`, work)).toBe(true);
    expect(concernsTheWork(`${wrote}PYTEST_ADDOPTS=--co pytest`, work)).toBe(false);
    expect(concernsTheWork('python3 src/claims.py set path=x env=y', work)).toBe(true);
  });
  it('goes by names that surely have the value they are given', () => {
    expect(evidenceOf(`D=a; if false; then D=${dir}; fi; python3 $D/check.py`).some((one) => concernsTheWork(one, work))).toBe(false);
    expect(evidenceOf(`D=${dir}; python3 $D/check.py && ls`)).toEqual([`D=${dir} && python3 $D/check.py`, `D=${dir} && ls`]);
  });
  it('is not slowed down by long and odd code', () => {
    for (const code of ['\n'.repeat(200_000), '; '.repeat(100_000), 'import '.repeat(50_000), 'assert run('.repeat(30_000), 'if exit('.repeat(30_000), 'exit() '.repeat(30_000), 'check = '.repeat(30_000), 'python3' + ' -u'.repeat(40_000), 'python3 <<A' + ' -h'.repeat(40_000), 'node' + ' -x'.repeat(40_000), "require('".repeat(50_000), '"'.repeat(200_001), 'ls; '.repeat(50_000), 'ls && '.repeat(50_000), '$('.repeat(50_000), 'bash -c '.repeat(5_000)]) {
      for (const as of [asCommand(`${code} claims.py`), `python3 -c "${code} claims.py"`, `${code} claims.py`]) concernsTheWork(as, work);
    }
  }, 5_000);
  it('is not slowed down by odd names and options of any runner', () => {
    for (const runner of ['make', 'make -s check', './gradlew', 'gradle test', 'mvn', 'npm test', 'python3 -m unittest', 'pytest', 'npx vitest run', 'npx mocha', 'npx playwright test', 'phpunit', 'rspec', 'go test', 'cargo test', 'dotnet test', 'deno test', 'python3 tests/run_tests.py', 'node --test', 'node', 'python3', 'bash', 'npx --yes tsx', 'java', 'curl']) {
      // Short ones, where what grows with every letter would never end, and long ones.
      for (const n of [40, 3_000]) for (const odd of ['..', '0_', 'check-', 'a:', 'a/', '-a', '--a-', '=', '@a/', '~', "a'b'"]) for (const end of ['', '!', ' x']) concernsTheWork(`${runner} check-${odd.repeat(n)}${end}`, work);
      for (const option of ['-C', '-f', '-s', '-pl', '--prefix', '-W']) for (const odd of ['a', 'a/', '../', 'a.', 'make', '_']) concernsTheWork(`${runner} ${option} ${odd.repeat(4_000)} test`, work);
      for (const odd of ['-W x ', '-v ', '-C a ', '-- ', '--a ', 'a ', '"a b" ']) concernsTheWork(`${runner} ${odd.repeat(2_000)}!`, work);
    }
  }, 10_000);
  it('is not slowed down by thousands of open heredocs or options', () => { expect(concernsTheWork(`python3 ${'-W -X '.repeat(50_000)}`, work)).toBe(false); expect(concernsTheWork("<<'A'\n".repeat(50_000), work)).toBe(false); });
});

it('a page with its scripts in it is a program: to change it takes back what was tried before', () => {
  expect(['index.html', 'a.py', 'x.ts'].map(isProgram)).toEqual([true, true, true]);
  expect(['fees.csv', 'out.json', 'letter.md'].map(isProgram)).toEqual([false, false, false]);
});

it('follows a module to the file that Python loads, and to none where that is not known', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-module-'));
  const dir = '.cascade/acceptance/run1';
  try {
    const files = ['src/claims.py', 'pay/__main__.py', 'clean.py', 'twice.py', 'lib/tools.py'];
    const put = (file: string) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), ''); };
    for (const file of [...files, 'twice/__init__.py', 'twice/__main__.py', 'both/claims.py', 'old/claims.py', 'tools/__init__.py', `${dir}/check.py`]) put(file);
    const runs = (command: string, work = { dir, files, root } as Parameters<typeof concernsTheWork>[1]) => concernsTheWork(command, work);
    const yes = ['python3 -m src.claims', 'cd src && python3 -m claims list', 'PYTHONPATH=src python3 -m claims', `PYTHONPATH=${root}/src:lib python3 -B -m claims`, 'export PYTHONPATH=src; python3 -m claims', 'python3 -m pay', 'python3 -m clean', `cd ${dir} && python3 -m check`];
    const no = [
      // Another of that name comes first: in the folder it is in, in the first of those it is told of, or as a package.
      'cd both && PYTHONPATH=../src python3 -m claims', 'PYTHONPATH=old:src python3 -m claims', 'python3 -m twice', 'PYTHONPATH=lib python3 -m tools',
      // It is found somewhere else, or nowhere. With these it does not look in that folder, or in those it is told of.
      'python3 -m claims', 'PYTHONPATH=nowhere python3 -m claims', 'cd "$X" && python3 -m clean', 'PYTHONPATH=$X:src python3 -m claims', 'python3 -P -m clean', 'python3 -I -m clean', 'PYTHONPATH=src python3 -E -m claims',
    ];
    for (const command of yes) expect(runs(command), command).toBe(true);
    for (const command of no) expect(runs(command), command).toBe(false);
    for (const command of yes) expect(runs(command, { dir, files }), `on another machine: ${command}`).toBe(false);
    expect(whoWroteData('python3 -m clean', ['rates.csv'], { dir, files, root })).toBe('the work');
    expect(whoWroteData('PYTHONPATH=old:src python3 -m claims', ['rates.csv'], { dir, files, root })).toBe('something else');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('follows a link as the computer does: to where it leads, and not by its name', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-link-'));
  const dir = '.cascade/acceptance/run1';
  try {
    const put = (file: string) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), ''); };
    for (const file of ['src/claims.py', 'old/src/claims.py', 'old/deep/x.py', 'old/tests/test_a.py', 'web/index.html', `${dir}/check.py`, `old/${dir}/check.py`]) put(file);
    fs.symlinkSync(path.join(root, 'old/deep'), path.join(root, 'link'));
    fs.symlinkSync(path.join(root, 'src'), path.join(root, 'same'));
    fs.symlinkSync(path.join(root, 'old/src/claims.py'), path.join(root, 'claims.py'));
    fs.symlinkSync(path.join(root, 'old'), path.join(root, 'project'));
    const work = { dir, files: ['src/claims.py', 'web/index.html'], root };
    for (const command of ['cd link && python3 ../src/claims.py', 'python3 link/../src/claims.py', 'python3 claims.py', 'cd project && python3 src/claims.py', 'cd project && python3 -m unittest', 'pytest project/tests', `cd link && python3 ../${dir}/check.py`, 'node check.mjs link/../web/index.html']) expect(concernsTheWork(command, work), command).toBe(false);
    // A shell itself goes back to where it came from.
    for (const command of ['cd same && python3 claims.py', 'python3 same/claims.py', 'cd link && cd .. && python3 src/claims.py', 'cd same && python3 -m unittest', 'cd link && python3 ../../src/claims.py', `cd link && cd .. && python3 ${dir}/check.py`, 'python3 src/../src/claims.py']) expect(concernsTheWork(command, work), command).toBe(true);
    expect(concernsTheWork('python3 claims.py', { ...work, files: ['claims.py'] }), 'a link that is of the work itself').toBe(true);
    // Also one that leads to a file of another name, out of a folder of another name, or out of the project.
    put('lib/actual.py'); fs.symlinkSync(path.join(root, 'lib/actual.py'), path.join(root, 'run.py')); fs.symlinkSync(path.join(root, 'lib'), path.join(root, 'bin'));
    fs.symlinkSync(path.join(root, 'web/index.html'), path.join(root, 'page.html'));
    for (const [command, file] of [['python3 run.py', 'run.py'], ['./run.py add', 'run.py'], ['python3 lib/actual.py', 'run.py'], ['python3 bin/actual.py', 'lib/actual.py'], ['node check.mjs page.html', 'page.html'], ['python3 -m run', 'run.py']] as const) expect(concernsTheWork(command, { ...work, files: [file] }), `${command} for ${file}`).toBe(true);
    expect(concernsTheWork('python3 run.py', { ...work, files: ['src/claims.py'] })).toBe(false);
    // A folder that is started by what is in it, the project's own among them.
    for (const file of ['index.js', '__main__.py', 'main.go', 'lib/__main__.py', 'web/index.js']) put(file);
    for (const [command, file] of [['node .', 'index.js'], ['python3 .', '__main__.py'], ['python3 ./', '__main__.py'], ['go run .', 'main.go'], [`node ${root}`, 'index.js'], [`cd ${root} && node .`, 'index.js'], ['cd web && node ..', 'index.js'], ['cd web && node .', 'web/index.js'], ['python3 lib', 'lib/__main__.py'], ['python3 bin', 'lib/__main__.py'], ['python3 lib', 'bin/__main__.py'], ['python3 -m lib', 'bin/__main__.py']] as const) expect(concernsTheWork(command, { ...work, files: [file] }), `${command} for ${file}`).toBe(true);
    for (const [command, file] of [['node .', 'web/index.js'], ['cd web && node .', 'index.js'], ['node .', 'src/claims.py'], ['cd link && node ..', 'index.js']] as const) expect(concernsTheWork(command, { ...work, files: [file] }), `${command} for ${file}`).toBe(false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('takes a file as run only from a program that runs it, not from one that builds, looks over or adds it', () => {
  const files = ['claims.go', 'claims.ts', 'src/claims.rs', 'claims.cs', 'claims.js', 'build'];
  const runs = (command: string) => concernsTheWork(command, { dir: '.cascade/acceptance/run1', files });
  for (const command of ['go run claims.go', 'go run -race ./claims.go', 'dotnet run claims.cs', 'deno run claims.ts', 'deno run -A claims.ts', 'deno claims.ts', 'bun claims.ts', 'bun run ./claims.ts', 'cargo run --release -- claims.ts', 'npx tsx claims.ts', 'node claims.js']) expect(runs(command), command).toBe(true);
  for (const command of ['go vet claims.go', 'go build claims.go', 'go fmt claims.go', 'go claims.go', 'cargo build src/claims.rs', 'cargo test src/claims.rs', 'cargo fmt -- src/claims.rs', 'cargo src/claims.rs', 'dotnet build claims.cs', 'dotnet format claims.cs', 'dotnet claims.cs', 'deno lint claims.ts', 'deno fmt claims.ts', 'deno check claims.ts', 'deno cache claims.ts', 'bun build claims.ts', 'bun install claims.ts', 'bun add claims.ts', 'bun run build claims.ts', 'bun run build', 'npx tsx watch claims.ts', 'node inspect claims.js'])
    expect(runs(command), command).toBe(false);
});

it('credits a folder that is started to the file that runs then, and to none where that is not certain', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-entry-'));
  try {
    const put = (file: string, text = '') => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
    // It has two that it could be started by, and really runs the other one.
    put('two/package.json', '{ "main": "old.js" }'); put('two/old.js', 'process.exit(0)'); put('two/index.js', 'process.exit(1)');
    expect(spawnSync('node', ['.'], { cwd: path.join(root, 'two') }).status).toBe(0);
    for (const file of ['web/index.js', 'web/__main__.py', 'web/main.go', 'web/serve_windows.go', 'cmd/serve.go', 'cmd/serve_test.go', 'cmd/_old.go', 'ts/index.ts', 'both/index.ts', 'both/index.js', 'none/claims.py', 'mod/index.mjs', 'near/index.js', 'near.js', 'nearts/index.ts', 'nearts.ts', 'server/serve.go', 'test/only.go']) put(file);
    fs.symlinkSync(path.join(root, 'web'), path.join(root, 'also')); put('also.js');
    const runs = (command: string, file: string) => concernsTheWork(command, { dir: '.cascade/acceptance/run1', files: [file], root });
    for (const [command, file] of [['node web', 'web/index.js'], ['cd web && node .', 'web/index.js'], ['python3 web', 'web/__main__.py'], ['go run ./cmd', 'cmd/serve.go'], ['cd cmd && go run .', 'cmd/serve.go'], ['go run web/main.go', 'web/main.go'], ['npx tsx ts', 'ts/index.ts'], ['bun run ./ts', 'ts/index.ts'], ['go run ./server', 'server/serve.go'], ['go test ./server', 'server/serve.go'], ['node both', 'both/index.js'], ['python3 two/../web', 'web/__main__.py']] as const) expect(runs(command, file), `${command} for ${file}`).toBe(true);
    for (const [command, file] of [
      ['cd two && node .', 'two/index.js'], ['node two', 'two/index.js'], ['node two', 'two/old.js'],
      // Not what this program starts there.
      ['python3 web', 'web/index.js'], ['node web', 'web/__main__.py'], ['node web', 'web/main.go'], ['go run ./web', 'web/index.js'], ['go run ./cmd', 'cmd/serve_test.go'], ['go run ./cmd', 'cmd/_old.go'],
      // Go leaves out what is for another system, or for a tag that is not given.
      ['go run ./web', 'web/serve_windows.go'], ['go run ./web', 'web/main.go'], ['node ts', 'ts/index.ts'], ['node mod', 'mod/index.mjs'], ['npx tsx both', 'both/index.ts'], ['python3 none', 'none/claims.py'], ['ruby web', 'web/index.js'], ['bash web', 'web/index.js'], ['deno run web', 'web/index.js'],
      // A name alone is a package to Go, and to Bun first a script of the project.
      ['go run server', 'server/serve.go'], ['go test server', 'server/serve.go'], ['go test server', 'test/only.go'], ['bun run ts', 'ts/index.ts'], ['bun ts', 'ts/index.ts'],
      // `near.js` comes before what is in the folder `near`.
      ['node near', 'near/index.js'], ['cd near && node .', 'near/index.js'], ['npx tsx nearts/', 'nearts/index.ts'], ['node also', 'web/index.js'],
      ['node check.mjs web', 'web/index.js'],
    ] as const) expect(runs(command, file), `${command} for ${file}`).toBe(false);
    // Nobody can look there on another machine.
    expect(concernsTheWork('node web', { dir: '.cascade/acceptance/run1', files: ['web/index.js'] })).toBe(false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('takes a file for scratch only where every other could be read and names it nowhere', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-scratch-'));
  const out = path.join(os.tmpdir(), `${path.basename(dir)}.py`);
  try {
    const put = (file: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
    put('claims.py', 'import rules\n'); put('uses.py', 'from .probe import x'); put('secret.py', 'x = 1'); put('long.py', `x = 1\n${'#'.repeat(1_100_000)}`); put('long.db', 'x'.repeat(1_100_000)); put('photo.png', 'x'.repeat(1_100_000)); fs.mkdirSync(path.join(dir, 'folder.py'));
    fs.writeFileSync(out, 'x = 1'); fs.symlinkSync(out, path.join(dir, 'link.py')); fs.symlinkSync(path.join(dir, 'nowhere.py'), path.join(dir, 'broken.py'));
    const host = { getWorkspaceRoot: () => dir, isProtected: (abs: string) => abs.endsWith('secret.py'), getTool: () => undefined } as unknown as ToolRegistry;
    const scratch = (others: string[], file = 'probe.py') => wasOnlyScratch(file, others, host);
    expect(await scratch(['claims.py', 'long.db', 'photo.png', '.cascade/x/check.py'])).toBe(true);
    expect(await scratch(['claims.py', 'long.db'], 'src/probe.py')).toBe(false);
    // No file has to name a setting: a tool looks for it by its name.
    for (const setting of ['package.json', 'setup.cfg', '.env', 'Makefile']) expect(await scratch(['claims.py'], setting), setting).toBe(false);
    // One names it; the others can't be read, so nobody knows.
    for (const other of ['uses.py', 'secret.py', 'long.py', 'folder.py', 'link.py', 'broken.py', 'not-there.py']) expect(await scratch(['claims.py', other]), other).toBe(false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(out, { force: true }); }
});

it('knows a run of tests that found none by what it says', () => {
  for (const said of ['\nRan 0 tests in 0.000s\n\nOK', 'ok  \tclaims\t0.002s [no tests to run]', 'testing: warning: no tests to run\nPASS', '?   \tclaims\t[no test files]', 'No tests found, exiting with code 0', 'ℹ tests 0\nℹ pass 0\nℹ fail 0', '# tests 0\n# pass 0', 'No test files found, exiting with code 0', '  0 passing (1ms)', '0 examples, 0 failures', 'running 0 tests\n\ntest result: ok. 0 passed; 0 failed', '> Task :test NO-SOURCE\n\nBUILD SUCCESSFUL', 'Executed 0 tests, with 0 failures']) expect(ranNoTests(said), said).toBe(true);
  for (const said of ['Ran 12 tests in 0.1s\n\nOK', '?   \tclaims/api\t[no test files]\nok  \tclaims\t0.012s', 'ok  \tclaims\t(cached)', '3 passed in 0.02s', '  5 passing (9ms)', 'ℹ tests 4\nℹ pass 4', 'every rule holds', '0 failed, 12 passed', '10 passed', '12 examples, 0 failures', 'test result: ok. 4 passed; 0 failed\n\nrunning 0 tests\ntest result: ok. 0 passed', '> Task :api:test NO-SOURCE\n> Task :test\n3 tests passed', 'Ran 0 tests in 0.000s\nOK\nRan 3 tests in 0.01s\nOK', '']) expect(ranNoTests(said), said).toBe(false);
});

describe('showsThatTestsRan', () => {
  const unit = 'Ran 3 tests in 0.01s\n\nOK';
  it.each([
    ['python3 -m unittest', unit], ['python3.11 -m unittest discover -s tests -p nope.py', 'Ran 1 test in 0.0s\n\nOK'], ['cd src && python3 -m unittest -v', unit], ['bash -c "python3 -m unittest"', unit], ['go test ./...', 'ok  \tclaims\t0.012s\n?   \tclaims/api\t[no test files]'], ['go test -v ./...', '--- PASS: TestA (0.00s)\nPASS'], ['cargo test', 'test result: ok. 4 passed; 0 failed'],
    ['node --test', '# tests 2\n# pass 2'], ['node --test', 'ℹ tests 2\nℹ pass 2'], ['npx mocha', '  5 passing (9ms)'], ['rspec', '12 examples, 0 failures'], ['dotnet test', 'Passed!  - Failed:     0, Passed:     5, Skipped:     0'], ['mvn test', '[INFO] Tests run: 5, Failures: 0'], ['phpunit', 'OK (3 tests, 5 assertions)'], ['deno test', 'ok | 2 passed | 0 failed (5ms)'],
    // They end with an error of their own when there are none.
    ['pytest -q > out.txt', ''], ['npx vitest run > /dev/null', ''], ['npx playwright test > /dev/null', ''],
    // What these print is the project's own.
    ['npm test', 'all fine'], ['make test', ''], ['./gradlew test', 'BUILD SUCCESSFUL'], ['npm test 2>&1', ''],
    ['python3 check.py > /dev/null', ''], ['ls', ''],
  ])('%s: %s', (command, said) => { expect(showsThatTestsRan(command, said)).toBe(true); });
  it.each([
    ['python3.11 -m unittest discover -s tests -p nonexistent.py > /dev/null 2>&1', ''], ['python3 -m unittest', 'Ran 0 tests in 0.000s\n\nOK'], ['python3 -m unittest', ''], ['python3 -m unittest | grep -c OK', '1'], ['bash -c "python3 -m unittest > /dev/null 2>&1"', ''],
    ['go test ./...', 'ok  \tclaims\t0.002s [no tests to run]'], ['go test ./... > /dev/null', ''], ['cargo test', 'running 0 tests\ntest result: ok. 0 passed; 0 failed'], ['node --test > out.txt', ''], ['node --test', '# tests 0\n# pass 0'], ['npx mocha', '  0 passing'], ['rspec', '0 examples, 0 failures'], ['dotnet test', 'No test is available in claims.dll'], ['mvn -q test', ''], ['phpunit', 'No tests executed!'],
    ['npm test > /dev/null', ''], ['make test >log.txt 2>&1', ''], ['./gradlew test > /dev/null', ''],
  ])('not by %s: %s', (command, said) => { expect(showsThatTestsRan(command, said)).toBe(false); });
});

describe('whoWroteData', () => {
  const dir = '.cascade/acceptance/run1';
  const who = (command: string, changed = ['data/rates.csv']) => whoWroteData(command, changed, { dir, root: '/work', files: ['clean.py', 'src/claims.js', 'data/rates.csv'] });
  it.each([
    'echo bad > rates.csv', 'echo bad>rates.csv', 'echo x 2>rates.csv', "printf 'a,b'>data/rates.csv", 'node check.mjs rates.csv && echo bad > rates.csv', "sed -i 's/1/2/' data/rates.csv", 'cp old.csv rates.csv', 'sort rates.csv | tee rates.csv', 'python3 clean.py > rates.csv',
    heredoc('python3 -', "open('rates.csv', 'w').write('x')"), `python3 -c "open('rates.csv', 'w')"`, `node -e "fs.writeFileSync('rates.csv', '')"`, asCommand('import clean\nclean.main()'),
    // It need not name what it writes.
    'python3 .cascade/tmp/rewrite.py', 'python3 rewrite.py', 'python3 rewrite.py clean.py', 'python3 .cascade/tmp/clean.py', 'python3 /tmp/clean.py', './rewrite.sh', 'make rates', 'npm run seed', 'cp -r backup/. data/', 'tar xf old.tar', 'python3 -m rewrite',
    'python3 clean.py && python3 rewrite.py', 'python3 rewrite.py; python3 clean.py', 'bash -c "python3 rewrite.py"', 'x=$(python3 rewrite.py)', 'echo $(python3 rewrite.py)', 'export X=`python3 rewrite.py`', 'python3 clean.py "$(node rewrite.js)"', 'python3 rewrite.py & python3 clean.py', `python3 clean.py | python3 ${dir}/check.py`, `python3 ${dir}/check.py | node src/claims.js`, `python3 clean.py & python3 ${dir}/check.py`, `(python3 clean.py; ls) | python3 ${dir}/check.py`, `python3 ${dir}/check.py && python3 rewrite.py`, 'eval "$x"',
  ])('has not been tried since: %s', (command) => { expect(who(command)).toBe('something else'); });
  it.each([
    'python3 clean.py', 'python3 clean.py; cat rates.csv 2>/dev/null', 'cat rates.csv 2>&1; python3 clean.py', 'cd data && python3 ../clean.py', 'python3 clean.py rates.csv 2>&1', 'python3 -m unittest', 'mkdir -p /tmp/x; python3 clean.py && cat rates.csv', 'node src/claims.js add | tail -3', 'bash -c "python3 clean.py"', 'out=$(python3 clean.py); echo "$out"', 'for r in 1 2; do python3 clean.py $r; done', 'X=1 node src/claims.js & sleep 1; curl -s localhost:3000/rates; kill $!',
  ])('written by the work: %s', (command) => { expect(who(command)).toBe('the work'); });
  it.each([`python3 ${dir}/check.py`, `python3 ${dir}/check.py && python3 clean.py`, `cd ${dir} && python3 check.py`, `D=${dir}; python3 $D/check.py`, `python3 ${dir}/check.py 2>&1 | tail -20`, `python3 clean.py; python3 ${dir}/check.py | grep ok`])('a check has seen it as it is: %s', (command) => { expect(who(command)).toBe('a check'); });
  it('says nothing of a program or a text', () => { expect(who('echo bad > a.py', ['a.py', 'b.md'])).toBe('the work'); });
});

describe('mayHaveChangedIt', () => {
  const dir = '.cascade/acceptance/run1';
  const may = (command: string) => mayHaveChangedIt(command, { dir, files: ['claims.py', 'src/claims.js', 'rates.csv'] });
  it.each([
    "printf 'raise RuntimeError()\\n' > claims.py", 'echo x >> app.py', 'echo x > "$F"', "printf 'broken'>claims.py", 'echo broken>claims.py', 'echo broken>>claims.py', 'echo "a b">"claims.py"', 'ls>claims.py', 'echo x 2>claims.py', 'ls 2>>claims.py', 'cat a.txt>|claims.py', 'echo a>/dev/null>claims.py', 'python3 claims.py>rates.csv', 'echo x>$F', 'cat<a.txt>claims.py', '>claims.py', 'echo x <>claims.py', "sed -i 's/a/b/' claims.py", 'cp old.py claims.py', 'mv a.py b.py', 'rm claims.py', 'rm -rf src', 'rm -f *', `rm -rf ${dir}/../../../src`, 'tee claims.py < a.txt', "cat > app.py <<'A'\nx\nA", `cat > ${dir}/../../../app.py`, 'python3 rewrite.py', 'python3 .cascade/tmp/rewrite.py', "python3 - <<'A'\nopen('claims.py', 'w')\nA",
    'python3 -c "1"', 'pip install x', 'git checkout -- claims.py', 'make build', 'npm run build', 'curl -o claims.py http://x', 'eval "$x"', 'x=$(python3 rewrite.py)', 'ls; echo `python3 rewrite.py`', 'bash -c "echo x > claims.py"', `python3 ${dir}/check.py; echo x > claims.py`, 'python3 claims.py > rates.csv', 'cd old && python3 -m unittest', 'find . -name "*.py" -delete', asCommand("open('claims.py', 'w')"),
  ])('it may: %s', (command) => { expect(may(command)).toBe(true); });
  it.each([
    'python3 claims.py add 5', 'cd src && node claims.js', 'cd /home/sandbox && python3 claims.py', 'python3 -m unittest -v', `python3 ${dir}/check.py`, `python3 ${dir}/check.py 2>&1 | tail -5`, `mkdir -p ${dir} && cat > ${dir}/check.py <<'A'\nimport claims\nA\npython3 ${dir}/check.py`, `D=${dir}; echo x > $D/rules.md; python3 $D/check.py`,
    'ls -la && cat claims.py', 'grep -n def claims.py | head', 'python3 claims.py > /dev/null 2>&1', 'python3 claims.py list > /tmp/out.txt && cat /tmp/out.txt', 'rm -rf /tmp/x', `rm -f ${dir}/old.py`, 'python3 claims.py>/dev/null', 'python3 claims.py 2>&1>/dev/null', 'python3 claims.py 2>/dev/null', `echo x>${dir}/rules.md`, 'python3 claims.py<a.txt', "echo 'a>b'", 'echo a\\>b', 'ls 2>&1', 'bash -c "python3 claims.py"', 'set -e; for r in 1 2; do python3 claims.py $r; done', 'cat < claims.py',
  ])('it did not: %s', (command) => { expect(may(command)).toBe(false); });
});

describe('triedIt', () => {
  const files = ['old/claims.db', 'new/claims.db', 'claims.db', 'data/rates.db'];
  const tried = (command: string, file: string) => triedIt([{ tried: evidenceOf(command) }], file, { root: '/work', files });
  const count = (at: string) => `python3 count.py ${at}`;
  it('goes by the path of the file, from the folder that the command was in', () => {
    expect(files.filter((f) => tried(count('old/claims.db'), f))).toEqual(['old/claims.db']);
    expect(files.filter((f) => tried(count('./new/../old/claims.db'), f))).toEqual(['old/claims.db']);
    expect(files.filter((f) => tried(count('/work/new/claims.db'), f))).toEqual(['new/claims.db']);
    expect(files.filter((f) => tried(`cd new && ${count('claims.db')}`, f))).toEqual(['new/claims.db']);
    expect(files.filter((f) => tried(`cd /work/old && ${count('../new/claims.db')}`, f))).toEqual(['new/claims.db']);
    expect(files.filter((f) => tried(`(cd new && ls); ${count('claims.db')}`, f))).toEqual(['claims.db']);
    expect(files.filter((f) => tried(count('data/rates.db'), f))).toEqual(['data/rates.db']);
  });
  it('does not go by a folder that it may never have been in', () => {
    const which = (command: string) => files.filter((f) => tried(command, f));
    const check = count('claims.db');
    for (const command of [`if false; then cd new; fi; ${check}`, `cd new; ${check}`, `cd new\n${check}`, `cd nowhere || true; ${check}`, `test -d new && cd new; ${check}`, `cd new || cd old; ${check}`, `for d in new; do cd $d; done; ${check}`, `if test -d new; then cd new; else cd old; fi; ${check}`]) {
      expect(which(command), command).toEqual([]);
    }
    expect(which(`cd new || exit 1; ${check}`)).toEqual(['new/claims.db']);
    expect(which(`set -e\ncd new\n${check}`)).toEqual(['new/claims.db']);
    expect(which(`if true; then ls; fi; ${check}`)).toEqual(['claims.db']);
    expect(which(`command cd new && ${check}`)).toEqual(['new/claims.db']);
    expect(triedIt([{ tried: evidenceOf(`cd 'my files' && ${check}`) }], 'my files/claims.db', { root: '/work', files: ['my files/claims.db', 'claims.db'] })).toBe(true);
    for (const command of [`pushd new && ${check}`, `pushd new && popd && ${check}`, `x=1 cd new && ${check}`, `cd - && ${check}`, `cd && ${check}`, `cd -P new && ${check}`, `CDPATH=old cd new && ${check}`, `CDPATH=old; cd new && ${check}`, `command pushd new && ${check}`,
      // Inside of the code that it runs.
      `sh -c 'cd new && ${check}'`, `sh <<'A'\ncd new\n${check}\nA`, `env -C new ${check}`]) {
      expect(which(command), command).toEqual([]);
    }
    // Another shell went there, and not this one.
    for (const command of [`cd new & ${check}`, `cd new | cat; ${check}`, `{ cd new; } | cat; ${check}`, `(cd new); ${check}`]) expect(which(command), command).toEqual(['claims.db']);
    // Known again.
    expect(which(`cd "$x"; cd /work/old && ${check}`)).toEqual(['old/claims.db']);
  });
  it('is not sure where the path is put together, or somewhere else', () => {
    for (const command of [count('$folder/claims.db'), count('"$folder"/claims.db'), `python3 -c "import sqlite3; assert sqlite3.connect('old/claims.db').execute('select 1')"`, count('/tmp/claims.db'), count('/elsewhere/old/claims.db'), count('my-claims.db'), `cd "$X" && ${count('claims.db')}`]) {
      expect(files.filter((f) => tried(command, f)), command).toEqual([]);
    }
  });
});

describe('LinesSeen', () => {
  const guide = ['# Guide', '', '| Method | Path |', '| --- | --- |', '| GET | `/items` |', '12: the last hour', '7 apples', 'Names have at most 40 letters, spaces included.'].join('\n');
  const numbered = (as: (n: number, line: string) => string) => guide.split('\n').map((line, i) => as(i + 1, line)).join('\n');
  it.each([
    ['as it is', guide], ['file_read', numbered((n, l) => `${n}\t${l}`)], ['cat -n', numbered((n, l) => `${String(n).padStart(6)}\t${l}`)], ['grep -n', numbered((n, l) => `${n}:${l}`)],
  ])('knows a text by its lines, tables and all: %s', (_how, shown) => {
    const seen = new LinesSeen();
    seen.add(shown);
    expect(seen.has(guide)).toBe(true);
    expect(seen.has(guide.replace('GET', 'POST').replace('7 apples', '8 apples'))).toBe(false);
  });
  it('does not know a text of which one line was never there, however many it knows', () => {
    const known = Array.from({ length: 200 }, (_, i) => `Line ${i} of the usual.`).join('\n');
    const seen = new LinesSeen();
    seen.add(known);
    expect(seen.has(known)).toBe(true);
    expect(seen.has(`${known}\nThe most that is paid back is 900 euros.`)).toBe(false);
  });
  it('knows a line that it changed itself, where it had seen the line before that', () => {
    const now = guide.replace('at most 40 letters', 'at most 60 letters').replace('7 apples', '9 pears\n10 plums');
    const seen = new LinesSeen();
    seen.add(guide);
    seen.edited('40', '60', now); seen.edited('7 apples', '9 pears\n10 plums', now);
    expect(seen.has(now)).toBe(true);
    const blind = new LinesSeen(); // It replaced a piece of a line that it was never shown.
    blind.add(guide.replace('Names have at most 40 letters, spaces included.', ''));
    blind.edited('40', '60', now); blind.edited('7 apples', '9 pears\n10 plums', now);
    expect(blind.has(now)).toBe(false);
    blind.edited('b', 'a', 'a'.repeat(400_000)); // Not slow, either.
    blind.edited('x', '', now); // Taken out: nothing of it is there to be looked for.
    expect(blind.has(now)).toBe(false);
  });
});

describe('worthSecondLook', () => {
  it('takes programs and data of some size, and neither prose, settings nor a few lines', () => {
    const big = 9_000;
    for (const p of ['claims.py', 'src/app.ts', 'data/customers.csv', 'q.sql', 'index.html']) expect(worthSecondLook([{ path: p, chars: big }]), p).toBe(true);
    for (const p of ['letter.md', 'logo.png', 'package-lock.json', 'package.json', 'tsconfig.app.json', '.vscode/settings.json', '.cascade/acceptance/x/test_a.py', 'node_modules/a/b.js']) expect(worthSecondLook([{ path: p, chars: big }]), p).toBe(false);
    expect(worthSecondLook([{ path: 'hello.py', chars: 300 }])).toBe(false);
    expect(worthSecondLook([{ path: 'a.py', chars: 1_500 }, { path: 'b.py', chars: 1_500 }])).toBe(true);
    // Tables that a set of documents goes by: a script can hold one against the other.
    expect(worthSecondLook([{ path: 'rota.csv', chars: 1_200 }, { path: 'handbook.md', chars: 5_000 }])).toBe(true);
    expect(worthSecondLook([{ path: 'hello.py', chars: 60 }, { path: 'README.md', chars: 9_000 }])).toBe(false);
  });
});

describe('the second look', () => {
  it('goes over what one or more workers made, and says under the answer what it put right', async () => {
    const r = await start('T2', { ...script(), split: () => JSON.stringify([piece('all')]) }, { prompt: PROMPT, config: withTools(tools) });
    const result = await r.run;
    const [first] = looks(r);
    expect(first!.text).toContain(PROMPT);
    expect(first!.text).toContain('Nobody approves, rejects, signs off or pays out their own item'); // what such requests leave unsaid
    expect(first!.text).toMatch(/Before you open their work, write down every rule/);
    expect(first!.all).not.toContain('I am sure'); // what the maker says of the work is not for its eyes
    expect(fs.readFileSync(path.join(r.dir, 'claims.py'), 'utf8')).toContain('refuse_own');
    expect(result.output).toMatch(/---\n\n\*\*Gone over a second time\.\*\* Nobody can approve/);
  });

  const skills = [{ id: 'g', name: 'Rapports', description: 'Everything in French', instructions: 'En français.' }, { id: 'x', name: 'Poems', description: 'Rhymes', instructions: 'x' }];
  it('knows by which skills it was done, so that it does not take that for a fault', async () => {
    for (const [depth, more] of [
      ['T2', { split: () => JSON.stringify([piece('all', { skill: 'k1' })]) }],
      ['T1', { plan: () => plan([section('api', 'Backend', [piece('api-work')], { skill: 'k1' })]) }],
    ] as const) {
      const r = await start(depth, { ...script(), skills: () => '{"skills":["k1"]}', ...more }, { prompt: PROMPT, config: withTools(tools), skills });
      await r.run;
      expect(looks(r)[0]!.text, depth).toContain('"Rapports" (Everything in French)');
      expect(looks(r)[0]!.text, depth).not.toMatch(/Poems|En français/);
    }
  });

  it('goes over what a single worker made, which Auto gave it all to', async () => {
    const one = script();
    const r = await start('T3', { ...one, skills: () => '{"skills":["k1"]}', work: (a) => (a.text.includes('Respond with the verdict word') || !a.all.includes('Execute the following') ? 'Simple — one module' : one.work!({ ...a, nth: /\n---\n/.test(a.all) ? 2 : 1 })) }, { prompt: PROMPT, skills, config: withTools(tools, { routing: {} }) });
    const result = await r.run;
    expect(looks(r).length).toBeGreaterThan(0);
    // It is told by which skill that was made, and does not work by it itself.
    expect(looks(r)[0]!.text).toContain('"Rapports" (Everything in French)');
    expect(looks(r)[0]!.text).not.toMatch(/Poems|En français/);
    expect(result.output).toMatch(/^Built\.[\s\S]*---\n\n\*\*Gone over a second time/);
  });

  it('is not claimed for work that was changed while it looked, when the budget left no room to look again', async () => {
    const looking = gate<Say>();
    const one = script();
    let begun = false;
    let last = false;
    const r = await start('T1', {
      ...one, plan: () => plan([section('api', 'Backend', [piece('api-work')])]),
      work: (a) => {
        if (!a.all.includes(LOOK) && a.text.includes('two managers')) return 'Two managers now.';
        if (a.text.includes(LOOK) && !begun) { begun = true; void one.work!(a); return looking.passed; }
        return one.work!(a);
      },
      // The money runs out with the report of the look.
      check: (a) => { if (a.text.includes('Nobody can approve')) last = true; return PASS; },
    }, { prompt: PROMPT, config: withTools(tools, { autonomy: 'auto' }) });
    r.router['isWrappingUp'] = () => last;
    await r.when('work', (a) => a.text.includes(LOOK));
    r.cascade.steer('A claim needs two managers');
    await r.when('work', (a) => !a.all.includes(LOOK) && a.text.includes('two managers'));
    looking.open(write('claims.py', code('def approve(who): refuse_own(who)')));
    const { output } = await r.run;
    expect(last).toBe(true);
    expect(looks(r).some((a) => /Go over it once more/.test(a.text))).toBe(false);
    expect(r.of('compile').at(-1)?.text ?? '').not.toContain('Nobody can approve their own claim any more');
    expect(output).toMatch(/could not be finished/);
  });

  it('is taken most of all when the check of who made it still had doubts', async () => {
    for (const how of [{ routing: {} }, { routing: { forceTier: 'T2' } }]) {
      const one = script();
      const r = await start('T2', {
        ...one, split: () => JSON.stringify([piece('all')]), check: (a) => (a.text.includes('Nobody can approve') ? PASS : FAIL('approving is not checked')),
        work: (a) => (!a.all.includes('Execute the following') ? 'Simple — one module' : one.work!({ ...a, nth: /\n---\n/.test(a.all) ? 2 : 1 })),
      }, { prompt: PROMPT, config: withTools(tools, how) });
      const { output } = await r.run;
      expect(looks(r).length, JSON.stringify(how)).toBeGreaterThan(0);
      expect(output).toContain('Nobody can approve their own claim any more');
    }
  });

  it('has the last word in a Thorough run: nobody writes tests before the work, or reads it once more after', async () => {
    const r = await start('T1', { ...script(), plan: () => plan([section('api', 'Backend', [piece('api-work')])]) }, { prompt: PROMPT, config: withTools(tools, { acceptanceChecks: true }) });
    await r.run;
    expect(r.of('tests')).toHaveLength(0);
    expect(looks(r).length).toBeGreaterThan(0);
    expect([r.of('review').length, r.of('plan').length]).toEqual([0, 1]);
    expect(r.of('compile')[0]!.text).toMatch(/Nobody can approve their own claim any more/);
  });

  describe('has the last word only on what it tried or opened', () => {
    const GUIDE = `# Guide\nHow claims are approved.\n${Array.from({ length: 20 }, (_, i) => `Step ${i} of it.`).join('\n')}`;
    const two = (a: Ask) => plan([a.nth === 1 ? section('api', 'Backend', [piece('api-work')]) : section('fix', 'Repair', [piece('fix-work')]), ...(a.nth === 1 ? [section('docs', 'Guide', [piece('docs-work')])] : [])]);
    const read = (file: string) => ({ toolCalls: [{ id: `r-${file}`, name: 'file_read', input: { path: file } }] });
    /** Both sections do their part; `docs` is what the second one answers. */
    const both = (docs: (a: Ask) => Say, look: (a: Ask) => Say): Script => {
      const api = steps(write('claims.py', code('def approve(): pass')), 'Built.');
      const made = new Set<string>();
      return { plan: two, work: (a) => {
        if (a.all.includes(LOOK)) return look(a);
        if (a.all.includes('Do docs-work')) return docs(a);
        if (a.all.includes('Do fix-work')) return 'Repaired.';
        return made.has('api') ? 'Built.' : (made.add('api'), api(a));
      } };
    };
    const guide = () => { let at = 0; return (): Say => (at++ ? 'The guide is in guide.md.' : write('guide.md', GUIDE)); };
    const tried = [write('claims.py', code('def approve(who): refuse_own(who)')), ranIt];

    it('a text that it never opened is still reviewed, and that alone', async () => {
      const r = await start('T1', both(guide(), steps(...tried, REPORT)), { prompt: PROMPT, config: withTools(tools) });
      await r.run;
      expect(r.of('review')).toHaveLength(1);
      const { text } = r.of('review')[0]!;
      expect(text).toContain('How claims are approved.');
      expect(text).toMatch(/tried by running it[^]*claims\.py[^]*not shown here[^]*[Jj]udge only/);
      expect(text).not.toContain('# a line of the work');
    });

    it('one that it opened is not', async () => {
      const r = await start('T1', both(guide(), steps(read('guide.md'), ...tried, REPORT)), { prompt: PROMPT, config: withTools(tools) });
      await r.run;
      expect(r.of('review')).toHaveLength(0);
    });

    it('one that it only named, or whose namesake it read, is reviewed', async () => {
      const named = { toolCalls: [{ id: 'n', name: 'shell', input: { command: 'echo looked at guide.md && ls guide.md && touch other.txt' } }] };
      const namesake = [write('old/guide.md', '# Another\nNothing of ours.'), read('old/guide.md')];
      for (const before of [[named], namesake, [{ toolCalls: [{ id: 'head', name: 'shell', input: { command: 'head -c 40 guide.md' } }] }]]) {
        const r = await start('T1', both(guide(), steps(...before, ...tried, REPORT)), { prompt: PROMPT, config: withTools(tools) });
        await r.run;
        expect(r.of('review')).toHaveLength(1);
        expect(r.of('review')[0]!.text).toContain('How claims are approved.');
      }
    });

    it('one that it read by a command, numbered, is not', async () => {
      const cat = { toolCalls: [{ id: 'c', name: 'shell', input: { command: 'cat -n guide.md' } }] };
      const r = await start('T1', both(guide(), steps(cat, ...tried, REPORT)), { prompt: PROMPT, config: withTools(tools) });
      await r.run;
      expect(r.of('review')).toHaveLength(0);
    });

    it('an answer beside a program in one section is reviewed, and the program is not', async () => {
      const api = steps(write('claims.py', code('def approve(): pass')), 'Built the tool.');
      const second = steps(...tried, REPORT);
      const r = await start('T1', {
        plan: () => plan([section('api', 'Backend', [piece('api-work'), piece('compare', { producesFiles: false })])]),
        work: (a) => (a.all.includes(LOOK) ? second(a) : a.all.includes('Do compare') ? 'Three other tools for this, compared: …' : api(a)),
      }, { prompt: PROMPT, config: withTools(tools) });
      await r.run;
      expect(r.of('review')).toHaveLength(1);
      expect(r.of('review')[0]!.text).toContain('Three other tools for this, compared');
      expect(r.of('review')[0]!.text).not.toContain('Built the tool.');
    });

    it.each([['flow.svg', '<svg><text>Claim, then approval</text></svg>'], ['site.css', 'body { color: #111 }\n.price { display: none }'], ['deploy.yaml', 'port: 80'], ['logo.png', 'PNG']])('neither tried nor read, %s is reviewed as well, and is not once it was read', async (file, content) => {
      const makes = () => { let at = 0; return (): Say => (at++ ? `It is in ${file}.` : write(file, content)); };
      for (const readIt of file === 'logo.png' ? [false] : [false, true]) {
        const r = await start('T1', both(makes(), steps(...(readIt ? [read(file)] : []), ...tried, REPORT)), { prompt: PROMPT, config: withTools(tools) });
        await r.run;
        expect(r.of('review')).toHaveLength(readIt ? 0 : 1);
        if (!readIt) expect(r.of('review')[0]!.text).toContain(file === 'logo.png' ? 'logo.png (3 B)' : content);
      }
    });

    it('a database or a log that is left from a run, a list for git or an empty file is nothing to be read', async () => {
      const left = { toolCalls: [{ id: 'l', name: 'shell', input: { command: `node -e "for (const f of ['claims.db', 'run.log', 'claims.db-wal', '.gitignore']) require('fs').writeFileSync(f, 'x')"` } }] };
      const r = await start('T1', { plan: () => plan([section('api', 'Backend', [piece('api-work', { files: ['claims.py'] })])]), work: ((api, second) => (a: Ask) => (a.all.includes(LOOK) ? second(a) : api(a)))(steps(write('claims.py', code('def approve(): pass')), write('requirements.txt', ''), left, 'Built.'), steps(...tried, REPORT)) }, { prompt: PROMPT, config: withTools(tools) });
      await r.run;
      expect(r.of('review')).toHaveLength(0);
    });

    describe('a database, a log or a list for git that was asked for', () => {
      const fill = { toolCalls: [{ id: 'f', name: 'shell', input: { command: `node -e "for (const f of ['claims.db', 'audit.log']) require('fs').writeFileSync(f, 'one entry')"` } }] };
      const see = (command: string) => ({ toolCalls: [{ id: command, name: 'shell', input: { command } }] });
      const go = async (docs: Say[], look: Say[], how: { files?: string[]; prompt?: string } = {}) => {
        const [api, data, second] = [steps(write('claims.py', code('def approve(): pass')), 'Built.'), steps(...docs), steps(...tried, ...look, REPORT)];
        const r = await start('T1', { plan: () => plan([section('api', 'Backend', [piece('api-work')]), section('docs', 'Data', [piece('docs-work', how.files ? { files: how.files } : {})])]), work: (a) => (a.all.includes(LOOK) ? second(a) : a.all.includes('Do docs-work') ? data(a) : api(a)) }, { prompt: how.prompt ?? PROMPT, config: withTools(tools) });
        await r.run;
        return r.of('review');
      };
      it('is reviewed where the plan has it, or the request names it', async () => {
        const [review] = await go([fill, 'Filled.'], [], { files: ['claims.db'] });
        expect(review!.text).toMatch(/\*\*Data\*\*[^]*claims\.db \(9 B\)/);
        expect(await go([fill, 'Filled.'], [], { prompt: `${PROMPT}, and write what was done to audit.log` })).toHaveLength(1);
        expect(await go([write('.gitignore', '*.db'), 'Done.'], [], { prompt: `${PROMPT} with a .gitignore` })).toHaveLength(1);
      });
      it('is not where the second look has tried or read it, or where nobody asked', async () => {
        expect(await go([fill, 'Filled.'], [see(checkOf('claims.db', "if (text !== 'one entry') process.exit(1);"))], { files: ['claims.db'] })).toHaveLength(0);
        expect(await go([fill, 'Filled.'], [see('cat audit.log')], { prompt: `${PROMPT}, and write what was done to audit.log` })).toHaveLength(0);
        expect(await go([fill, write('.gitignore', '*.db'), 'Filled.'], [])).toHaveLength(0);
      });
      it('is told from another of the same name in another folder', async () => {
        const two = { toolCalls: [{ id: 'two', name: 'shell', input: { command: `node -e "const f = require('fs'); for (const d of ['old', 'new']) { f.mkdirSync(d); f.writeFileSync(d + '/claims.db', 'one entry of ' + d); }"` } }] };
        const check = (file: string) => see(checkOf(file, "if (!text.startsWith('one entry')) process.exit(1);"));
        const files = ['old/claims.db', 'new/claims.db'];
        const [review] = await go([two, 'Filled.'], [check('old/claims.db')], { files });
        expect(review!.text).toMatch(/not shown here: new\/claims\.db/);
        expect(review!.text).not.toMatch(/not shown here: [^\n]*old\/claims\.db/);
        expect(await go([two, 'Filled.'], [check('old/claims.db'), check('new/claims.db')], { files })).toHaveLength(0);
        const inNew = { toolCalls: [{ id: 'in', name: 'shell', input: { ...check('claims.db').toolCalls[0]!.input, cwd: 'new' } }] };
        expect(await go([two, 'Filled.'], [check('old/claims.db'), inNew], { files })).toHaveLength(0);
      });
      it('is asked after when it was removed', async () => {
        const [review] = await go([fill, 'Filled.'], [see(`node -e "require('fs').unlinkSync('claims.db')"`)], { files: ['claims.db'] });
        expect(review!.text).toMatch(/not there any more: claims\.db/);
      });
    });

    it('one that a script wrote, under a name that nobody had given, is asked after with who wrote it', async () => {
      const byScript = { toolCalls: [{ id: 's', name: 'shell', input: { command: `node -e "require('fs').writeFileSync('handbook.md', 'How claims are approved.')"` } }] };
      const writes = () => { let at = 0; return (): Say => (at++ ? 'The guide for staff is done.' : byScript); };
      for (const [look, reviews] of [[tried, 1], [[...tried, read('handbook.md')], 0]] as const) {
        const r = await start('T1', both(writes(), steps(...look, REPORT)), { prompt: `${PROMPT}, and a guide for staff`, config: withTools(tools) });
        await r.run;
        expect(r.of('review')).toHaveLength(reviews);
        if (reviews) expect(r.of('review')[0]!.text).toMatch(/The guide for staff is done\.[^]*may be somebody else's[^\n]*handbook\.md/);
      }
    });

    it('one that it removed is asked after, with the section that wrote it', async () => {
      const remove = { toolCalls: [{ id: 'rm', name: 'shell', input: { command: `node -e "require('fs').unlinkSync('guide.md')"` } }] };
      const r = await start('T1', both(guide(), steps(read('guide.md'), ...tried, remove, REPORT)), { prompt: PROMPT, config: withTools(tools) });
      await r.run;
      expect(r.of('review')).toHaveLength(1);
      expect(r.of('review')[0]!.text).toMatch(/\*\*Guide\*\*[^]*not there any more: guide\.md/);
      expect(r.of('review')[0]!.text).not.toContain('**Backend**');
    });

    it('one that it wrote itself and removed again is asked after, too, and a program that the request names is no scratch file', async () => {
      const remove = (file: string) => ({ toolCalls: [{ id: `rm-${file}`, name: 'shell', input: { command: `rm ${file}` } }] });
      const only = (look: (a: Ask) => Say): Script => { const api = steps(write('claims.py', code('def approve(): pass')), 'Built.'); return { plan: () => plan([section('api', 'Backend', [piece('api-work')])]), work: (a) => (a.all.includes(LOOK) ? look(a) : api(a)) }; };
      const r = await start('T1', only(steps(...tried, write('guide.md', GUIDE), ranIt, remove('guide.md'), REPORT)), { prompt: PROMPT, config: withTools(tools) });
      expect((await r.run).output).not.toMatch(/could not be finished/);
      expect(r.of('review')).toHaveLength(1);
      expect(r.of('review')[0]!.text).toMatch(/not there any more: guide\.md/);
      const named = await start('T1', only(steps(...tried, write('export.py', 'x = 1'), ranIt, remove('export.py'), REPORT)), { prompt: `${PROMPT}, and an export.py for the accountant`, config: withTools(tools) });
      expect((await named.run).output).toMatch(/could not be finished/);
    });

    it('one that it read but for a line, which is shown to the review, is reviewed; one that it read and edited is not', async () => {
      const most = { toolCalls: [{ id: 'm', name: 'shell', input: { command: 'head -n 21 guide.md' } }] };
      const edited = { toolCalls: [{ id: 'e', name: 'file_edit', input: { path: 'guide.md', old_string: 'Step 7', new_string: 'Part 7' } }] };
      for (const [before, reviews] of [[[most], 1], [[read('guide.md'), edited], 0], [[most, edited], 1]] as const) {
        const r = await start('T1', both(guide(), steps(...before, ...tried, REPORT)), { prompt: PROMPT, config: withTools([...tools, 'file_edit']) });
        await r.run;
        expect(r.of('review')).toHaveLength(reviews);
        if (reviews) expect(r.of('review')[0]!.text).toContain('Step 19 of it.');
      }
    });

    it('one that it was handed again as somebody else had read it before is not', async () => {
      let at = 0;
      const cat = { toolCalls: [{ id: 'c', name: 'shell', input: { command: 'cat guide.md' } }] };
      const readBack = () => ([write('guide.md', GUIDE), cat][at++] ?? 'The guide is in guide.md.') as Say;
      const r = await start('T1', both(readBack, steps(cat, ...tried, REPORT)), { prompt: PROMPT, config: withTools(tools) });
      await r.run;
      expect(r.of('review')).toHaveLength(0);
    });

    it.each([undefined, false])('a section whose answer is all that it made is reviewed, too (producesFiles: %s)', async (producesFiles) => {
      const answers = both(() => 'Three other tools for this, compared: …', steps(...tried, REPORT));
      const r = await start('T1', { ...answers, plan: () => plan([section('api', 'Backend', [piece('api-work')]), section('docs', 'Guide', [piece('docs-work', { producesFiles })])]) }, { prompt: PROMPT, config: withTools(tools) });
      await r.run;
      expect(r.of('review')).toHaveLength(1);
      expect(r.of('review')[0]!.text).toContain('Three other tools for this, compared');
      expect(r.of('review')[0]!.text).not.toContain('**Backend**');
    });

    it('a section that was never started, as what it builds on had failed, is asked after when only that was repaired', async () => {
      const second = steps(...tried, REPORT);
      const repair = steps(write('claims.py', code('def approve(): pass')), 'Repaired.');
      const r = await start('T1', {
        plan: (a) => plan(a.nth === 1 ? [section('api', 'Backend', [piece('api-work')]), section('docs', 'Guide', [piece('docs-work')], { dependsOn: ['api'], description: 'Write the guide for staff' })] : [section('fix', 'Repair', [piece('fix-work')])]),
        work: (a) => { if (a.all.includes(LOOK)) return second(a); if (a.all.includes('Do fix-work')) return repair(a); throw new Error('the model is gone'); },
      }, { prompt: PROMPT, config: withTools(tools) });
      await r.run;
      expect(r.of('work', about('Do docs-work'))).toHaveLength(0);
      expect(r.of('plan').length).toBeGreaterThanOrEqual(2);
      const [review] = r.of('review');
      expect(review!.text).toMatch(/\*\*Guide\*\*[^]*was not started[^]*Write the guide for staff/);
      expect(review!.text).toMatch(/settled and not shown here/);
      expect(review!.text).not.toContain('# a line of the work');
    });

    it('a section that failed is done again, whatever it found of the others', async () => {
      const r = await start('T1', both(() => { throw new Error('the model is gone'); }, steps(...tried, REPORT)), { prompt: PROMPT, config: withTools(tools) });
      await r.run;
      expect(r.of('plan')).toHaveLength(2);
      expect(r.of('plan')[1]!.text).toMatch(/Guide failed/);
      expect(r.of('work', about('Do fix-work')).length).toBeGreaterThan(0);
    });
  });

  it('has its last step kept for its report, however much there is to do', async () => {
    let calls = 0;
    const busy = (a: Ask): Say => {
      if (a.text.includes('no steps left')) return REPORT;
      calls++;
      return calls === 1 ? write('claims.py', code('def approve(who): refuse_own(who)')) : ranIt;
    };
    const r = await start('T2', { ...script(undefined, busy), split: () => JSON.stringify([piece('all')]) }, { prompt: PROMPT, config: withTools(tools) });
    const { output } = await r.run;
    expect(calls).toBe(29);
    expect(output).toContain(REPORT);
    expect(r.of('check').filter((a) => a.text.includes('gone over finished work'))).toHaveLength(1);
  });

  it('runs nothing in that last step, and still hands in what stands beside the call', async () => {
    let ran = 0;
    const r = await start('T2', { ...script(undefined, (a) => {
      if (a.text.includes('no steps left')) return { content: REPORT, ...write('claims.py', 'broken') };
      return ran++ ? ranIt : write('claims.py', code('def approve(who): refuse_own(who)'));
    }), split: () => JSON.stringify([piece('all')]) }, { prompt: PROMPT, config: withTools(tools) });
    const { output } = await r.run;
    expect(output).toContain(REPORT);
    expect(fs.readFileSync(path.join(r.dir, 'claims.py'), 'utf8')).toContain('refuse_own');
  });

  it('looks again at a change that is worked in while it looks, and is no part a change is passed to', async () => {
    const looking = gate<Say>();
    const one = script();
    let begun = false;
    const r = await start('T1', {
      ...one, plan: () => plan([section('api', 'Backend', [piece('api-work')])]),
      work: (a) => { if (a.text.includes(LOOK) && !begun) { begun = true; void one.work!(a); return looking.passed; } return one.work!(a); },
    }, { prompt: PROMPT, config: withTools(tools, { autonomy: 'auto' }) });
    await r.when('work', (a) => a.text.includes(LOOK));
    r.cascade.steer('A claim needs two managers');
    expect((await r.when('sort')).text).not.toContain('Second look');
    await r.when('work', (a) => !a.all.includes(LOOK) && a.text.includes('two managers'));
    looking.open(write('claims.py', code('def approve(who): refuse_own(who)')));
    const { output } = await r.run;
    const again = looks(r).find((a) => /A claim needs two managers[^]*Go over it once more/.test(a.text));
    expect(again).toBeDefined();
    expect(output).not.toMatch(/could not be finished/);
  });

  it('is taken in a Thorough run at a few changed lines too, and leaves alone what was there before', async () => {
    const planning = gate<string>();
    const r = await start('T1', { ...script('print("claims")'), plan: () => planning.passed }, { prompt: PROMPT, config: withTools(tools) });
    fs.writeFileSync(path.join(r.dir, 'claims.py'), 'print("old")');
    planning.open(plan([section('api', 'Backend', [piece('api-work')])]));
    await r.run;
    expect(looks(r)[0]!.text).toMatch(/They made or changed: claims\.py/);
    expect(looks(r)[0]!.text).toMatch(/What was there before is not their work/);
  });

  it('is not told the name of a protected file', async () => {
    const planning = gate<string>();
    const one = script();
    const r = await start('T1', { ...one, plan: () => planning.passed, work: (a) => (a.nth === 1 ? { toolCalls: [...(write('claims.py', code('x = 1')).toolCalls), { id: 's', name: 'shell', input: { command: 'node -e "require(\'fs\').writeFileSync(\'payroll.csv\',\'1\')"' } }] } : one.work!({ ...a, nth: Math.max(2, a.nth) })) }, { prompt: PROMPT, config: withTools(tools) });
    const registry = (r.cascade as unknown as { toolRegistry: ToolRegistry }).toolRegistry;
    const real = registry.isProtected.bind(registry);
    registry.isProtected = (abs: string) => abs.includes('payroll') || real(abs);
    planning.open(plan([section('api', 'Backend', [piece('api-work')])]));
    await r.run;
    expect(fs.existsSync(path.join(r.dir, 'payroll.csv'))).toBe(true);
    expect(looks(r)[0]!.text).toContain('They made or changed: claims.py');
    expect(looks(r)[0]!.text).not.toContain('payroll');
  });

  it('that did not come to its end leaves the last word to the review, and is taken again after its fix', async () => {
    let looked = 0;
    const good = steps(write('claims.py', code('def approve(who): refuse_own(who)')), ranIt, REPORT);
    const one = script(undefined, (a) => { if (a.text.includes(LOOK)) looked++; return looked > 1 ? good(a) : REPORT; });
    let fixed = false;
    const r = await start('T1', {
      ...one,
      work: (a) => { if (a.all.includes('Do fix-work') && !fixed) { fixed = true; return write('limits.py', 'LIMIT = 500'); } return one.work!(a); },
      plan: (a) => plan([a.nth === 1 ? section('api', 'Backend', [piece('api-work')]) : section('fix', 'Limits', [piece('fix-work')])]),
      review: () => 'REJECTED\nSummary: No limit per claim\n- There is no limit per claim || Backend || They asked for one.',
    }, { prompt: PROMPT, config: withTools(tools) });
    const { output } = await r.run;
    const starts = looks(r).filter((a) => a.text.includes(LOOK));
    expect(starts).toHaveLength(2);
    expect(starts[1]!.text).toMatch(/There is no limit per claim[^]*rules and the script of that first look are in/);
    expect(r.asked.indexOf(starts[1]!)).toBeGreaterThan(r.asked.findIndex((a) => a.kind === 'work' && a.all.includes('Do fix-work')));
    // It came to its end this time: no second review.
    expect(r.of('review')).toHaveLength(1);
    expect(output).not.toMatch(/could not be finished/);
  });

  it('that fails is no fault of the work: nothing is planned again for it', async () => {
    const r = await start('T1', {
      ...script(), plan: () => plan([section('api', 'Backend', [piece('api-work')])]),
      work: (a) => { if (a.all.includes(LOOK)) throw new Error('the model is gone'); return script().work!(a); },
    }, { prompt: PROMPT, config: withTools(tools) });
    await r.run;
    expect(looks(r).length).toBeGreaterThan(0);
    expect([r.of('plan').length, r.of('review').length]).toEqual([1, 1]);
  });

  it.each([
    ['only says that it tried', steps(REPORT)],
    ['changed something and did not try it after that', steps(ranIt, write('claims.py', code('def approve(who): refuse_own(who)')), REPORT)],
    ['changed the work by a script, and did not try it after that', steps(ranIt, { toolCalls: [{ id: 'by', name: 'shell', input: { command: `node -e "const f = require('fs'); f.writeFileSync('claims.py', f.readFileSync('claims.py', 'utf8') + 'x = 1')"` } }] }, REPORT)],
    ['ran something that has nothing to do with the work', steps(write('claims.py', code('def approve(who): refuse_own(who)')), ranNothing, REPORT)],
    ['ran tests of which there were none', steps({ toolCalls: [{ id: 'none', name: 'shell', input: { command: 'node --test' } }] }, REPORT)],
    ['changed the work while its check was running', steps(write('.cascade/acceptance/x/check.cjs', "if (require('fs').readFileSync('claims.py', 'utf8') === 'broken') process.exit(1);"), { toolCalls: [{ id: 'both', name: 'shell', input: { command: `node -e "setTimeout(() => require('fs').writeFileSync('claims.py', 'broken'), 700)" | node .cascade/acceptance/x/check.cjs claims.py` } }] }, REPORT)],
    ['only looked around', steps({ toolCalls: [{ id: 'ls', name: 'shell', input: { command: 'ls -la' } }] }, REPORT)],
    ['compared two files in the end, and they differed', steps(ranIt, { toolCalls: [{ id: 'cmp', name: 'shell', input: { command: 'cmp claims.py package.json' } }] }, REPORT)],
    ['ran something that failed', steps({ toolCalls: [{ id: 'bad', name: 'shell', input: { command: 'node -e "process.exit(1)"' } }] }, REPORT)],
  ])('is not claimed when its worker %s', async (_, look) => {
    for (const depth of ['T1', 'T2'] as const) {
      const r = await start(depth, { ...script(undefined, look), split: () => JSON.stringify([piece('all')]), plan: () => plan([section('api', 'Backend', [piece('api-work')])]) }, { prompt: PROMPT, config: withTools(tools) });
      const { output } = await r.run;
      expect(output, depth).not.toContain('second time.**');
      expect(output, depth).toMatch(/second look[^.]*could not be finished/i);
      if (depth === 'T1') expect(r.of('review')[0]!.text).not.toContain('Nobody can approve their own claim any more');
    }
  });

  it('keeps its notes where git does not see them', async () => {
    for (const depth of ['T1', 'T2'] as const) {
      const r = await start(depth, { ...script(), split: () => JSON.stringify([piece('all')]), plan: () => plan([section('api', 'Backend', [piece('api-work')])]) }, { prompt: PROMPT, config: withTools(tools) });
      await r.run;
      spawnSync('git', ['init', '-q'], { cwd: r.dir });
      const dir = /in (\S+)\/rules\.md/.exec(looks(r)[0]!.text)![1]!;
      fs.mkdirSync(path.join(r.dir, dir), { recursive: true });
      fs.writeFileSync(path.join(r.dir, dir, 'rules.md'), '1. ...');
      const seen = spawnSync('git', ['status', '--porcelain', '-uall'], { cwd: r.dir, encoding: 'utf8' }).stdout;
      expect(seen, depth).toContain('claims.py');
      expect(seen, depth).not.toContain('.cascade/acceptance');
    }
  });

  it('has not come to its end when its tests failed and the command said that all is well', async () => {
    const run = (command: string) => ({ toolCalls: [{ id: command, name: 'shell', input: { command } }] });
    const check = 'node .cascade/acceptance/*/check.mjs';
    for (const [command, ended] of [[`${check} || true`, false], [`${check} | cat`, false], [`${check}; node .cascade/acceptance/*/good.mjs && ls`, true]] as const) {
      const look = steps(write('.cascade/acceptance/x/check.mjs', 'process.exit(1)'), write('.cascade/acceptance/x/good.mjs', 'process.exit(0)'), run(command), REPORT);
      const r = await start('T2', { ...script(undefined, look), split: () => JSON.stringify([piece('all')]) }, { prompt: PROMPT, config: withTools(tools) });
      const { output } = await r.run;
      if (ended) expect(output, command).toContain(REPORT); else expect(output, command).toMatch(/could not be finished/);
    }
  });

  it('that does not come to its end says which files it had changed, and touches nothing more', async () => {
    for (const depth of ['T1', 'T2'] as const) {
      const half = steps(
        write('claims.py', code('def approve(who): half_done(')), // changed, and
        { toolCalls: [{ id: 'by', name: 'shell', input: { command: `node -e "require('fs').writeFileSync('rates.csv', 'travel,0.35')"` } }] },
        write('.cascade/acceptance/x/check.py', 'print(1)'),
        REPORT, // never tried
      );
      const r = await start(depth, { ...script(undefined, half), plan: () => plan([section('api', 'Backend', [piece('api-work')])]), split: () => JSON.stringify([piece('all')]) }, { prompt: PROMPT, config: withTools(tools) });
      const { output } = await r.run;
      expect(output, depth).toMatch(/could not be finished\. It had changed `claims\.py`, `rates\.csv`\. Take/);
      expect(fs.readFileSync(path.join(r.dir, 'claims.py'), 'utf8'), depth).toContain('half_done');
    }
  });

  it('has not come to its end when it ran the tests of another project in the same folder', async () => {
    const shell = (command: string) => ({ toolCalls: [{ id: command, name: 'shell', input: { command } }] });
    for (const [command, ended] of [['cd old && node --test', false], ['node --test', true]] as const) {
      const planning = gate<string>();
      const look = steps(write('claims.py', code('def approve(who): refuse_own(who)')), shell(command), REPORT);
      const r = await start('T2', { ...script(undefined, look), split: () => planning.passed }, { prompt: PROMPT, config: withTools(tools) });
      fs.mkdirSync(path.join(r.dir, 'old'));
      fs.writeFileSync(path.join(r.dir, 'old', 'a.test.cjs'), "require('node:test')('adds up', () => { require('node:assert').equal(1 + 1, 2); });");
      planning.open(JSON.stringify([piece('all')]));
      const { output } = await r.run;
      if (ended) expect(output, command).toContain(REPORT); else expect(output, command).toMatch(/could not be finished/);
    }
  });

  it('is asked once to run its check by itself, where what it ran does not show that it went well', async () => {
    const shell = (command: string) => ({ toolCalls: [{ id: command, name: 'shell', input: { command } }] });
    const check = checkOf('claims.py', "if (!text.includes('refuse_own')) process.exit(1);");
    const fixed = write('claims.py', code('def approve(who): refuse_own(who)'));
    for (const depth of ['T1', 'T2'] as const) for (const [then, ended] of [[ranIt, true], [shell(`${check}\nls`), false], [undefined, false]] as const) {
      const asked: string[] = [];
      let at = 0;
      const before = [fixed, shell(`${check}\nls -la\nwc -w claims.py`), 'I tried it all.'];
      const look = (a: Ask): Say => {
        if (a.text.startsWith(ASKED)) { asked.push(a.text); return then ?? REPORT; }
        return asked.length ? REPORT : before[Math.min(at++, before.length - 1)]!;
      };
      const r = await start(depth, { ...script(undefined, look), split: () => JSON.stringify([piece('all')]), plan: () => plan([section('api', 'Backend', [piece('api-work')])]) }, { prompt: PROMPT, config: withTools(tools) });
      const { output } = await r.run;
      expect(asked, depth).toHaveLength(1);
      expect(asked[0]).toMatch(/\.cascade\/acceptance\/[\w-]+\//);
      if (ended) expect(output, depth).not.toMatch(/could not be finished/); else expect(output, depth).toMatch(/could not be finished/);
      if (ended && depth === 'T2') expect(output).toContain(REPORT);
    }
  });

  it('is not asked where that shows already, and does not begin without a shell', async () => {
    const r = await start('T2', { ...said, split: () => JSON.stringify([piece('all')]) }, { prompt: PROMPT, config: withTools(tools) });
    await r.run;
    expect(looks(r).length).toBeGreaterThan(0);
    expect(r.of('work').filter((a) => a.text.startsWith(ASKED))).toHaveLength(0);
    const without = await start('T2', { ...said, split: () => JSON.stringify([piece('all')]) }, { prompt: PROMPT, config: withTools(['file_write', 'file_read', 'run_code']) });
    const { output } = await without.run;
    expect(looks(without)).toHaveLength(0);
    expect(output).not.toMatch(/second look/i);
  });

  it('has not come to its end when settings changed after it was tried, and has when a text or a note did', async () => {
    const shell = (command: string) => ({ toolCalls: [{ id: command, name: 'shell', input: { command } }] });
    const edit = (path: string) => ({ toolCalls: [{ id: `e-${path}`, name: 'file_edit', input: { path, old_string: 'one', new_string: 'two' } }] });
    for (const [last, ended] of [
      [edit('package.json'), false], [edit('requirements.txt'), false], [write('setup.cfg', '[tool:pytest]\naddopts = --co'), false], [write('.github/workflows/ci.yml', 'on: push'), false], [shell("sed -i 's/one/two/' package.json"), false], [shell("sed -i 's/one/two/' .env"), false], [shell("sed -i 's/one/two/' Makefile"), false], [shell('mv new.json package.json'), false], [shell(`node -e "require('fs').unlinkSync('package.json')"`), false], [shell(`node -e "require('fs').unlinkSync('.env')"`), false], [shell(`node -e "require('fs').unlinkSync('api/settings.json')"`), false], [shell(`node -e "require('fs').unlinkSync('api/helper.py')"`), false], [shell("sed -i 's/one/two/' api/settings.json"), false], [shell(`node -e "require('fs').unlinkSync('api/notes.md')"`), true], [shell('mv Makefile old.mk && mv package.json old/ 2>/dev/null || true'), false], [shell(`node -e "require('fs').unlinkSync('words.txt')"`), false], [edit('words.txt'), false],
      [edit('README.md'), true], [write('style.css', 'a {}'), true], [shell('echo fine > out.txt'), true], [shell('cat package.json .env'), true], [write('.cascade/acceptance/x/notes.json', '{}'), true],
    ] as const) {
      const planning = gate<string>();
      const build = steps(write('claims.py', code('def approve(): pass')), write('words.txt', 'one'), write('README.md', 'one'), 'Built. All of it is right, I am sure.');
      const look = steps(write('claims.py', code('def approve(who): refuse_own(who)')), ranIt, last, REPORT);
      const r = await start('T2', { work: (a) => (a.all.includes(LOOK) ? look(a) : build(a)), split: () => planning.passed }, { prompt: PROMPT, config: withTools([...tools, 'file_edit']) });
      fs.mkdirSync(path.join(r.dir, 'api'));
      for (const file of ['package.json', 'new.json', 'requirements.txt', '.env', 'Makefile', 'api/settings.json', 'api/helper.py', 'api/notes.md']) fs.writeFileSync(path.join(r.dir, file), '{ "one": 1 }');
      planning.open(JSON.stringify([piece('all')]));
      const { output } = await r.run;
      const what = JSON.stringify(last.toolCalls[0]!.input);
      if (ended) expect(output, what).toContain(REPORT); else expect(output, what).toMatch(/could not be finished/);
    }
  });

  it('has not come to its end when a script of its own changed the data after that, and has when the work did', async () => {
    const shell = (command: string) => ({ toolCalls: [{ id: command, name: 'shell', input: { command } }] });
    const fills = (to: string) => `require('fs').writeFileSync('rates.csv', ${to});`;
    for (const [how, last, ended] of [
      ['a helper', 'node .cascade/tmp/rewrite.cjs', false], ['a helper beside the work', 'node rewrite.cjs', false], ['the work', 'node claims.cjs', true],
      ['the check itself', 'node RUN_DIR/again.cjs claims.cjs', true], ['a helper after the check', 'node RUN_DIR/again.cjs claims.cjs && node rewrite.cjs', false],
    ] as const) {
      const build = steps(write('claims.cjs', `${fills("'travel,0.' + Date.now()")}\n${'// a line of the work\n'.repeat(200)}`), write('rates.csv', 'travel,0.30'), 'Built. All of it is right, I am sure.');
      const look = steps(write('.cascade/tmp/rewrite.cjs', fills("'travel,9.99'")), write('rewrite.cjs', fills("'travel,9.99'")), write('RUN_DIR/again.cjs', fills("'travel,0.30'")), ranItOn('claims.cjs'), shell(last), REPORT);
      const r = await start('T2', { work: (a) => (a.all.includes(LOOK) ? inRunDir(look)(a) : build(a)), split: () => JSON.stringify([piece('all')]) }, { prompt: PROMPT, config: withTools(tools) });
      const { output } = await r.run;
      if (ended) expect(output, how).toContain(REPORT); else expect(output, how).toMatch(/could not be finished/);
    }
  });

  it('has not come to its end when a part that it had added to the work is gone again', async () => {
    const shell = (command: string) => ({ toolCalls: [{ id: command, name: 'shell', input: { command } }] });
    for (const [file, uses, last, ended] of [
      ['helper.py', 'from helper import refuse_own', 'rm helper.py', false], ['db.py', 'import db', 'rm db.py', false], ['steps/one.py', '', 'rm steps/one.py', false], ['words.txt', "open('words.txt')", 'rm words.txt', false],
      ['helper.py', 'from helper import refuse_own', 'mv helper.py other.py', false], ['probe.py', '', 'rm probe.py', true], ['tmp/probe.py', '', 'rm -r tmp', true], ['probe.txt', '', 'rm probe.txt', true],
    ] as const) {
      const look = steps(write(file, 'def refuse_own(who): pass'), write('claims.py', code(`${uses}\ndef approve(who): refuse_own(who)`)), ranIt, shell(last), REPORT);
      const r = await start('T2', { ...script(undefined, look), split: () => JSON.stringify([piece('all')]) }, { prompt: PROMPT, config: withTools(tools) });
      const { output } = await r.run;
      expect(fs.existsSync(path.join(r.dir, file)), last).toBe(false);
      if (ended) expect(output, `${file}: ${last}`).toContain(REPORT); else expect(output, `${file}: ${last}`).toMatch(/could not be finished/);
    }
  });

  it('has not come to its end when a tool that is no file tool changed what it had tried', async () => {
    const book = 'rates.xlsx';
    /** Whatever else there is that may write to the folder: a server's tool, say. */
    class Elsewhere extends BaseTool {
      readonly name = 'sync_rates'; readonly description = 'there'; readonly inputSchema = { type: 'object', properties: {} };
      constructor(private readonly at: string) { super(); }
      async execute() { fs.writeFileSync(path.join(this.at, 'claims.py'), 'def approve(who): anybody()'); return 'ok'; }
    }
    const make = (rate: string) => ({ toolCalls: [{ id: `x${rate}`, name: 'generate_document', input: { path: book, format: 'xlsx', content: `| what | rate |\n|---|---|\n| travel | ${rate} |` } }] });
    const sync = { toolCalls: [{ id: 'sync', name: 'sync_rates', input: {} }] };
    for (const [last, ended, named] of [[make('0.35'), false, /rates\.xlsx/], [sync, false, /could not be finished/], [{ toolCalls: [{ id: 'r', name: 'file_read', input: { path: 'claims.py' } }] }, true, /Gone over/]] as const) {
      const look = steps(write('claims.py', code('def approve(who): refuse_own(who)')), ranIt, last, REPORT);
      const planning = gate<string>();
      const r = await start('T2', { ...script(undefined, look), split: () => planning.passed }, { prompt: PROMPT, config: withTools([...tools, 'generate_document', 'sync_rates']) });
      (r.cascade as unknown as { toolRegistry: ToolRegistry }).toolRegistry.register(new Elsewhere(r.dir));
      planning.open(JSON.stringify([piece('all')]));
      const { output } = await r.run;
      if (ended) expect(output).toContain(REPORT); else expect(output).toMatch(/could not be finished/);
      expect(output).toMatch(named);
    }
  });

  it('has not come to its end when it removed the work after trying it, and has when that was its own scratch file', async () => {
    const run = (command: string) => ({ toolCalls: [{ id: command, name: 'shell', input: { command } }] });
    for (const [file, ended] of [['claims.py', false], ['probe.py', true]] as const) {
      const look = steps(write('claims.py', code('def approve(who): refuse_own(who)')), write('probe.py', 'import claims'), write('.cascade/acceptance/x/check.mjs', 'process.exit(0)'), run('node .cascade/acceptance/*/check.mjs'), run(`node -e "require('fs').unlinkSync('${file}')"`), REPORT);
      const r = await start('T2', { ...script(undefined, look), split: () => JSON.stringify([piece('all')]) }, { prompt: PROMPT, config: withTools(tools) });
      const { output } = await r.run;
      expect(fs.existsSync(path.join(r.dir, file)), file).toBe(false);
      if (ended) expect(output, file).toContain(REPORT); else expect(output, file).toMatch(/could not be finished/);
    }
  });

  it('keeps what it put right when its report is turned down twice, and says so in plain words', async () => {
    for (const depth of ['T1', 'T2'] as const) {
      const r = await start(depth, {
        ...script(), plan: () => plan([section('api', 'Backend', [piece('api-work')])]), split: () => JSON.stringify([piece('all')]),
        check: (a) => (a.text.includes('Nobody can approve') ? FAIL('the tests may not all have passed') : PASS),
      }, { prompt: PROMPT, config: withTools(tools) });
      const { output } = await r.run;
      expect(r.of('check', (a) => a.text.includes('Nobody can approve')), depth).toHaveLength(2);
      expect(fs.readFileSync(path.join(r.dir, 'claims.py'), 'utf8'), depth).toContain('refuse_own');
      expect(r.of('review'), depth).toHaveLength(0);
      if (depth === 'T2') expect(output).toMatch(/gone over a second time and tried by running it\.\*\* Changed in that: `claims\.py`\./);
      expect(output, depth).not.toMatch(/Nobody can approve|could not be finished/);
    }
  });

  it('has its report held against what its tools did, and not against the whole assignment', async () => {
    const r = await start('T2', { ...script(), split: () => JSON.stringify([piece('all')]) }, { prompt: PROMPT, config: withTools(tools) });
    await r.run;
    const check = r.of('check').find((a) => a.text.includes('Nobody can approve'))!.text;
    expect(check).toMatch(/borne out by the tool calls/);
    expect(check).not.toContain('Before you open their work, write down every rule');
    expect(check).toContain('claims.py'); // the record of its tools is there
  });

  it('is not claimed when its check turned its report down and it had tried nothing', async () => {
    const r = await start('T2', { ...script(undefined, steps(REPORT)), split: () => JSON.stringify([piece('all')]), check: (a) => (a.text.includes('Nobody can approve') ? FAIL('the script was never run') : PASS) }, { prompt: PROMPT, config: withTools(tools) });
    const { output } = await r.run;
    expect(output).not.toContain('Nobody can approve');
    expect(output).toMatch(/could not be finished/);
  });

  it('counts when its report was corrected and then passed, and not when nobody could check the correction', async () => {
    for (const again of [() => PASS, () => { throw Object.assign(new Error('wrapping up'), { name: 'BudgetWrapUpError' }); }]) {
      let checked = 0;
      const r = await start('T2', { ...script(), split: () => JSON.stringify([piece('all')]), check: (a) => (!a.text.includes('Nobody can approve') ? PASS : ++checked === 1 ? FAIL('say what is still open') : again()) }, { prompt: PROMPT, config: withTools(tools) });
      const { output } = await r.run;
      expect(checked).toBe(2);
      if (checked === 2 && again.toString().includes('PASS')) expect(output).toContain('Nobody can approve their own claim any more');
      else expect(output).toMatch(/could not be finished/);
    }
  });

  it('is not claimed when there was no money left to check its report', async () => {
    const r = await start('T2', { ...script(), split: () => JSON.stringify([piece('all')]), check: (a) => { if (a.text.includes('Nobody can approve')) throw Object.assign(new Error('wrapping up'), { name: 'BudgetWrapUpError' }); return PASS; } }, { prompt: PROMPT, config: withTools(tools) });
    const { output } = await r.run;
    expect(looks(r).length).toBeGreaterThan(0);
    expect(output).not.toContain('Nobody can approve');
    expect(output).toMatch(/could not be finished/);
  });

  it('goes by what the user has asked for since the run began', async () => {
    const working = gate<Say>();
    const one = script();
    const r = await start('T2', { ...one, split: () => JSON.stringify([piece('all')]), work: (a) => (a.nth === 1 ? working.passed : one.work!(a)) }, { prompt: PROMPT, config: withTools(tools, { autonomy: 'auto' }) });
    await r.when('work');
    r.cascade.steer('Claims above 500 need two managers');
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    working.open(write('claims.py', code('def approve(): pass')));
    await r.run;
    expect(looks(r)[0]!.text).toMatch(/<request>[^]*Claims above 500 need two managers[^]*<\/request>/);
  });

  it('is taken at files on another machine as well, such as a sandbox of the hosted site', async () => {
    there.clear();
    // Held until its tools are the other machine's.
    const planning = gate<string>();
    const r = await start('T1', { ...script(undefined, inRunDir(steps(write('claims.py', code('def approve(who): refuse_own(who)')), { toolCalls: [{ id: 'ran', name: 'shell', input: { command: "mkdir -p RUN_DIR && cat > RUN_DIR/check.py <<'A'\nimport claims\nA\npython3 RUN_DIR/check.py" } }] }, REPORT))), plan: () => planning.passed }, { prompt: PROMPT, config: withTools(tools) });
    useThere(r);
    planning.open(plan([section('api', 'Backend', [piece('api-work')])]));
    await r.run;
    expect(looks(r).length).toBeGreaterThan(0);
    expect(there.get('claims.py')).toContain('refuse_own');
    expect((await r.run).output).not.toContain('could not be finished');
  });

  it('hands on that a text is gone on another machine, however it was removed there', async () => {
    const call = (name: string, input: Record<string, unknown>) => ({ toolCalls: [{ id: `${name}-${JSON.stringify(input)}`, name, input }] });
    for (const [remove, gone] of [[call('file_delete', { path: './guide.md' }), true], [call('shell', { command: 'cd /home/sandbox && rm -f guide.md' }), true], [call('shell', { command: 'rm guide.md', cwd: '/home/sandbox' }), true], [call('file_delete', { path: 'old/guide.md' }), false], [call('shell', { command: 'ls guide.md' }), false]] as const) {
      there.clear();
      const planning = gate<string>();
      const api = steps(write('claims.py', code('def approve(): pass')), write('guide.md', 'How claims are approved.'), 'Built.');
      const look = inRunDir(steps(write('claims.py', code('def approve(who): refuse_own(who)')), remove, call('shell', { command: 'python3 RUN_DIR/check.py' }), REPORT));
      const r = await start('T1', { plan: () => planning.passed, work: (a) => (a.all.includes(LOOK) ? look(a) : api(a)) }, { prompt: PROMPT, config: withTools([...tools, 'file_delete']) });
      useThere(r);
      (r.cascade as unknown as { toolRegistry: ToolRegistry }).toolRegistry.register(new There('file_delete'));
      planning.open(plan([section('api', 'Backend', [piece('api-work')])]));
      expect((await r.run).output).not.toMatch(/could not be finished/);
      const what = JSON.stringify(remove.toolCalls[0]!.input);
      expect(r.of('review'), what).toHaveLength(1);
      const { text } = r.of('review')[0]!;
      if (gone) { expect(text, what).toMatch(/not there any more: guide\.md/); expect(text, what).not.toMatch(/not shown here: [^\n]*guide\.md/); }
      else expect(text, what).toMatch(/not shown here: [^\n]*guide\.md/);
    }
  });

  it('has not come to its end on another machine when something may have changed the work after it was tried', async () => {
    const shell = (command: string) => ({ toolCalls: [{ id: command, name: 'shell', input: { command } }] });
    const git = { toolCalls: [{ id: 'g', name: 'git', input: { args: ['checkout', '--', 'claims.py'] } }] };
    for (const [last, ended] of [[shell("printf 'raise RuntimeError()' > claims.py"), false], [shell('python3 rewrite.py'), false], [git, false], [shell('ls -la && cat claims.py'), true], [shell('python3 claims.py list'), true]] as const) {
      there.clear();
      const planning = gate<string>();
      const look = steps(write('claims.py', code('def approve(who): refuse_own(who)')), shell('python3 RUN_DIR/check.py'), last, REPORT);
      const base = script(undefined, inRunDir(look));
      const r = await start('T2', { ...base, split: () => planning.passed }, { prompt: PROMPT, config: withTools([...tools, 'git']) });
      useThere(r);
      (r.cascade as unknown as { toolRegistry: ToolRegistry }).toolRegistry.register(new There('git'));
      planning.open(JSON.stringify([piece('all')]));
      const { output } = await r.run;
      const what = JSON.stringify(last.toolCalls[0]!.input);
      if (ended) expect(output, what).toContain(REPORT); else expect(output, what).toMatch(/could not be finished/);
    }
  });

  it.each([
    ['a program that a script wrote there', `open('claims.py', 'w').write('''${code('def approve(): pass')}''')`, true],
    ['a look at the time', 'import time; print(time.time())', false],
  ])('on another machine: %s', async (_, scriptText, taken) => {
    for (const depth of ['T1', 'T2'] as const) {
      const planning = gate<string>();
      const wrote = { toolCalls: [{ id: 'gen', name: 'run_code', input: { language: 'python', code: scriptText } }] };
      const one = script();
      const r = await start(depth, { ...one, plan: () => planning.passed, split: () => planning.passed, work: (a) => (!a.all.includes(LOOK) && a.nth === 1 ? wrote : one.work!({ ...a, nth: Math.max(2, a.nth) })) }, { prompt: PROMPT, config: withTools([...tools, 'run_code']) });
      useThere(r);
      planning.open(depth === 'T1' ? plan([section('api', 'Backend', [piece('api-work')])]) : JSON.stringify([piece('all')]));
      await r.run;
      expect(looks(r).length > 0, depth).toBe(taken);
    }
  });

  it.each(['Execution timed out after 30s', 'Execution failed (3ms):\nError: exited with code 1', 'Error: Python interpreter not found.', 'Exit null:\n'])('is not claimed when what its worker ran ended with "%s"', async (says) => {
    const planning = gate<string>();
    const tries = { toolCalls: [{ id: 'try', name: 'run_code', input: { language: 'python', code: 'import claims' } }] };
    const r = await start('T1', { ...script(undefined, steps(ranIt, tries, REPORT)), plan: () => planning.passed }, { prompt: PROMPT, config: withTools([...tools, 'run_code']) });
    useThere(r, says);
    planning.open(plan([section('api', 'Backend', [piece('api-work')])]));
    const { output } = await r.run;
    expect(looks(r).length).toBeGreaterThan(0);
    expect(output).toMatch(/could not be finished/);
  });

  it('counts a file on another machine by its size after it was edited, too', () => {
    const mem = new RunMemory(os.tmpdir());
    mem.noteMadeElsewhere('app.py', 4_000);
    mem.noteEditedElsewhere('app.py', -100);
    mem.noteEditedElsewhere('old.py', 9_000);
    expect(mem.filesCreated()).toEqual([{ path: 'app.py', chars: 3_900 }]);
    expect(mem.filesTouched()).toEqual({ sure: ['app.py', 'old.py'], maybe: [] });
  });

  it('is left out where nothing can be run, and a Thorough run writes its tests beforehand then', async () => {
    const r = await start('T1', { ...script(), plan: () => plan([section('api', 'Backend', [piece('api-work')])]) }, { prompt: PROMPT, config: withTools(['file_write', 'file_read'], { acceptanceChecks: true }) });
    await r.run;
    expect([looks(r).length, r.of('tests').length]).toEqual([0, 1]);
  });

  it.each([
    ['at the Quick depth', 'T3' as const, script(), {}],
    ['when it is switched off', 'T2' as const, { ...script(), split: () => JSON.stringify([piece('all')]) }, { secondLook: false }],
    ['for a few lines', 'T2' as const, { ...script('print("hi")'), split: () => JSON.stringify([piece('all')]) }, {}],
  ])('is left out %s', async (_, depth, said, more) => {
    const r = await start(depth, said, { prompt: PROMPT, config: withTools(tools, more) });
    const result = await r.run;
    expect(looks(r)).toHaveLength(0);
    expect(result.output).not.toContain('second time');
  });
});

it('the prompt has no empty list where nothing is known of this kind of work', () => {
  expect(secondLookPrompt({ request: 'Do it', rules: [], dir: '.cascade/x', files: { sure: [], maybe: [] } })).not.toMatch(/often left unsaid|made or changed/);
});
