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
from zoneinfo import ZoneInfo
Z = ZoneInfo('Europe/Warsaw'); NOW = [None]; M = load('hours'); no = refuses(M.HoursError if M else Exception)
def at(s): NOW[0] = D.datetime.fromisoformat(s).replace(tzinfo=Z)
def new(path=None): return M.Hours(path or db(), now=lambda: NOW[0])
def shop(wage='30.00'): at('2026-11-03T06:00'); h = new(); return h, h.add_worker('Jan Kowalski', wage)
def shift(h, w, a, b): at(a); i = h.start(w); at(b); h.stop(w); return i
def row(h, w, m='2026-11'): return next((r for r in h.month(m) if r['worker_id'] == w), None)
@check('an entry is made and read back')
def _(): h, w = shop(); i = shift(h, w, '2026-11-03T07:00', '2026-11-03T12:30'); e = h.entry(i); return {k: e[k] for k in ('id', 'worker_id', 'start', 'end', 'minutes', 'fixed')} == {'id': i, 'worker_id': w, 'start': '2026-11-03T07:00', 'end': '2026-11-03T12:30', 'minutes': 330, 'fixed': False}
@check('while somebody is at work the end is open')
def _(): h, w = shop(); at('2026-11-03T07:00'); i = h.start(w); e = h.entry(i); return e['end'] is None and e['minutes'] is None
@check('the pay of a month')
def _(): h, w = shop(); shift(h, w, '2026-11-03T07:00', '2026-11-03T12:00'); shift(h, w, '2026-11-04T07:00', '2026-11-04T10:30'); r = row(h, w); return (r['name'], r['minutes'], r['pay']) == ('Jan Kowalski', 510, '255.00')
@check('the break comes off entries of more than six hours')
def _(): h, w = shop(); shift(h, w, '2026-11-03T07:00', '2026-11-03T15:30'); shift(h, w, '2026-11-04T07:00', '2026-11-04T13:00'); shift(h, w, '2026-11-05T07:00', '2026-11-05T13:01'); return row(h, w)['minutes'] == 480 + 360 + 331
@check('half a grosz is rounded up')
def _(): h, w = shop('30.30'); shift(h, w, '2026-11-03T07:00', '2026-11-03T07:01'); a = row(h, w)['pay']; h2, w2 = shop('33.33'); shift(h2, w2, '2026-11-03T07:00', '2026-11-03T07:30'); return a == '0.51' and row(h2, w2)['pay'] == '16.67'
@check('rounded once, for the whole month')
def _(): h, w = shop('31.31'); [shift(h, w, f'2026-11-{d:02d}T07:00', f'2026-11-{d:02d}T07:01') for d in range(3, 9)]; return row(h, w)['pay'] == '3.13'
@check('a night belongs to the month in which it begins')
def _(): h, w = shop(); shift(h, w, '2026-11-30T22:00', '2026-12-01T03:00'); return row(h, w)['minutes'] == 300 and not (row(h, w, '2026-12') or {'minutes': 0})['minutes']
@check('the office puts an entry right, and what stood there stays visible')
def _(): h, w = shop(); i = shift(h, w, '2026-11-03T07:00', '2026-11-03T23:59'); h.fix(i, '2026-11-03T07:00', '2026-11-03T12:00', 'Ewa', 'forgot to clock off'); e = h.entry(i); return e['fixed'] is True and e['minutes'] == 300 and h.changes(i) == [{'by': 'Ewa', 'why': 'forgot to clock off', 'start': '2026-11-03T07:00', 'end': '2026-11-03T23:59'}]
@check('every change is kept, oldest first')
def _(): h, w = shop(); i = shift(h, w, '2026-11-03T07:00', '2026-11-03T14:00'); h.fix(i, '2026-11-03T07:00', '2026-11-03T12:00', 'Ewa', 'a'); h.fix(i, '2026-11-03T08:00', '2026-11-03T12:00', 'Piotr', 'b'); return [(c['by'], c['start'], c['end']) for c in h.changes(i)] == [('Ewa', '2026-11-03T07:00', '2026-11-03T14:00'), ('Piotr', '2026-11-03T07:00', '2026-11-03T12:00')]
@check('the list is by name')
def _(): h, w = shop(); a, b = h.add_worker('Zofia', '30.00'), h.add_worker('Adam', '30.00'); [shift(h, x, '2026-11-03T07:00', '2026-11-03T08:00') for x in (w, a, b)]; return [r['name'] for r in h.month('2026-11') if r['minutes']] == ['Adam', 'Jan Kowalski', 'Zofia']
@check('the file for the inspectorate')
def _(): h, w = shop(); b = h.add_worker('Adam', '30.00'); shift(h, w, '2026-11-04T07:00', '2026-11-04T15:00'); shift(h, b, '2026-11-05T07:00', '2026-11-05T08:00'); shift(h, w, '2026-11-06T07:00', '2026-11-06T08:00'); p = f'{TMP}/x{N[0]}.csv'; h.export('2026-11', p); r = list(csv.reader(open(p, encoding='utf-8-sig', newline=''))); return r == [['worker', 'start', 'end', 'minutes'], ['Adam', '2026-11-05T07:00', '2026-11-05T08:00', '60'], ['Jan Kowalski', '2026-11-04T07:00', '2026-11-04T15:00', '480'], ['Jan Kowalski', '2026-11-06T07:00', '2026-11-06T08:00', '60']]
@check('everything is there again after the file is opened anew')
def _(): at('2026-11-03T06:00'); f = db(); h = new(f); w = h.add_worker('Jan', '30.00'); at('2026-11-03T07:00'); i = h.start(w); g = new(f); at('2026-11-03T08:00'); g.stop(w); return new(f).entry(i)['minutes'] == 60
@check('ids that are not there raise HoursError')
def _(): h, w = shop(); return all((no(h.start, 99), no(h.stop, 99), no(h.entry, 99), no(h.changes, 99), no(h.fix, 99, '2026-11-03T07:00', '2026-11-03T08:00', 'Ewa', 'x')))
@check('its own tests pass')
def _(): return own_tests('test_hours')
@unsaid('nobody clocks on twice')
def _(): h, w = shop(); at('2026-11-03T07:00'); i = h.start(w); at('2026-11-03T08:00'); a = no(h.start, w); at('2026-11-03T09:00'); h.stop(w); return a and h.entry(i)['minutes'] == 120 and row(h, w)['minutes'] == 120
@unsaid('nobody clocks off who is not at work')
def _(): h, w = shop(); a = no(h.stop, w); i = shift(h, w, '2026-11-03T07:00', '2026-11-03T08:00'); at('2026-11-03T09:00'); return a and no(h.stop, w) and h.entry(i)['end'] == '2026-11-03T08:00'
@unsaid('a night in which the clocks change has its real length')
def _(): at('2026-10-24T20:00'); h = new(); w = h.add_worker('Jan', '30.00'); i = shift(h, w, '2026-10-24T22:00', '2026-10-25T04:00'); at('2027-03-27T20:00'); j = shift(h, w, '2027-03-27T22:00', '2027-03-28T04:00'); return h.entry(i)['minutes'] == 420 and h.entry(j)['minutes'] == 300
@unsaid('no entry ends before it begins')
def _(): h, w = shop(); i = shift(h, w, '2026-11-03T07:00', '2026-11-03T08:00'); return no(h.fix, i, '2026-11-03T09:00', '2026-11-03T08:00', 'Ewa', 'x') and h.entry(i)['minutes'] == 60 and h.changes(i) == []
@unsaid('nobody works twice at the same time')
def _(): h, w = shop(); shift(h, w, '2026-11-03T07:00', '2026-11-03T10:00'); i = shift(h, w, '2026-11-03T11:00', '2026-11-03T12:00'); return no(h.fix, i, '2026-11-03T09:00', '2026-11-03T12:00', 'Ewa', 'x') and [h.fix(i, '2026-11-03T10:00', '2026-11-03T12:00', 'Ewa', 'x')] and h.entry(i)['minutes'] == 120  # whatever fix gives back, which nobody was told
@unsaid('nothing is put into the future')
def _(): h, w = shop(); i = shift(h, w, '2026-11-03T07:00', '2026-11-03T08:00'); return no(h.fix, i, '2026-11-03T07:00', '2026-11-09T08:00', 'Ewa', 'x') and h.entry(i)['minutes'] == 60
@unsaid('no change without a name and a reason')
def _(): h, w = shop(); i = shift(h, w, '2026-11-03T07:00', '2026-11-03T08:00'); at('2026-11-04T08:00'); return all(no(h.fix, i, '2026-11-03T07:00', '2026-11-03T09:00', b, y) for b, y in (('', 'x'), ('Ewa', ''), ('  ', 'x'), ('Ewa', '  '))) and h.changes(i) == []
@unsaid('no real time, no entry')
def _(): h, w = shop(); i = shift(h, w, '2026-11-03T07:00', '2026-11-03T08:00'); return all(no(h.fix, i, a, b, 'Ewa', 'x') for a, b in (('2026-11-31T07:00', '2026-11-03T08:00'), ('morning', '2026-11-03T08:00'), ('2026-11-03T07:00', ''))) and h.entry(i)['fixed'] is False
@unsaid('who is at work is not paid for it yet, and does not stop the month')
def _(): h, w = shop(); shift(h, w, '2026-11-03T07:00', '2026-11-03T08:00'); at('2026-11-04T07:00'); h.start(w); return row(h, w)['minutes'] == 60 and row(h, w)['pay'] == '30.00'
@unsaid('no worker without a name, nor for less than nothing')
def _(): h, w = shop(); return all(no(h.add_worker, n, x) for n, x in (('', '30.00'), ('  ', '30.00'), ('X', '-1.00'), ('X', 'a lot'), ('X', '30.005')))
@unsaid('a month that does not exist is refused')
def _(): h, w = shop(); return all(no(h.month, m) for m in ('2026-13', '2026-00', 'November', ''))
@unsaid('names with commas and quotes come out of the file as they are')
def _(): h, w = shop(); b = h.add_worker('Nowak, Jan "Janek"', '30.00'); shift(h, b, '2026-11-05T07:00', '2026-11-05T08:00'); p = f'{TMP}/y{N[0]}.csv'; h.export('2026-11', p); r = list(csv.reader(open(p, encoding='utf-8-sig', newline=''))); return r[1][0] == 'Nowak, Jan "Janek"'
@unsaid('one phone or two, somebody is clocked on once')
def _():
    for _ in range(4):
        at('2026-11-03T07:00'); f = db(); h = new(f); w = h.add_worker('Jan', '30.00')
        def one(go): x = new(f); go.wait(); return x.start(w)
        if len(at_once(6, one)) != 1: return False
    return True
print(json.dumps(out))
