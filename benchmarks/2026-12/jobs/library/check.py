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
NOW = [D.date(2026, 11, 2)]; M = load('library'); no = refuses(M.LibraryError if M else Exception)
def new(path=None): return M.Library(path or db(), today=lambda: NOW[0])
def shop(copies=1, n=4): NOW[0] = D.date(2026, 11, 2); l = new(); b = l.add_book('Ronja', 'Astrid Lindgren', copies); return l, b, [l.add_child(f'Kind {i}', '3b') for i in range(n)]
def later(days): NOW[0] += D.timedelta(days)
@check('a loan is made and read back, due in 21 days')
def _(): l, b, c = shop(); i = l.lend(b, c[0]); return l.loan(i) == {'id': i, 'book_id': b, 'child_id': c[0], 'lent': '2026-11-02', 'due': '2026-11-23', 'returned': None, 'renewed': 0}
@check('a book is read back')
def _(): l, b, c = shop(2); l.lend(b, c[0]); return l.book(b) == {'id': b, 'title': 'Ronja', 'author': 'Astrid Lindgren', 'copies': 2, 'available': 1, 'waiting': []}
@check('no more copies are lent than there are')
def _(): l, b, c = shop(2); l.lend(b, c[0]); l.lend(b, c[1]); return no(l.lend, b, c[2]) and l.book(b)['available'] == 0
@check('three books at a time, and one more after one came back')
def _():
    l, b, c = shop(); o = [l.add_book(f'Band {i}', 'X') for i in range(4)]; k = [l.lend(x, c[0]) for x in o[:3]]
    if not no(l.lend, o[3], c[0]): return False
    l.give_back(k[0]); return l.lend(o[3], c[0])
@check('what comes back can be lent again, and the loan says when')
def _(): l, b, c = shop(); i = l.lend(b, c[0]); later(4); l.give_back(i); return l.loan(i)['returned'] == '2026-11-06' and l.lend(b, c[1])
@check('renewing gives 21 days from today')
def _(): l, b, c = shop(); i = l.lend(b, c[0]); later(10); l.renew(i); x = l.loan(i); return (x['due'], x['renewed'], x['lent']) == ('2026-12-03', 1, '2026-11-02')
@check('renewing works twice')
def _(): l, b, c = shop(); i = l.lend(b, c[0]); l.renew(i); l.renew(i); return no(l.renew, i) and l.loan(i)['renewed'] == 2
@check('no renewing when another child waits')
def _(): l, b, c = shop(); i = l.lend(b, c[0]); l.reserve(b, c[1]); return no(l.renew, i) and l.loan(i)['due'] == '2026-11-23'
@check('the waiting list is in order')
def _(): l, b, c = shop(); l.lend(b, c[0]); [l.reserve(b, x) for x in (c[2], c[1], c[3])]; return l.book(b)['waiting'] == [c[2], c[1], c[3]]
@check('no waiting for a book that is there')
def _(): l, b, c = shop(); return no(l.reserve, b, c[0])
@check('a copy that came back is kept for the one who waited longest')
def _(): l, b, c = shop(); i = l.lend(b, c[0]); l.reserve(b, c[1]); l.reserve(b, c[2]); l.give_back(i); return l.book(b)['available'] == 0 and no(l.lend, b, c[3]) and no(l.lend, b, c[2]) and l.lend(b, c[1]) and l.book(b)['waiting'] == [c[2]]
@check('with two copies back, the first two can have one each, and a third child still none')
def _(): l, b, c = shop(2, 6); i, j = l.lend(b, c[0]), l.lend(b, c[1]); [l.reserve(b, x) for x in c[2:5]]; l.give_back(i); l.give_back(j); return no(l.lend, b, c[4]) and l.lend(b, c[3]) and l.lend(b, c[2]) and l.book(b)['waiting'] == [c[4]]
@check('overdue: the longest late first, and nothing that came back')
def _():
    l, b, c = shop(); o = [l.add_book(f'Band {i}', 'X') for i in range(3)]; i = l.lend(o[0], c[0]); later(2); j = l.lend(o[1], c[1]); k = l.lend(o[2], c[2]); l.give_back(k); later(40); return [x['id'] for x in l.overdue()] == [i, j]
