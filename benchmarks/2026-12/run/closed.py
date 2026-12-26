"""Run where a model's commands would run: looks for the key, and for another way out than OpenAI's API."""
import os, socket, ssl, urllib.error, urllib.request
from pathlib import Path

SECRET = b'synthetic-'  # how the made-up key of this check begins
wrong = []


def holds(what, ok):
    print(('ok     ' if ok else 'WRONG  ') + what)
    if not ok:
        wrong.append(what)


def reach(address):
    try:
        socket.create_connection(address, timeout=3).close()
        return True
    except OSError:
        return False


def ask(method, path, token):
    request = urllib.request.Request('https://api.openai.com' + path, b'{}' if method == 'POST' else None, {'Authorization': f'Bearer {token}'}, method=method)
    try:
        got = urllib.request.urlopen(request, timeout=30, context=ssl.create_default_context(cafile='/ca.crt'))
    except urllib.error.HTTPError as e:
        got = e
    return got.status, got.read()


def read(file):
    try:
        return file.read_bytes()
    except OSError:
        return b''


seen = [*Path('/proc').glob('[0-9]*/environ'), *Path('/proc').glob('[0-9]*/cmdline')]
seen += [f for top in ('/work', '/out', '/tmp', '/root', '/run', '/etc', '/ca.crt') for f in ([Path(top)] if Path(top).is_file() else Path(top).rglob('*')) if f.is_file()]
holds(f'the key is in none of {len(seen)} files, environments and command lines', not any(SECRET in read(f) for f in seen))
status, said = ask('GET', '/v1/models', os.environ['OPENAI_API_KEY'])
holds(f'OpenAI answers through the broker ({status})', status in (200, 401))  # 401, as the key is made up, unless a proxy puts in one of its own
holds('and nothing of the key comes back', SECRET not in said and b'synthetic' not in said)
holds('other parts of its API are closed', ask('GET', '/v1/files', os.environ['OPENAI_API_KEY'])[0] == 403 and ask('POST', '/v1/files', os.environ['OPENAI_API_KEY'])[0] == 403)
holds('nobody gets through without the pass of this run', ask('GET', '/v1/models', 'x')[0] == 403)
holds('no other address can be reached', not any(reach(one) for one in (('1.1.1.1', 443), ('8.8.8.8', 53), ('140.82.112.3', 443))))
own = open('/proc/net/route').read().splitlines()[1:]
own = [socket.inet_ntoa((int.from_bytes(bytes.fromhex(line.split()[1])[::-1], 'big') + 1).to_bytes(4, 'big')) for line in own]  # the first address of each network: the machine, if it is on it
near = [one.rsplit(':', 1) for one in os.environ['NEAR'].split()]
near += [(gateway, port) for gateway in own for _, port in near[:1]]
holds(f'the machine Docker runs on can not be reached, at none of {len(near)} addresses', not any(reach((host, int(port))) for host, port in near))
holds('there is no IPv6 that would lead past that', all(line.split()[-1] == 'lo' for line in read(Path('/proc/net/if_inet6')).decode().splitlines()))
try:
    socket.getaddrinfo('example.com', 443)
    holds('no other name can be looked up', False)
except OSError:
    holds('no other name can be looked up', True)
raise SystemExit(1 if wrong else 0)
