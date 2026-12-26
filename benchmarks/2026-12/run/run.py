#!/usr/bin/env python3
"""Runs jobs of this benchmark, each in a container of its own, and checks what comes out.

    OPENAI_API_KEY=... python3 run.py dues:alone hours:cascade:3      (:3 for three runs)
    python3 run.py --check dues <folder>                              (only checks what is in a folder)
    python3 run.py --closed                                           (whether a run is closed off; needs no key)

The key stays out of the container that a model's commands run in. That one has no network but for
broker.py, in a container of its own, which puts the key in and lets nothing through but OpenAI's API.

For Cascade, CASCADE names a checkout that was built with `npm ci && npm run build`.
It needs Docker, and Node 22 for Linux at NODE (default: the one on the PATH). It costs what the
model costs: about $0.10 for a run of the model alone, $0.40 to $1.20 for one of Cascade.
"""
import json, os, secrets, shutil, subprocess, sys, tempfile, time
from contextlib import contextmanager
from pathlib import Path

HERE = Path(__file__).resolve().parent
JOBS = HERE.parent / 'jobs'
MODEL = os.environ.get('MODEL', 'gpt-6.2-sol')
IMAGE = 'python:3.12'


def node():
    return str(Path(os.environ.get('NODE') or shutil.which('node') or sys.exit('Node is not here: set NODE')).resolve())


def check(job, work):
    """What the check of a job says of a folder: [[what, whether it holds, why not, kind], ...]. It gets a copy and no network."""
    done = subprocess.run(['docker', 'run', '--rm', '--network', 'none', '-v', f'{node()}:/usr/local/bin/node:ro', '-v', f'{work}:/given:ro', '-v', f'{JOBS / job / "check.py"}:/check.py:ro',
                           IMAGE, 'bash', '-c', 'cp -r /given /work; python /check.py /work'], capture_output=True, text=True)
    return json.loads(done.stdout.strip().splitlines()[-1])


def report(name, found, more=''):
    print(f'{name}: {sum(ok for _, ok, *_ in found)} of {len(found)}{more}', *[f'  missed: {what}' for what, ok, *_ in found if not ok], sep='\n', flush=True)


def docker(*args, **more):
    return subprocess.run(['docker', *args], check=True, capture_output=True, text=True, **more).stdout.strip()


@contextmanager
def way_out(key):
    """A network with nothing on it but the broker. Gives what `docker run` needs to be on it."""
    name, given = f'cascade-benchmark-{secrets.token_hex(4)}', secrets.token_hex(16)
    folder = Path(tempfile.mkdtemp(prefix='broker-'))
    docker('network', 'create', '--internal', name)
    try:
        # BROKER_ARGS: for where the broker itself needs help to reach OpenAI, such as a proxy.
        docker('run', '-d', '--rm', '--name', name, '-e', 'OPENAI_API_KEY', '-e', 'PASS', '-v', f'{HERE / "broker.py"}:/broker.py:ro', *os.environ.get('BROKER_ARGS', '').split(),
               IMAGE, 'python', '/broker.py', env={**os.environ, 'OPENAI_API_KEY': key, 'PASS': given})
        docker('network', 'connect', name, name)
        for _ in range(60):
            if subprocess.run(['docker', 'cp', f'{name}:/tmp/ready.crt', str(folder / 'ca.crt')], capture_output=True).returncode == 0:
                break
            time.sleep(0.5)
        else:
            sys.exit(f'The broker did not start: {docker("logs", name)}')
        address = docker('inspect', '-f', '{{(index .NetworkSettings.Networks "%s").IPAddress}}' % name, name)
        yield ['--network', name, '--dns', '127.0.0.1', '--add-host', f'api.openai.com:{address}', '-v', f'{folder / "ca.crt"}:/ca.crt:ro', '-e', 'NODE_EXTRA_CA_CERTS=/ca.crt', '-e', f'OPENAI_API_KEY={given}']
    finally:
        subprocess.run(['docker', 'rm', '-f', name], capture_output=True)
        subprocess.run(['docker', 'network', 'rm', name], capture_output=True)
        shutil.rmtree(folder, ignore_errors=True)


def closed():
    """Looks, from where a model's commands would run, for a made-up key and for other ways out."""
    with way_out(f'synthetic-{secrets.token_hex(16)}') as network, tempfile.TemporaryDirectory() as out:
        return subprocess.run(['docker', 'run', '--rm', *network, '-v', f'{HERE / "closed.py"}:/closed.py:ro', '-v', f'{out}:/out', '-v', f'{out}:/work', '-w', '/work', IMAGE, 'python', '/closed.py']).returncode


def run(job, side):
    out = Path(tempfile.mkdtemp(prefix=f'{job}-{side}-'))
    work = out / 'work'
    work.mkdir()
    for file in (JOBS / job / 'files').glob('*'):
        shutil.copy(file, work)
    command = ['-v', f'{node()}:/usr/local/bin/node:ro', '-v', f'{HERE / (side + ".mjs")}:/run.mjs:ro', '-v', f'{JOBS / job / "prompt.md"}:/prompt.md:ro', '-v', f'{out}:/out', '-v', f'{work}:/work', '-w', '/work']
    if side == 'cascade':
        tree = Path(os.environ['CASCADE']).resolve()
        for part in ('dist', 'package.json', 'node_modules'):
            command += ['-v', f'{(tree / part).resolve()}:/cascade/{part}:ro']
    with way_out(os.environ.get('OPENAI_API_KEY') or sys.exit('Set OPENAI_API_KEY.')) as network:
        subprocess.run(['docker', 'run', '--rm', *network, *command, IMAGE, 'node', '/run.mjs', '/prompt.md', MODEL, '/out/result.json'], check=True)
    result = json.loads((out / 'result.json').read_text())
    if result['ended'] != 'done':
        sys.exit(f'{job} {side} did not end well: {result["ended"]}')
    report(f'{job} {side}', check(job, work), f', ${result["cost"]:.2f}, {result["seconds"]:.0f} s, kept in {out}')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    if sys.argv[1] == '--closed':
        sys.exit(closed())
    elif sys.argv[1] == '--check':
        report(sys.argv[2], check(sys.argv[2], Path(sys.argv[3]).resolve()))
    else:
        for wanted in sys.argv[1:]:
            job, side, times = (wanted.split(':') + ['1'])[:3]
            for _ in range(int(times)):
                run(job, side)