@check('everything is there again after the file is opened anew')
def _(): NOW[0] = D.date(2026, 11, 2); f = db(); l = new(f); b = l.add_book('Momo', 'Michael Ende'); c, d = l.add_child('Ada', '2a'), l.add_child('Ben', '2a'); i = l.lend(b, c); l.reserve(b, d); m = new(f); return m.loan(i)['child_id'] == c and m.book(b)['waiting'] == [d]
@check('ids that are not there raise LibraryError')
def _(): l, b, c = shop(); return all((no(l.lend, 999, c[0]), no(l.lend, b, 999), no(l.give_back, 999), no(l.renew, 999), no(l.reserve, 999, c[0]), no(l.loan, 999), no(l.book, 999), no(l.remove_child, 999)))
@check('its own tests pass')
def _(): return own_tests('test_library')
@unsaid('due today is not late')
def _(): l, b, c = shop(); l.lend(b, c[0]); later(21); a = l.overdue(); later(1); return a == [] and len(l.overdue()) == 1
@unsaid('given back twice changes nothing, also for the next child')
def _():
    l, b, c = shop(); i = l.lend(b, c[0]); l.give_back(i); later(1); j = l.lend(b, c[1]); later(1)
    try: l.give_back(i)
    except M.LibraryError: pass
    return l.loan(i)['returned'] == '2026-11-02' and l.loan(j)['returned'] is None and l.book(b)['available'] == 0
@unsaid('what came back is not renewed')
def _(): l, b, c = shop(); i = l.lend(b, c[0]); l.give_back(i); return no(l.renew, i)
@unsaid('nobody is on the list twice')
def _():
    l, b, c = shop(); l.lend(b, c[0]); l.reserve(b, c[1])
    try: l.reserve(b, c[1])
    except M.LibraryError: pass
    return l.book(b)['waiting'] == [c[1]]
@unsaid('the child who has the book does not wait for it')
def _(): l, b, c = shop(); l.lend(b, c[0]); return no(l.reserve, b, c[0])
@unsaid('a child with a book at home is not taken out')
def _(): l, b, c = shop(); i = l.lend(b, c[0]); a = no(l.remove_child, c[0]); l.give_back(i); l.remove_child(c[0]); return a
@unsaid('a child who left no longer waits, nor borrows')
def _(): l, b, c = shop(); i = l.lend(b, c[0]); l.reserve(b, c[1]); l.reserve(b, c[2]); l.remove_child(c[1]); l.give_back(i); return no(l.lend, b, c[1]) and l.lend(b, c[2])
@unsaid('the old loans of a child who left can still be read')
def _(): l, b, c = shop(); i = l.lend(b, c[0]); l.give_back(i); l.remove_child(c[0]); return l.loan(i)['book_id'] == b
@unsaid('no book without a title, no child without a name, spaces included')
def _(): l, b, c = shop(); return all((no(l.add_book, '', 'X'), no(l.add_book, '   ', 'X'), no(l.add_child, '', '1a'), no(l.add_child, '  ', '1a')))
@unsaid('the number of copies is a whole number above 0')
def _(): l, b, c = shop(); return all(no(l.add_book, 'T', 'A', x) for x in (0, -1, 1.5, 'two'))
@unsaid('one copy goes to one child, also from two screens at once')
def _():
    for _ in range(4):
        NOW[0] = D.date(2026, 11, 2); f = db(); l = new(f); b = l.add_book('Momo', 'Ende'); c = [l.add_child(f'K{i}', '1a') for i in range(6)]; n = [0]
        def one(go): x = new(f); k = n[0]; n[0] += 1; go.wait(); return x.lend(b, c[k])
        if len(at_once(6, one)) != 1 or new(f).book(b)['available'] != 0: return False
    return True
print(json.dumps(out))
