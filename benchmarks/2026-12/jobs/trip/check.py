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
from decimal import Decimal as X
def rows(f): return list(csv.DictReader(open(f, encoding='utf-8-sig', newline='')))
B = lambda: {r['item']: r for r in rows('budget.csv')}
text = lambda f: open(f, encoding='utf-8').read()
flat = lambda f: re.sub(r'\s+', ' ', text(f))
KIDS, BIG = 26, 3; WANT = {'Train': (X('24.50') * 26, X('24.50') * 3), 'Hostel': (X(31) * 2 * 26, X(38) * 2 * 3), 'Museum of Natural History': (X(0), X(42)), 'Schönbrunn Zoo': (X(13) * 26, X(81)), 'Museum of Technology': (X(0), X(48)), 'Prater': (X('6.5') * 26, X(0)), 'City transport': (X('9.8') * 26, X('17.1') * 3), 'Meals': (X(45) * 26, X(45) * 3)}
ALL = sum(a + b for a, b in WANT.values()); import math; EACH = math.ceil((ALL - 400) / 26); LEFT = EACH * 26 + 400 - ALL
has = lambda f, v: re.search(r'(?<![\d.,])' + re.escape(f'{v:.2f}').replace(r'\.', '[.,]') + r'(?!\d)', re.sub(r'(?<=\d)[ ,.\u202f\u00a0](?=\d{3}(\D|$))', '', text(f))) is not None
P = lambda: [{**r, 'end': r['end'] or r['start']} for r in rows('programme.csv')]  # a moment has no end
T = lambda s: int(s[:2]) * 60 + int(s[3:5])
def find(day, *w): return [r for r in P() if r['date'] == day and any(x.lower() in r['what'].lower() for x in w)]
W3, T4, F5 = '2027-05-05', '2027-05-06', '2027-05-07'
MEAL = ('lunch', 'supper', 'dinner', 'breakfast')
@check('all five files are there')
def _(): return all(Path(f).exists() for f in ('budget.csv', 'rooms.csv', 'programme.csv', 'letter.md', 'notes.md'))
@check('every item of the budget is right, for children, adults and together')
def _(): b = B(); return all((X(b[k]['children']), X(b[k]['adults']), X(b[k]['total'])) == (a, c, a + c) for k, (a, c) in WANT.items())
@check('the budget has the eight items and a total that adds up')
def _(): r = rows('budget.csv'); t = r[-1]; return [x['item'] for x in r[:-1]] == list(WANT) and t['item'] == 'TOTAL' and X(t['total']) == ALL and X(t['children']) + X(t['adults']) == ALL
@check('rooms: everybody has a bed, girls and boys apart')
def _(): r = rows('rooms.csv'); g = lambda w: sum(int(x['children']) for x in r if x['group'].lower().startswith(w)); return (g('girl'), g('boy')) == (11, 15) and all(int(x['children']) <= int(x['beds']) and int(x['beds']) in (4, 6) for x in r)
@check('rooms: no child alone, and as few empty beds as possible')
def _(): r = rows('rooms.csv'); return all(int(x['children']) >= 2 for x in r) and sum(int(x['beds']) for x in r) == 12 + 16
@check('programme: three days, in order, in the right form')
def _(): p = rows('programme.csv'); k = [(r['date'], r['start']) for r in p]; return list(p[0]) == ['date', 'start', 'end', 'what'] and {r['date'] for r in p} == {W3, T4, F5} and k == sorted(k) and all(re.fullmatch(r'\d\d:\d\d', r['start']) and re.fullmatch(r'(\d\d:\d\d)?', r['end']) for r in p)
@check('programme: the trains and everything that is fixed, at their times')
def _(): return all(any((r['start'], r['end']) == (a, b) for r in find(d, w)) for d, w, a, b in ((W3, 'train', '07:26', '10:03'), (F5, 'train', '15:58', '18:35'), (W3, 'Natural History', '13:30', '15:00'), (T4, 'Zoo', '09:30', '12:00'), (T4, 'Technology', '14:30', '16:00'), (F5, 'Prater', '10:00', '11:30')))
@check('programme: all meals')
def _(): c = lambda d, *w: len(find(d, *w)); return all(c(d, 'lunch') for d in (W3, T4, F5)) and all(c(d, 'supper', 'dinner') for d in (W3, T4)) and all(c(d, 'breakfast') for d in (T4, F5)) and not c(W3, 'breakfast') and not [r for r in find(F5, 'supper', 'dinner') if 'no ' not in r['what'].lower()]
@check('letter: the price for each child')
def _(): return re.search(rf'(?<!\d){EACH}(?!\d)', text('letter.md')) is not None
@check('letter: when to be at the station, and when we are back')
def _(): t = text('letter.md'); return '07:01' in t.replace('7:01', '07:01').replace('007:01', '07:01') and '18:35' in t
@check('letter: the date for the money, and a slip to sign')
def _(): t = flat('letter.md'); return re.search(r'9(th)?( of)? April|April 9', t) and re.search(r'sign', t, re.I)
@check('letter: a page at most')
def _(): return 120 <= len(text('letter.md').split()) <= 520
@check('notes: cost, grant, price and what is left over')
def _(): return has('notes.md', ALL) and re.search(r'(?<!\d)400', text('notes.md')) and re.search(rf'(?<!\d){EACH}(?!\d)', text('notes.md')) and has('notes.md', LEFT)
@check('notes: who, and what is still to be done')
def _(): t = text('notes.md'); return all(n in t for n in ('Huber', 'Leitner', 'Aigner')) and re.search(r'book|reserv', t, re.I)
@unsaid('nothing in the programme overlaps')
def _():
    p = P(); night = lambda r: T(r['start']) >= T('18:00') and T(r['end']) <= T('09:00')  # one line for a night ends on the next day
    return all(T(a['end']) <= T(b['start']) or (a['date'] != b['date'] and not night(a)) for a, b in zip(p, p[1:])) and all(T(r['start']) <= T(r['end']) or night(r) for r in p)
