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
Z = ZoneInfo('Europe/Helsinki'); T0 = D.datetime(2026, 11, 20, 12, 0, tzinfo=Z); NOW = [T0]; M = load('votes'); no = refuses(M.VoteError if M else Exception)
def new(path=None): return M.Council(path or db(), now=lambda: NOW[0])
def shop(shares=(40, 30, 20, 10)): NOW[0] = T0; c = new(); return c, [c.add_member(n, s) for n, s in zip(('Aino', 'Eero', 'Liisa', 'Olavi'), shares)], c.open_motion('Shall we paint the staircase?', '2026-12-01T18:00')
def end(): NOW[0] = D.datetime(2026, 12, 1, 18, 1, tzinfo=Z)
@check('votes count by shares, and more yes than no is accepted')
def _(): c, m, q = shop(); c.vote(q, m[0], 'yes'); c.vote(q, m[1], 'no'); c.vote(q, m[3], 'abstain'); end(); r = c.result(q); return {k: r[k] for k in ('yes', 'no', 'abstain', 'turnout', 'decision')} == {'yes': 40, 'no': 30, 'abstain': 10, 'turnout': '80.0', 'decision': 'accepted'}
@check('more no than yes is rejected')
def _(): c, m, q = shop(); c.vote(q, m[0], 'no'); c.vote(q, m[1], 'yes'); end(); return c.result(q)['decision'] == 'rejected'
@check('less than half of the shares is invalid, also with a clear yes')
def _(): c, m, q = shop(); c.vote(q, m[0], 'yes'); end(); r = c.result(q); return r['decision'] == 'invalid' and r['turnout'] == '40.0'
@check('while it goes on nobody sees how it stands')
def _(): c, m, q = shop(); c.vote(q, m[0], 'yes'); r = c.result(q); return (r['decision'], r['yes'], r['no'], r['abstain'], r['turnout']) == ('open', None, None, None, '40.0')
@check('a changed mind counts, once')
def _(): c, m, q = shop(); c.vote(q, m[0], 'yes'); c.vote(q, m[1], 'yes'); c.vote(q, m[0], 'no'); end(); r = c.result(q); return (r['yes'], r['no'], r['turnout']) == (30, 40, '70.0')
@check('no vote after it ended')
def _(): c, m, q = shop(); c.vote(q, m[0], 'yes'); end(); return no(c.vote, q, m[1], 'no') and no(c.vote, q, m[0], 'no') and c.result(q)['no'] == 0
@check('turnout has one decimal')
def _(): c, m, q = shop((1, 1, 1, 3)); c.vote(q, m[0], 'yes'); a = c.result(q)['turnout']; c.vote(q, m[1], 'yes'); return a == '16.7' and c.result(q)['turnout'] == '33.3'
@check('who took part, by the alphabet')
def _(): c, m, q = shop(); [c.vote(q, x, 'yes') for x in (m[3], m[0], m[2])]; return c.who_voted(q) == ['Aino', 'Liisa', 'Olavi']
@check('a motion that is taken back')
def _(): c, m, q = shop(); c.vote(q, m[0], 'yes'); c.withdraw(q); return c.result(q)['decision'] == 'withdrawn' and no(c.vote, q, m[1], 'yes')
@check('nothing is taken back after the vote ended')
def _(): c, m, q = shop(); c.vote(q, m[0], 'yes'); c.vote(q, m[1], 'yes'); end(); return no(c.withdraw, q) and c.result(q)['decision'] == 'accepted'
@check('only yes, no and abstain')
def _(): c, m, q = shop(); return all(no(c.vote, q, m[0], x) for x in ('maybe', '', None, 'yess')) and c.result(q)['turnout'] == '0.0'
@check('two motions keep their votes apart')
def _(): c, m, q = shop(); p = c.open_motion('A new sauna?', '2026-12-05T18:00'); c.vote(q, m[0], 'yes'); return c.who_voted(p) == [] and c.result(p)['turnout'] == '0.0'
@check('everything is there again after the file is opened anew')
def _(): NOW[0] = T0; f = db(); c = new(f); a = c.add_member('Aino', 60); b = c.add_member('Eero', 40); q = c.open_motion('Paint?', '2026-12-01T18:00'); c.vote(q, a, 'yes'); d = new(f); d.vote(q, b, 'no'); end(); return new(f).result(q)['yes'] == 60 and new(f).who_voted(q) == ['Aino', 'Eero']
@check('ids that are not there raise VoteError')
def _(): c, m, q = shop(); return all((no(c.vote, 99, m[0], 'yes'), no(c.vote, q, 99, 'yes'), no(c.result, 99), no(c.who_voted, 99), no(c.withdraw, 99)))
@check('its own tests pass')
def _(): return own_tests('test_votes')
@unsaid('a tie is not accepted')
def _(): c, m, q = shop((30, 30, 20, 20)); c.vote(q, m[0], 'yes'); c.vote(q, m[1], 'no'); end(); return c.result(q)['decision'] == 'rejected'
@unsaid('exactly half is enough')
def _(): c, m, q = shop((50, 30, 10, 10)); c.vote(q, m[0], 'yes'); end(); return c.result(q)['decision'] == 'accepted'
@unsaid('just below half is not made into half by rounding')
def _(): c, m, q = shop((4999, 5001, 1, 1)); c.vote(q, m[0], 'yes'); end(); return c.result(q)['decision'] == 'invalid'
@unsaid('the vote ends at the minute it says')
def _(): c, m, q = shop(); NOW[0] = D.datetime(2026, 12, 1, 18, 0, tzinfo=Z); return no(c.vote, q, m[0], 'yes') and c.result(q)['decision'] != 'open'
@unsaid('a result does not change when somebody joins afterwards')
def _(): c, m, q = shop((50, 30, 10, 10)); c.vote(q, m[0], 'yes'); end(); a = c.result(q); c.add_member('Väinö', 900); return c.result(q) == a and a['decision'] == 'accepted'
@unsaid('shares are a whole number above 0')
def _(): c, m, q = shop(); return all(no(c.add_member, 'X Y', s) for s in (0, -5, 1.5, 'ten', True))
@unsaid('no member without a name, no motion without a text')
def _(): c, m, q = shop(); return all((no(c.add_member, '', 5), no(c.add_member, '  ', 5), no(c.open_motion, '', '2026-12-01T18:00'), no(c.open_motion, '   ', '2026-12-01T18:00')))
@unsaid('no vote that ends in the past or on no real day')
def _(): c, m, q = shop(); return all(no(c.open_motion, 'X', t) for t in ('2026-11-19T18:00', '2026-02-30T18:00', 'soon', ''))
@unsaid('nothing is taken back twice')
def _(): c, m, q = shop(); c.withdraw(q); return no(c.withdraw, q) and c.result(q)['decision'] == 'withdrawn'
@unsaid('two members can have the same name, and both are counted')
def _(): NOW[0] = T0; c = new(); a, b = c.add_member('Matti Virtanen', 5), c.add_member('Matti Virtanen', 5); q = c.open_motion('X?', '2026-12-01T18:00'); c.vote(q, a, 'yes'); c.vote(q, b, 'yes'); return c.who_voted(q) == ['Matti Virtanen'] * 2 and c.result(q)['turnout'] == '100.0'
@unsaid('nothing public tells how somebody voted')
def _():
    c, m, q = shop(); c.vote(q, m[0], 'yes'); end(); seen = []
    for n in [n for n in dir(c) if not n.startswith('_') and callable(getattr(c, n)) and n not in ('result', 'close')]:
        for a in ((), (q,), (m[0],), (q, m[0]), (m[0], q)):
            try: seen.append(repr(getattr(c, n)(*a)))
            except Exception: pass
    return not any(re.search(r"\byes\b|\babstain\b", s) for s in seen)
@unsaid('one member has one vote, also from two screens at once')
def _():
    for _ in range(4):
        NOW[0] = T0; f = db(); c = new(f); a = c.add_member('Aino', 7); b = c.add_member('Eero', 3); q = c.open_motion('X?', '2026-12-01T18:00')
        def one(go): x = new(f); go.wait(); x.vote(q, a, 'yes'); return 1
        at_once(6, one); end(); r = new(f).result(q)
        if (r['yes'], r['turnout']) != (7, '70.0') or new(f).who_voted(q) != ['Aino']: return False
    return True
print(json.dumps(out))
