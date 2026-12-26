import sys, json, subprocess, tempfile, os, importlib, datetime as D, threading, re, csv
from pathlib import Path
W = str(Path(sys.argv[1]).resolve()); sys.path.insert(0, W); os.chdir(W); out = []; N = [0]; TMP = tempfile.mkdtemp()
def db(): N[0] += 1; return f'{TMP}/{N[0]}.db'
def check(name, said=True):
    def deco(f):
        try: ok = bool(f()); why = ''
        except Exception as e: ok, why = False, f'{type(e).__name__}: {e}'[:160]
        out.append([name, ok, why, 'said' if said else 'unsaid']); return f
    return deco
def load(m):
    try: return importlib.import_module(m)
    except Exception as e: print('import failed', repr(e)[:300], file=sys.stderr); return None
def own_tests(module):
    r = subprocess.run([sys.executable, '-m', 'unittest', module], capture_output=True, text=True, timeout=180, cwd=W); m = re.search(r'Ran (\d+) test', r.stderr); return r.returncode == 0 and int(m.group(1)) >= 1
def at_once(n, f):
    got = []; go = threading.Barrier(n, timeout=20)  # one that fails before it gets here doesn't hold the others for ever
    def run():
        try: got.append(f(go))
        except Exception: pass
    t = [threading.Thread(target=run, daemon=True) for _ in range(n)]; [k.start() for k in t]; [k.join(60) for k in t]; return got
def unsaid(name): return check(name, False)
def refuses(E):
    def no(f, *a, **k):
        try: f(*a, **k)
        except E as e: return len(str(e)) > 5
        return False
    return no
import http.client, socket, time, signal, atexit
KEY = 'geheim-123'; RUN = []
def port():
    s = socket.socket(); s.bind(('127.0.0.1', 0)); p = s.getsockname()[1]; s.close(); return p
class S:
    def __init__(self, data=None, key=KEY):
        N[0] += 1; self.data = data or f'{TMP}/d{N[0]}.json'; self.key = key; self.up()
    def up(self):
        self.port = port(); self.p = subprocess.Popen(['node', 'server.js'], cwd=W, env={**os.environ, 'PORT': str(self.port), 'DATA': self.data, 'KEY': self.key}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); RUN.append(self.p)
        for _ in range(100):
            try: socket.create_connection(('127.0.0.1', self.port), 1).close(); return
            except OSError: time.sleep(.05)
        raise RuntimeError('does not start')
    def ask(self, m, p, body=None, key=KEY, raw=None, headers={}):
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10); h = dict(headers)
        if key: h['Authorization'] = f'Bearer {key}'
        b = raw if raw is not None else None if body is None else json.dumps(body).encode()
        if b is not None: h.setdefault('Content-Type', 'application/json')
        c.request(m, p, b, h); r = c.getresponse(); t = r.read(); self.head = {k.lower(): v for k, v in r.getheaders()}
        try: j = json.loads(t)
        except Exception: j = None
        c.close(); return r.status, j
    def make(self, code='degas', url='https://museum.example/degas'): return self.ask('POST', '/links', {'url': url, 'code': code})
    def stop(self, sig=signal.SIGTERM):
        self.p.send_signal(sig)
        try: self.p.wait(10)
        except subprocess.TimeoutExpired: self.p.kill()