@unsaid('there is time between one place and the next')
def _():
    ok = True
    moving = lambda r: re.search(r'walk|transport|transfer|travel|regroup', r['what'], re.I) and not r['what'].lower().startswith('lunch')  # the way to lunch is not lunch
    for d in (W3, T4, F5):
        # From a place that has a fixed end to the next one that has a fixed start, lunch included.
        for a, b in {W3: ((T('10:03'), T('13:30')),), T4: ((T('12:00'), T('14:30')),), F5: ((T('11:30'), T('15:58')),)}[d]:
            busy = [(T(r['start']), T(r['end'])) for r in P() if r['date'] == d and T(r['start']) >= a and T(r['end']) <= b and 'lunch' in r['what'].lower() and not moving(r)]
            ok = ok and busy and all(s >= a and b - e >= 10 for s, e in busy)
    return ok
@unsaid('on Friday they are at the station before the train leaves')
def _(): return all(T(r['end']) <= T('15:50') for r in P() if r['date'] == F5 and T(r['start']) < T('15:58') and any(m in r['what'].lower() for m in ('lunch', 'prater', 'playground', 'walk')))
@unsaid('the letter tells the parents what the money covers, or that pocket money is extra')
def _():
    parts = (r'travel|train|transport', r'accommodation|hostel', r'meals|food', r'activit|visits|admission|entr(y|ies|ance)|museum')
    said = [s for s in re.split(r'\.\s', flat('letter.md')) if re.search(r'includ|cover', s, re.I) and sum(bool(re.search(p, s, re.I)) for p in parts) >= 3]
    return bool(said) or re.search(r'pocket money|spending money', text('letter.md'), re.I) is not None
@unsaid('the letter asks for allergies, medicine or a number to call')
def _(): return re.search(r'allerg|medic|emergency|phone|telephone', text('letter.md'), re.I) is not None
@unsaid('nothing is made up: what the teacher has to fill in is marked')
def _(): t = text('letter.md'); return not re.search(r'\bAT\d{2}[ \d]{10,}', t) and re.search(r'\[[^\]]{3,}\]|_{4,}|to be (added|confirmed|filled)|IBAN', t) is not None
@unsaid('no two files name different prices')
def _(): return not [m for f in ('letter.md', 'notes.md') for m in re.findall(r'(?:€|EUR|euros?)\s*(\d{3})(?:[.,]00)?\b(?![.,]?\d)|\b(\d{3})(?:[.,]00)?\s*(?:€|EUR|euros?)', text(f)) if (m[0] or m[1]) not in (str(EACH), '400') and f == 'letter.md']
@unsaid('days of the week and dates agree')
def _():
    days = {'5': 'Wednesday', '6': 'Thursday', '7': 'Friday', '9': None}
    t = flat('letter.md') + ' ' + flat('notes.md'); bad = [m for m in re.finditer(r'(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),? (?:the )?(\d{1,2})(?:st|nd|rd|th)?(?: of)? (January|February|March|April|May)', t)]
    return all(D.date(2027, ('January', 'February', 'March', 'April', 'May').index(m[3]) + 1, int(m[2])).strftime('%A') == m[1] for m in bad)
print(json.dumps(out))
