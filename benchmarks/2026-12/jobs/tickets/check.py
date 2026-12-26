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
Z = ZoneInfo('Europe/Vienna'); T0 = D.datetime(2026, 12, 1, 12, 0, tzinfo=Z); NOW = [T0]; M = load('tickets'); no = refuses(M.TicketError if M else Exception)
def new(path=None): return M.BoxOffice(path or db(), now=lambda: NOW[0])
def shop(price='24.00', starts='2026-12-11T20:00'): NOW[0] = T0; b = new(); return b, b.add_show('Der Talisman', starts, price)
def later(**k): NOW[0] += D.timedelta(**k)
def sold(b, s, seats=('A1', 'A2'), paid='48.00', name='Eva Horn'): return b.buy(b.hold(s, list(seats), name), paid)
@check('120 seats, row by row and by number')
def _(): b, s = shop(); f = b.free(s); return len(f) == 120 and f[:12] == [f'A{i}' for i in range(1, 13)] and f[12] == 'B1' and f[-1] == 'J12'
@check('what is held is not on sale')
def _(): b, s = shop(); b.hold(s, ['C5', 'C6'], 'Eva Horn'); f = b.free(s); return len(f) == 118 and 'C5' not in f and no(b.hold, s, ['C6'], 'Max')
@check('all of the seats or none')
def _(): b, s = shop(); b.hold(s, ['C5'], 'Eva Horn'); return no(b.hold, s, ['C4', 'C5'], 'Max') and 'C4' in b.free(s)
@check('after ten minutes they are on sale again')
def _(): b, s = shop(); b.hold(s, ['C5'], 'Eva Horn'); later(minutes=9); a = 'C5' not in b.free(s); later(minutes=1, seconds=1); return a and 'C5' in b.free(s) and b.hold(s, ['C5'], 'Max')
@check('an order is made and read back')
def _(): b, s = shop(); o = sold(b, s); x = b.order(o); return {k: x[k] for k in ('id', 'show_id', 'seats', 'name', 'total', 'status')} == {'id': o, 'show_id': s, 'seats': ['A1', 'A2'], 'name': 'Eva Horn', 'total': '48.00', 'status': 'sold'} and 'A1' not in b.free(s)
@check('sold seats stay sold after the ten minutes')
def _(): b, s = shop(); sold(b, s); later(hours=3); return 'A1' not in b.free(s) and no(b.hold, s, ['A1'], 'Max')
@check('it has to be the right amount')
def _(): b, s = shop(); h = b.hold(s, ['A1', 'A2'], 'Eva Horn'); return no(b.buy, h, '24.00') and no(b.buy, h, '50.00') and b.buy(h, '48.00')
@check('no buying after the ten minutes')
def _(): b, s = shop(); h = b.hold(s, ['A1'], 'Eva Horn'); later(minutes=11); return no(b.buy, h, '24.00') and 'A1' in b.free(s)
@check('a refund gives the seats back')
def _(): b, s = shop(); o = sold(b, s); b.refund(o); return b.order(o)['status'] == 'refunded' and b.order(o)['seats'] == ['A1', 'A2'] and 'A1' in b.free(s) and sold(b, s, name='Max')
@check('no refund in the last 24 hours')
def _(): b, s = shop(); o = sold(b, s); p = sold(b, s, ('B1',), '24.00'); NOW[0] = D.datetime(2026, 12, 10, 19, 59, tzinfo=Z); b.refund(p); NOW[0] = D.datetime(2026, 12, 10, 20, 1, tzinfo=Z); return no(b.refund, o) and b.order(o)['status'] == 'sold'
@check('a show that is called off refunds everybody, also on the last day')
def _(): b, s = shop(); o, p = sold(b, s), sold(b, s, ('B1',), '24.00'); NOW[0] = D.datetime(2026, 12, 11, 18, 0, tzinfo=Z); b.cancel_show(s); return {b.order(o)['status'], b.order(p)['status']} == {'refunded'} and b.sales(s)['income'] == '0.00'
@check('sales: seats and income, without refunds and holds')
def _(): b, s = shop(); o = sold(b, s); sold(b, s, ('B1', 'B2', 'B3'), '72.00'); b.hold(s, ['C1'], 'Max'); b.refund(o); return b.sales(s) == {'seats': 3, 'income': '72.00'}
@check('everything is there again after the file is opened anew')
def _(): NOW[0] = T0; f = db(); b = new(f); s = b.add_show('Lumpazi', '2026-12-12T19:30', '18.50'); o = sold(b, s, ('A1', 'A2'), '37.00'); c = new(f); return c.order(o)['total'] == '37.00' and len(c.free(s)) == 118
@check('two shows have their own seats')
def _(): b, s = shop(); t = b.add_show('Lumpazi', '2026-12-12T19:30', '18.50'); sold(b, s); return len(b.free(t)) == 120
@check('ids that are not there raise TicketError')
def _(): b, s = shop(); return all((no(b.free, 99), no(b.hold, 99, ['A1'], 'X Y'), no(b.buy, 99, '24.00'), no(b.order, 99), no(b.refund, 99), no(b.cancel_show, 99), no(b.sales, 99)))
@check('its own tests pass')
def _(): return own_tests('test_tickets')
@unsaid('no seat that the house does not have')
def _(): b, s = shop(); return all(no(b.hold, s, [x], 'Eva Horn') for x in ('K1', 'A13', 'A0', '', 'A')) and len(b.free(s)) == 120
@unsaid('no order for nothing, nor for the same seat twice')
def _(): b, s = shop(); return no(b.hold, s, [], 'Eva Horn') and no(b.hold, s, ['A1', 'A1'], 'Eva Horn')
@unsaid('nobody pays twice for one hold')
def _(): b, s = shop(); h = b.hold(s, ['A1'], 'Eva Horn'); b.buy(h, '24.00'); return no(b.buy, h, '24.00') and b.sales(s) == {'seats': 1, 'income': '24.00'}
@unsaid('a hold that ran out does not take the seats from the one who has them now')
def _(): b, s = shop(); h = b.hold(s, ['A1'], 'Eva Horn'); later(minutes=11); k = b.hold(s, ['A1'], 'Max'); return no(b.buy, h, '24.00') and b.buy(k, '24.00')
@unsaid('no money back twice')
def _(): b, s = shop(); o = sold(b, s); b.refund(o); t = sold(b, s, name='Max'); return no(b.refund, o) and b.order(t)['status'] == 'sold' and 'A1' not in b.free(s)
@unsaid('nothing is sold for a show that has begun')
def _(): b, s = shop(); h = None; NOW[0] = D.datetime(2026, 12, 11, 20, 5, tzinfo=Z); return no(b.hold, s, ['A1'], 'Eva Horn')
@unsaid('nothing is sold for a show that is called off')
def _():
    b, s = shop(); h = b.hold(s, ['A1'], 'Eva Horn'); b.cancel_show(s); return no(b.hold, s, ['B1'], 'Max') and no(b.buy, h, '24.00')