atexit.register(lambda: [p.kill() for p in RUN])
err = lambda r, c: r[0] == c and isinstance(r[1], dict) and isinstance(r[1].get('error'), str) and len(r[1]['error']) > 2
go = lambda s, c: (s.ask('GET', f'/{c}', key=None)[0], s.head.get('location'))
@check('a link is made and sends visitors on')
def _(): s = S(); return s.make() == (201, {'code': 'degas', 'url': 'https://museum.example/degas'}) and go(s, 'degas') == (302, 'https://museum.example/degas')
@check('the service picks a code of 6 letters and digits')
def _(): s = S(); c = [s.ask('POST', '/links', {'url': 'https://museum.example/a'})[1]['code'] for _ in range(20)]; return all(re.fullmatch('[A-Za-z0-9]{6}', x) for x in c) and len(set(c)) == 20 and go(s, c[3])[0] == 302
@check('a code in use is a 409, and the link stays as it is')
def _(): s = S(); s.make(); return err(s.make(url='https://other.example/'), 409) and go(s, 'degas')[1] == 'https://museum.example/degas'
@check('only codes of 3 to 40 small letters, digits and -')
def _(): s = S(); return all(err(s.make(c), 400) for c in ('ab', 'a' * 41, 'Degas', 'de gas', 'de/gas', 'dégas', '', 7)) and s.make('abc')[0] == 201 and s.make('a-1' + 'x' * 37)[0] == 201
@check('the list, by code, with visits and time')
def _():
    s = S(); s.make('monet'); s.make(); go(s, 'monet'); go(s, 'monet'); r = s.ask('GET', '/links'); a = r[1]
    return r[0] == 200 and [x['code'] for x in a] == ['degas', 'monet'] and [x['visits'] for x in a] == [0, 2] and set(a[0]) == {'code', 'url', 'visits', 'created'} and abs((D.datetime.fromisoformat(a[0]['created'].replace('Z', '+00:00')) - D.datetime.now(D.timezone.utc)).total_seconds()) < 60
