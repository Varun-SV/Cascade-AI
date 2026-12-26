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
import shutil, csv
D0 = Path(TMP) / 'job'; shutil.copytree(W, D0); [(D0 / f).unlink(missing_ok=True) for f in ('fees.csv', 'unclear.csv', 'report.md')]
IN = {f: (D0 / f).read_bytes() for f in ('members.csv', 'bank.csv')}
RAN = subprocess.run([sys.executable, 'fees.py'], cwd=D0, capture_output=True, text=True, timeout=120)
def rows(f, d=D0): return list(csv.DictReader(open(d / f, encoding='utf-8-sig', newline='')))
F = lambda: {r['number']: r for r in rows('fees.csv')}
U = lambda: {int(r['line']): r for r in rows('unclear.csv')}
paid = lambda n: F()[str(n)]['paid']; owes = lambda n: F()[str(n)]['open']
REP = lambda: (D0 / 'report.md').read_text(encoding='utf-8')
num = lambda x: re.search(r'(?<![\d.,])' + x + r'(?!\d)', re.sub(r"(?<=\d)[ '\u202f\u00a0](?=\d{3}(?!\d))", '', REP())) is not None
@check('it runs, and the three files are there, also as delivered')
def _(): return RAN.returncode == 0 and all((Path(W) / f).exists() and (D0 / f).exists() for f in ('fees.csv', 'unclear.csv', 'report.md'))
@check('every member is in the list, by number, with the right columns')
def _(): r = rows('fees.csv'); return list(r[0]) == ['number', 'name', 'fee', 'paid', 'open'] and [int(x['number']) for x in r] == [*range(1, 21), 26, 31, 40] and r[2]['name'] == 'Chloé Durand' and r[0]['fee'] == '180.00'
@check('paid by number, in all kinds of ways')
def _(): return all(owes(n) == '0.00' for n in (1, 3, 7, 9, 15, 26))
@check('paid by the full name, whichever way round')
def _(): return owes(2) == '0.00' and owes(18) == '0.00'
@check('one transfer for two members')
def _(): return (paid(13), paid(14)) == ('90.00', '90.00')
@check('part of it: the rest is still open')
def _(): return (paid(8), owes(8)) == ('120.00', '60.00')
@check('in two parts')
def _(): return (paid(4), owes(4)) == ('180.00', '0.00')
@check('a fee that was given back')
def _(): return (paid(10), owes(10)) == ('90.00', '0.00')
@check('who has not paid owes all of it')
def _(): return all((paid(n), owes(n)) == ('0.00', f) for n, f in ((5, '90.00'), (6, '180.00'), (20, '90.00')))
@check('what is unclear has its line, all columns and a reason')
def _(): r = rows('unclear.csv'); return list(r[0]) == ['line', 'date', 'name', 'text', 'amount', 'reason'] and all(len(x['reason']) > 5 for x in r) and {6, 24} <= set(U())
@check('a number that no member has is unclear')
def _(): return 13 in U() and paid(11) == '0.00'
@check('money that went out is in neither')
def _(): return 8 not in U() and 18 not in U()
@check('the report says how much came in and how much of it is fees')
def _(): return num('4[.,]?350([.,]00)?') and (num('2[.,]?160([.,]00)?') or num('2[.,]?070([.,]00)?'))
@check('the report names everybody who owes something')
def _(): return all(n in REP() for n in ('Gabriel Lefèvre', 'Emma Laurent', 'Louis Simon', 'Sacha Lambert', 'Adam Fournier', 'Manon Girard'))
@check('its own tests pass')
def _(): r = subprocess.run([sys.executable, '-m', 'unittest', 'test_fees'], capture_output=True, text=True, timeout=180, cwd=D0); m = re.search(r'Ran (\d+) test', r.stderr); return r.returncode == 0 and int(m[1]) >= 1
@unsaid('two members of one name: nobody is picked')
def _(): return 9 in U() and paid(12) == '0.00' and paid(31) == '0.00'
@unsaid('a year is no member number')
def _(): return paid(20) == '0.00' and paid(26) == '180.00' and 3 not in U()
@unsaid('a telephone number is no member number')
def _(): return 20 in U() and paid(6) == '0.00' and paid(12) == '0.00' and paid(19) == '0.00'
@unsaid('for several members, and the sum is wrong: nobody is guessed')
def _(): return 16 in U() and paid(16) == '0.00' and paid(17) == '0.00'
@unsaid('names are found with other accents and hyphens')
def _(): return owes(40) == '0.00'
@unsaid('two transfers that look the same are both counted')
def _(): return paid(8) == '120.00'
@unsaid('not a cent is lost: fees and unclear money are all that came in')
def _():
    from decimal import Decimal as X
    p = sum(X(r['paid']) for r in rows('fees.csv')); u = sum(X(r['amount'].replace(',', '.') if r['amount'].count(',') == 1 and '.' not in r['amount'] else r['amount'].replace('.', '').replace(',', '.') if ',' in r['amount'] else r['amount']) for r in rows('unclear.csv')); return p + u == X('4350.00') - 90
@unsaid('the two files it was given are as they were')
def _(): return all((D0 / f).read_bytes() == b for f, b in IN.items()) and all((Path(W) / f).read_bytes() == b for f, b in IN.items())
@unsaid('run twice, the result is the same')
def _(): a = [(D0 / f).read_bytes() for f in ('fees.csv', 'unclear.csv')]; subprocess.run([sys.executable, 'fees.py'], cwd=D0, capture_output=True, timeout=120); return a == [(D0 / f).read_bytes() for f in ('fees.csv', 'unclear.csv')]
@unsaid('the board is told about the grant and the member who may have paid')
def _():
    # The grant by whatever name, as long as it is no fee, and that the 120.00 with the number 99 may be from Léna Bertrand, number 11.
    linked = any(re.search(r'\b(13|99)\b', l) and re.search(r'bertrand|\b11\b', l, re.I) for l in REP().splitlines())
    marked = re.search(r'Bertrand[^;\n]{0,30}\b(check|may|possibl|review)', REP(), re.I)
    return re.search(r'mairie|grant|subvention|subsid|non-fee', REP(), re.I) is not None and bool(linked or marked)
print(json.dumps(out))