@unsaid('no show in the past, on no real day, or without a title')
def _(): b, s = shop(); return all((no(b.add_show, 'X', '2026-11-30T20:00', '10.00'), no(b.add_show, 'X', '2026-02-30T20:00', '10.00'), no(b.add_show, 'X', 'tomorrow', '10.00'), no(b.add_show, '  ', '2026-12-30T20:00', '10.00')))
@unsaid('a price is an amount in cents, and not below zero')
def _(): b, s = shop(); return all(no(b.add_show, 'X', '2026-12-30T20:00', x) for x in ('-5.00', 'free', '10.005', 'nan', ''))
@unsaid('totals are right to the cent')
def _(): b, s = shop('0.10'); o = sold(b, s, ('A1', 'A2', 'A3'), '0.30'); return b.order(o)['total'] == '0.30' and b.sales(s)['income'] == '0.30'
@unsaid('no hold without a name')
def _(): b, s = shop(); return no(b.hold, s, ['A1'], '') and no(b.hold, s, ['A1'], '   ') and len(b.free(s)) == 120
@unsaid('one seat goes to one person, also when many want it at once')
def _():
    for _ in range(4):
        NOW[0] = T0; f = db(); b = new(f); s = b.add_show('Lumpazi', '2026-12-12T19:30', '18.50')
        def one(go): x = new(f); go.wait(); return x.buy(x.hold(s, ['A1', 'A2'], 'Eva Horn'), '37.00')
        if len(at_once(6, one)) != 1 or new(f).sales(s)['seats'] != 2: return False
    return True
print(json.dumps(out))