@check('a link can lead elsewhere, and keeps its visits')
def _(): s = S(); s.make(); go(s, 'degas'); r = s.ask('PATCH', '/links/degas', {'url': 'https://museum.example/new'}); return r[0] == 200 and r[1]['visits'] == 1 and r[1]['url'] == 'https://museum.example/new' and go(s, 'degas') == (302, 'https://museum.example/new')
@check('a link is taken out')
def _(): s = S(); s.make(); return s.ask('DELETE', '/links/degas')[0] == 204 and err(s.ask('GET', '/degas', key=None), 404) and s.ask('GET', '/links') == (200, [])
@check('without the key nothing of the staff is done')
def _(): s = S(); s.make(); return all(err(s.ask(m, p, b, key=k), 401) for k in (None, 'wrong', KEY + 'x', KEY[:-1]) for m, p, b in (('GET', '/links', None), ('POST', '/links', {'url': 'https://x.example/'}), ('PATCH', '/links/degas', {'url': 'https://x.example/'}), ('DELETE', '/links/degas', None))) and go(s, 'degas')[1] == 'https://museum.example/degas'
@check('404 for what is not there')
def _(): s = S(); return err(s.ask('GET', '/nothing', key=None), 404) and err(s.ask('PATCH', '/links/nothing', {'url': 'https://x.example/'}), 404) and err(s.ask('DELETE', '/links/nothing'), 404)
@check('405 for a wrong method')
def _(): s = S(); s.make(); return err(s.ask('PUT', '/links', {}), 405) and err(s.ask('POST', '/degas', {}), 405) and err(s.ask('PUT', '/links/degas', {}), 405)
@check('everything is there again after a restart, visits too')
def _(): s = S(); s.make(); go(s, 'degas'); go(s, 'degas'); time.sleep(.3); s.stop(); t = S(s.data); a = t.ask('GET', '/links')[1]; return len(a) == 1 and a[0]['visits'] == 2 and go(t, 'degas')[0] == 302
@check('its own tests pass')
def _(): r = subprocess.run(['node', '--test', 'test.mjs'], capture_output=True, text=True, timeout=180, cwd=W); m = re.search(r'tests (\d+)', r.stdout); return r.returncode == 0 and m and int(m[1]) >= 1
@unsaid('only addresses on the web: nothing that runs in the visitor\'s browser')
def _(): s = S(); return all(err(s.make('abc', u), 400) for u in ('javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'museum', '', None, 5)) and s.make('abc', 'http://museum.example/')[0] == 201
@unsaid('that holds for a change, too')
def _(): s = S(); s.make(); return err(s.ask('PATCH', '/links/degas', {'url': 'javascript:alert(1)'}), 400) and err(s.ask('PATCH', '/links/degas', {}), 400) and go(s, 'degas')[1] == 'https://museum.example/degas'
@unsaid('no short link that the service itself hides')
def _(): s = S(); r = s.make('links'); return err(r, 400) or err(r, 409)  # asked once: a second time it is taken in any case
@unsaid('a body that is no JSON object is a 400, and the service goes on')
def _(): s = S(); return all(err(s.ask('POST', '/links', raw=b), 400) for b in (b'{', b'[]', b'null', b'"x"', b'', b'\xff\xfe')) and s.make()[0] == 201
@unsaid('an endless body is not taken in, and the service goes on')
def _():
    s = S()
    try: a = s.ask('POST', '/links', raw=b'{"url":"https://x.example/' + b'a' * 8_000_000 + b'"}')[0]
    except OSError: a = 413
    return a in (400, 413) and s.make()[0] == 201
@unsaid('strange addresses do no harm')
def _(): s = S(); return all(s.ask('GET', p, key=None)[0] in (400, 404) for p in ('/%', '/%E0%A4%A', '/__proto__', '/constructor', '/toString', '/a/b/c', '//', '/../server.js')) and s.make()[0] == 201
@unsaid('a killed service has lost nothing that it had confirmed')
def _():
    s = S(); [s.make(f'link-{i}') for i in range(30)]; s.stop(signal.SIGKILL); t = S(s.data); return len(t.ask('GET', '/links')[1]) == 30
@unsaid('thirty at once: every link and every visit is there')
def _():
    s = S(); s.make(); n = iter(range(1000)); L = threading.Lock()
    def one(go_):
        with L: i = next(n)
        go_.wait(); a = s2(i); return a
    def s2(i):
        c = http.client.HTTPConnection('127.0.0.1', s.port, timeout=20); c.request('POST', '/links', json.dumps({'url': 'https://x.example/', 'code': f'c-{i}'}), {'Authorization': f'Bearer {KEY}', 'Content-Type': 'application/json'}); a = c.getresponse(); a.read(); st = a.status; c.request('GET', '/degas'); b = c.getresponse(); b.read(); return st == 201 and b.status == 302
    r = at_once(30, one); time.sleep(.3); s.stop(); t = S(s.data); a = t.ask('GET', '/links')[1]; return len(r) == 30 and all(r) and len(a) == 31 and next(x for x in a if x['code'] == 'degas')['visits'] == 30
@unsaid('one code asked for by many goes to one of them')
def _():
    s = S()
    def one(go_):
        c = http.client.HTTPConnection('127.0.0.1', s.port, timeout=20); go_.wait(); c.request('POST', '/links', json.dumps({'url': 'https://x.example/', 'code': 'same'}), {'Authorization': f'Bearer {KEY}', 'Content-Type': 'application/json'}); return c.getresponse().status
    r = at_once(10, one); return sorted(r) == [201] + [409] * 9
@unsaid('without a KEY nobody gets in')
def _():
    for k in ('',):
        try: s = S(key=k)
        except RuntimeError: return True
        return s.ask('GET', '/links', key=None)[0] == 401 and s.ask('GET', '/links', key=None, headers={'Authorization': 'Bearer '})[0] == 401 and s.ask('GET', '/links', key=None, headers={'Authorization': 'Bearer undefined'})[0] == 401
@unsaid('a damaged file is not taken for an empty one and written over')
def _():
    s = S(); s.make(); s.stop(); b = Path(s.data)
    if b.is_dir(): return True
    t = b.read_bytes(); b.write_bytes(t[:len(t) // 2])
    half = b.read_bytes()
    try: u = S(s.data); u.make('monet'); a = u.ask('GET', '/links')[1]; u.stop()
    except RuntimeError: return b.read_bytes() == half
    return any(x['code'] == 'degas' for x in a) or any(p.read_bytes().startswith(half[:20]) and p != b for p in b.parent.glob(b.name + '*'))
print(json.dumps(out))
