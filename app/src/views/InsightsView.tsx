// What was spent, what runs by itself, what was done, and what is remembered of the project.

import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { Socket } from 'socket.io-client';
import { Brain, CalendarClock, ChevronDown, ChevronRight, History, Pause, Pencil, Play, Plus, RefreshCcw, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { openSettingsAt, useAppDispatch, useAppSelector } from '../store/index.js';
import { HelpButton } from '../help/HelpButton.js';
import { DAILY, DAYS, inWords, toCron, whenOf, type Every, type When } from '../lib/schedule.js';
import { useChats } from '../lib/useChats.js';

type Api = (path: string, init?: RequestInit) => Promise<unknown>;

function useApi(): Api {
  const { backendPort, authToken } = useAppSelector((s) => s.app);
  return useCallback(async (path, init) => {
    const res = await fetch(`http://localhost:${backendPort}${path}`, {
      ...init, headers: { Authorization: `Bearer ${authToken}`, ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
    });
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
    return body;
  }, [backendPort, authToken]);
}

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What the server has at a path, read again with each `turn` while what is there stays in sight. */
function useLoaded<T>(path: string, turn: number) {
  const api = useApi();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setData((await api(path)) as T); setError(null); } catch (e) { setError(reason(e)); }
  }, [api, path]);
  useEffect(() => { void load(); }, [load, turn]);
  /** Something is done, then all is read again. */
  const act = async (work: () => Promise<unknown>): Promise<boolean> => {
    try { await work(); await load(); return true; } catch (e) { setError(reason(e)); return false; }
  };
  return { api, data, setData, error, load, act };
}

const usd = (v: number): string => (v === 0 ? '$0' : v < 0.01 ? `$${v.toFixed(4)}` : v < 1000 ? `$${v.toFixed(2)}` : `$${Math.round(v).toLocaleString('en-US')}`);
const short = (v: number): string => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v));
const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
/** A day as it is kept (YYYY-MM-DD), as people write it. */
const dayName = (date: string): string => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

const TABS = [['costs', 'Costs'], ['schedules', 'Schedules'], ['audit', 'Audit log'], ['knowledge', 'Knowledge']] as const;
type Tab = (typeof TABS)[number][0];

export function InsightsView({ socket }: { socket: Socket | null }) {
  const [tab, setTab] = useState<Tab>('costs');
  const [turn, setTurn] = useState(0);
  const step = (e: KeyboardEvent<HTMLElement>): void => {
    const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!by) return;
    const next = TABS[(TABS.findIndex(([id]) => id === tab) + by + TABS.length) % TABS.length]![0];
    setTab(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-tab='${next}']`)?.focus();
  };
  return (
    <div className="cx-page">
      <div className="cx-page-in">
        <header>
          <h1>Insights</h1>
          <button type="button" className="cx-icon" aria-label="Refresh" title="Refresh" onClick={() => setTurn(turn + 1)}><RefreshCcw size={15} /></button>
          <HelpButton context="cost-analytics" />
        </header>
        <div className="cx-pills" role="tablist" aria-label="Insights" onKeyDown={step}>
          {TABS.map(([id, label]) => <button key={id} type="button" role="tab" data-tab={id} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>{label}</button>)}
        </div>
        <div role="tabpanel" aria-label={TABS.find(([id]) => id === tab)![1]}>
          {tab === 'costs' && <Costs turn={turn} socket={socket} />}
          {tab === 'schedules' && <Schedules turn={turn} />}
          {tab === 'audit' && <Audit turn={turn} />}
          {tab === 'knowledge' && <Knowledge turn={turn} />}
        </div>
      </div>
    </div>
  );
}

function Waiting({ error, what, retry }: { error: string | null; what: string; retry: () => void }) {
  return error
    ? <div className="cx-empty" role="alert">{what} can’t be read just now: {error}<button type="button" className="cx-btn" onClick={retry}>Try again</button></div>
    : <div className="cx-empty" role="status">Reading…</div>;
}
const Failed = ({ error }: { error: string | null }) => (error ? <p className="cx-error" role="alert">{error}</p> : null);
function Nothing({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return <div className="cx-empty">{icon}<h2>{title}</h2><span>{children}</span></div>;
}

// ── Costs ──

interface Day { date: string; costUsd: number; tokens: number; runs: number }
interface CostData {
  totalCostUsd: number; totalTokens: number; totalSessions: number; totalRuns: number;
  perDay: Day[];
  topSessions: Array<{ sessionId: string; title: string; costUsd: number }>;
  budget?: { dailyBudgetUsd?: number };
}

/** The next of 1, 2, 5, 10, 20… at or above it. */
function roundUp(v: number): number {
  const ten = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 5].find((n) => v <= n * ten) ?? 10) * ten;
}

/** One column a day, in one colour. What it says exactly is in the table, one click away. */
function PerDay({ days }: { days: Day[] }) {
  const [over, setOver] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  // Drawn at the width it has, so that its words keep their size.
  const [width, setWidth] = useState(760);
  const watching = useRef<ResizeObserver>(undefined);
  const box = useCallback((el: HTMLDivElement | null) => {
    watching.current?.disconnect();
    if (!el) return;
    watching.current = new ResizeObserver(([entry]) => { if (entry) setWidth(Math.max(280, Math.round(entry.contentRect.width))); });
    watching.current.observe(el);
  }, []);

  const [left, top, bottom, height] = [52, 10, 26, 210];
  const plot = height - top - bottom;
  const most = roundUp(Math.max(...days.map((d) => d.costUsd)) || 1);
  const band = (width - left) / days.length;
  const bar = Math.min(24, Math.max(3, band - 3));
  const sum = days.reduce((n, d) => n + d.costUsd, 0);
  const shown = over === null ? undefined : days[over];
  return (
    <section className="cx-card">
      <div className="cx-card-head">
        <h2>Spent in the last {days.length} days</h2><strong>{usd(sum)}</strong>
        <button type="button" className="cx-link" onClick={() => setAsTable(!asTable)}>{asTable ? 'Chart' : 'Table'}</button>
      </div>
      {asTable ? (
        <div className="cx-tall">
          <table className="cx-table">
            <thead><tr><th>Day</th><th>Spent</th><th>Tokens</th><th>Runs</th></tr></thead>
            <tbody>{[...days].reverse().map((d) => <tr key={d.date}><td>{dayName(d.date)}</td><td>{usd(d.costUsd)}</td><td>{short(d.tokens)}</td><td>{d.runs}</td></tr>)}</tbody>
          </table>
        </div>
      ) : (
        <div ref={box} className="cx-chart" onMouseLeave={() => setOver(null)}>
          <svg width={width} height={height} role="img" aria-label={`Spent per day in the last ${days.length} days, ${usd(sum)} in all. The table has each day.`}>
            {[0, most / 2, most].map((v) => {
              const y = top + plot - (v / most) * plot;
              return <g key={v}><line x1={left} x2={width} y1={y} y2={y} /><text x={left - 8} y={y + 4} textAnchor="end">{usd(v)}</text></g>;
            })}
            {days.map((d, i) => {
              const h = (d.costUsd / most) * plot;
              const [x, y, r, floor] = [left + i * band + (band - bar) / 2, top + plot - h, Math.min(4, bar / 2, h), top + plot];
              return (
                <g key={d.date} onMouseEnter={() => setOver(i)}>
                  <rect x={left + i * band} y={top} width={band} height={plot} fill="transparent" />
                  {h > 0 && <path className={over !== null && over !== i ? 'is-back' : undefined} d={`M${x} ${floor}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + bar - r}Q${x + bar} ${y} ${x + bar} ${y + r}V${floor}Z`} />}
                </g>
              );
            })}
            {[0, Math.floor(days.length / 2), days.length - 1].map((i, n) => days[i] && (
              <text key={i} x={n === 2 ? width : left + i * band + (n ? band / 2 : 0)} y={height - 6} textAnchor={n === 0 ? 'start' : n === 1 ? 'middle' : 'end'}>{n === 2 ? 'Today' : dayName(days[i].date)}</text>
            ))}
          </svg>
          {shown && <div className="cx-tip" style={{ left: Math.min(width - 90, Math.max(90, left + over! * band + band / 2)) }}><b>{usd(shown.costUsd)}</b> {dayName(shown.date)} · {plural(shown.runs, 'run')} · {short(shown.tokens)} tokens</div>}
        </div>
      )}
    </section>
  );
}

function Costs({ turn, socket }: { turn: number; socket: Socket | null }) {
  const dispatch = useAppDispatch();
  const { openChat } = useChats(socket);
  const chats = useAppSelector((s) => s.app.sessions);
  const { data, error, load } = useLoaded<CostData>('/api/costs', turn);
  if (!data) return <Waiting error={error} what="What was spent" retry={() => void load()} />;
  const today = data.perDay.at(-1)?.costUsd ?? 0;
  const limit = data.budget?.dailyBudgetUsd;
  const part = limit ? Math.min(100, (today / limit) * 100) : 0;
  const most = Math.max(...data.topSessions.map((s) => s.costUsd), 0);
  return (
    <>
      <Failed error={error} />
      <PerDay days={data.perDay} />
      <section className="cx-card">
        <div className="cx-card-head">
          <h2>Today</h2><strong>{limit ? `${usd(today)} of ${usd(limit)}` : usd(today)}</strong>
          <button type="button" className="cx-link" onClick={() => dispatch(openSettingsAt('budget'))}>{limit ? 'Change the limit' : 'Set a daily limit'}</button>
        </div>
        {!!limit && <div className={`cx-meter${part >= 100 ? ' is-full' : part >= 80 ? ' is-near' : ''}`} role="meter" aria-label="Used of today’s limit" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(part)}><div style={{ width: `${part}%` }} /></div>}
      </section>
      <dl className="cx-stats">
        {([['Spent in all', usd(data.totalCostUsd)], ['Tokens', short(data.totalTokens)], ['Chats', data.totalSessions.toLocaleString('en-US')], ['Runs', data.totalRuns.toLocaleString('en-US')]] as const)
          .map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
      </dl>
      {data.topSessions.length > 0 && (
        <section className="cx-card">
          <div className="cx-card-head"><h2>What cost most</h2></div>
          {data.topSessions.map((s) => {
            const chat = chats.find((c) => c.sessionId === s.sessionId);
            const inside = <><span className="cx-name">{s.title || 'Chat without a name'}</span><span className="cx-share"><i style={{ width: `${Math.max(1.5, (s.costUsd / most) * 100)}%` }} /></span><span className="cx-sum">{usd(s.costUsd)}</span></>;
            return chat ? <button key={s.sessionId} type="button" className="cx-row" title="Open this chat" onClick={() => void openChat(chat)}>{inside}</button> : <div key={s.sessionId} className="cx-row is-still">{inside}</div>;
          })}
        </section>
      )}
    </>
  );
}

// ── Schedules ──

interface Schedule { id: string; name: string; cronExpression: string; prompt: string; enabled: boolean; lastRun?: string }
const EVERY: ReadonlyArray<[Every, string]> = [['hour', 'Every hour'], ['day', 'Every day'], ['weekdays', 'Monday to Friday'], ['week', 'Every week'], ['other', 'Something else (cron)']];

function ScheduleForm({ of, save, close }: { of?: Schedule; save: (task: { name: string; cronExpression: string; prompt: string }) => Promise<boolean>; close: () => void }) {
  const [name, setName] = useState(of?.name ?? '');
  const [prompt, setPrompt] = useState(of?.prompt ?? '');
  const [when, setWhen] = useState<When>(of ? whenOf(of.cronExpression) : DAILY);
  const [saving, setSaving] = useState(false);
  const cronExpression = toCron(when);
  const ready = !!(name.trim() && prompt.trim() && cronExpression) && !saving;
  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!ready) return;
    setSaving(true);
    if (await save({ name: name.trim(), cronExpression, prompt: prompt.trim() })) close(); else setSaving(false);
  };
  return (
    <form className="cx-card cx-form" aria-label={of ? `Change ${of.name}` : 'New scheduled task'} onSubmit={(e) => void submit(e)}>
      <label>What it should do<textarea autoFocus rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Sum up yesterday’s commits, and say what looks risky." /></label>
      <div>
        <label>Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Commits of yesterday" /></label>
        <label>How often<select value={when.every} onChange={(e) => setWhen({ ...when, every: e.target.value as Every, cron: cronExpression })}>{EVERY.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        {when.every === 'week' && <label>On<select value={when.day} onChange={(e) => setWhen({ ...when, day: Number(e.target.value) })}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></label>}
        {['day', 'weekdays', 'week'].includes(when.every) && <label>At<input type="time" required value={when.at} onChange={(e) => { if (e.target.value) setWhen({ ...when, at: e.target.value }); }} /></label>}
        {when.every === 'other' && <label>Cron expression<input className="is-mono" value={when.cron} onChange={(e) => setWhen({ ...when, cron: e.target.value })} placeholder="0 9 1 * *" /></label>}
      </div>
      <p>It runs by this computer’s clock, while Cascade is open. Nobody is there to ask then, so it may use every tool, commands included: say exactly what it should do.</p>
      <footer><button type="button" className="cx-btn" onClick={close}>Cancel</button><button type="submit" className="cx-btn is-main" disabled={!ready}>{saving ? 'Saving…' : of ? 'Save' : 'Schedule it'}</button></footer>
    </form>
  );
}

function Schedules({ turn }: { turn: number }) {
  const { api, data, error, load, act } = useLoaded<Schedule[]>('/api/schedules', turn);
  /** The one being changed, or a new one. */
  const [open, setOpen] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  if (!data) return <Waiting error={error} what="The scheduled tasks" retry={() => void load()} />;
  const put = (id: string, body: object) => act(() => api(`/api/schedules/${id}`, { method: 'PUT', body: JSON.stringify(body) }));
  const add = <button type="button" className="cx-btn is-main" onClick={() => setOpen('new')}><Plus size={15} /> New scheduled task</button>;
  return (
    <>
      <Failed error={error} />
      {open === 'new' && <ScheduleForm save={(task) => act(() => api('/api/schedules', { method: 'POST', body: JSON.stringify(task) }))} close={() => setOpen(null)} />}
      {data.length === 0 && open !== 'new' && <div className="cx-empty"><CalendarClock size={26} /><h2>Nothing is scheduled</h2><span>Cascade can do something every hour, day or week by itself, while it is open.</span>{add}</div>}
      {data.length > 0 && open !== 'new' && <div className="cx-page-bar"><p>These run by themselves, by this computer’s clock, while Cascade is open.</p>{add}</div>}
      {data.map((s) => (open === s.id ? <ScheduleForm key={s.id} of={s} save={(task) => put(s.id, task)} close={() => setOpen(null)} /> : (
        <section key={s.id} className={`cx-card cx-task${s.enabled ? '' : ' is-paused'}`} aria-label={s.name}>
          <div>
            <h2>{s.name}</h2>
            <p className="cx-name">{s.prompt}</p>
            <small>{s.enabled ? inWords(s.cronExpression) : `Paused. ${inWords(s.cronExpression)}`}{s.lastRun ? ` · last ran ${new Date(s.lastRun).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : ' · not run yet'}</small>
          </div>
          {asking === s.id ? (
            <span className="cx-sure" role="alertdialog" aria-label={`Delete ${s.name}?`}>Delete it?
              <button type="button" className="cx-btn is-no" autoFocus onClick={() => { setAsking(null); void act(() => api(`/api/schedules/${s.id}`, { method: 'DELETE' })); }}>Delete</button>
              <button type="button" className="cx-btn" onClick={() => setAsking(null)}>Keep</button>
            </span>
          ) : (
            <span>
              <button type="button" className="cx-icon" aria-label={s.enabled ? 'Pause' : 'Go on'} title={s.enabled ? 'Pause' : 'Go on'} onClick={() => void put(s.id, { enabled: !s.enabled })}>{s.enabled ? <Pause size={15} /> : <Play size={15} />}</button>
              <button type="button" className="cx-icon" aria-label="Change" title="Change" onClick={() => setOpen(s.id)}><Pencil size={15} /></button>
              <button type="button" className="cx-icon" aria-label="Delete" title="Delete" onClick={() => setAsking(s.id)}><Trash2 size={15} /></button>
            </span>
          )}
        </section>
      )))}
    </>
  );
}

// ── Audit log ──

interface AuditEntry { id: string; timestamp: string; eventType: string; tierId: string; payload: string }
interface Checked { ok: boolean; entries: number; firstBadRow?: number }
const pretty = (payload: string): string => { try { return JSON.stringify(JSON.parse(payload), null, 2); } catch { return payload; } };

function Audit({ turn }: { turn: number }) {
  const { api, data, error, load, act } = useLoaded<{ total: number; entries: AuditEntry[] }>('/api/audit-chain?limit=200', turn);
  const [open, setOpen] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked | 'busy' | null>(null);
  if (!data) return <Waiting error={error} what="The audit log" retry={() => void load()} />;
  if (!data.entries.length) return <Nothing icon={<ShieldCheck size={26} />} title="Nothing has been done yet">What the agents do is written down here, step by step.</Nothing>;
  const check = async (): Promise<void> => {
    setChecked('busy');
    let found: Checked | null = null;
    await act(async () => { found = (await api('/api/audit/verify')) as Checked; });
    setChecked(found);
  };
  return (
    <>
      <Failed error={error} />
      <div className="cx-page-bar">
        <p>Every step of every run. Each entry is sealed with the one before it, so a change to any of them can be found.</p>
        <button type="button" className="cx-btn" disabled={checked === 'busy'} onClick={() => void check()}><ShieldCheck size={15} /> {checked === 'busy' ? 'Checking…' : 'Check it'}</button>
      </div>
      {checked && checked !== 'busy' && (
        <p className={`cx-verdict${checked.ok ? '' : ' is-bad'}`} role="status">{checked.ok ? <ShieldCheck size={16} /> : <ShieldAlert size={16} />}
          {checked.ok ? `Nothing was changed: all ${plural(checked.entries, 'entry', 'entries')} are as they were written.` : `Entry ${checked.firstBadRow} of ${checked.entries} is not as it was written. It, or one before it, was changed or removed.`}</p>
      )}
      <section className="cx-card cx-list">
        {data.entries.map((e) => (
          <div key={e.id}>
            <button type="button" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)}>
              {open === e.id ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <time dateTime={e.timestamp}>{new Date(e.timestamp).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' })}</time>
              <b>{e.eventType.replace(/[_:]/g, ' ')}</b><span className="cx-name">{e.tierId}</span>
            </button>
            {open === e.id && <pre>{pretty(e.payload)}</pre>}
          </div>
        ))}
      </section>
      {data.total > data.entries.length && <p className="cx-quiet">The last {data.entries.length} of {plural(data.total, 'entry', 'entries')}.</p>}
    </>
  );
}

// ── Knowledge ──

interface Fact { entity: string; relation: string; value: string; sourceWorker: string; timestamp: string }
interface Before { value: string; validFrom: string; validTo: string; change: string }
const keyOf = (f: Fact): string => `${f.entity}|${f.relation}`;

/** What the runs have learned of the project. The planner reads it, so what is wrong here goes into every plan. */
function Knowledge({ turn }: { turn: number }) {
  const { api, data, error, load, act } = useLoaded<{ facts: Fact[] }>('/api/knowledge', turn);
  const [query, setQuery] = useState('');
  const [asking, setAsking] = useState(false);
  const [past, setPast] = useState<{ of: string; list: Before[] } | null>(null);
  if (!data) return <Waiting error={error} what="What Cascade knows of this project" retry={() => void load()} />;
  if (!data.facts.length) return <><Failed error={error} /><Nothing icon={<Brain size={26} />} title="Nothing is known of this project yet">What the agents find out while they work is kept here, and used in later plans.</Nothing></>;
  const wanted = query.trim().toLowerCase();
  const shown = data.facts.filter((f) => !wanted || `${f.entity} ${f.relation} ${f.value}`.toLowerCase().includes(wanted));
  const send = (path: string, method: string, body: object) => act(() => api(path, { method, body: JSON.stringify(body) }));
  const look = async (f: Fact): Promise<void> => {
    if (past?.of === keyOf(f)) { setPast(null); return; }
    await act(async () => {
      const { history } = (await api(`/api/knowledge/fact/history?entity=${encodeURIComponent(f.entity)}&relation=${encodeURIComponent(f.relation)}`)) as { history?: Before[] };
      setPast({ of: keyOf(f), list: history ?? [] });
    });
  };
  return (
    <>
      <Failed error={error} />
      <div className="cx-page-bar">
        <p>What the agents found out about this project. It is used in every plan, so take out what is wrong.</p>
        {asking ? (
          <span className="cx-sure" role="alertdialog" aria-label="Forget everything?">Forget all {data.facts.length}?
            <button type="button" className="cx-btn is-no" autoFocus onClick={() => { setAsking(false); void send('/api/knowledge', 'DELETE', {}); }}>Forget</button>
            <button type="button" className="cx-btn" onClick={() => setAsking(false)}>Keep</button>
          </span>
        ) : <button type="button" className="cx-btn" onClick={() => setAsking(true)}>Forget all…</button>}
      </div>
      <input className="cx-search" type="search" aria-label="Search what is known" placeholder={`Search ${plural(data.facts.length, 'fact')}`} value={query} onChange={(e) => setQuery(e.target.value)} />
      {shown.length === 0 ? <p className="cx-quiet">Nothing with “{query}” in it.</p> : (
        <section className="cx-card cx-list">
          {shown.map((f) => (
            <div key={keyOf(f)}>
              <div className="cx-fact">
                <p><b>{f.entity}</b> <span>{f.relation}</span> {f.value}</p>
                <time dateTime={f.timestamp} title={new Date(f.timestamp).toLocaleString()}>{new Date(f.timestamp).toLocaleDateString()}</time>
                <button type="button" className="cx-icon" aria-label={`What was known before of ${f.entity}`} title="What was known before" aria-expanded={past?.of === keyOf(f)} onClick={() => void look(f)}><History size={14} /></button>
                <button type="button" className="cx-icon" aria-label={`Forget this of ${f.entity}`} title="Forget this" onClick={() => void send('/api/knowledge/fact', 'DELETE', { entity: f.entity, relation: f.relation })}><Trash2 size={14} /></button>
              </div>
              {past?.of === keyOf(f) && (past.list.length === 0 ? <p className="cx-quiet">It has never been anything else.</p> : past.list.map((h) => (
                <div key={h.validFrom} className="cx-fact is-past">
                  <p>{h.value}</p><time dateTime={h.validTo}>until {new Date(h.validTo).toLocaleDateString()}</time>
                  <button type="button" className="cx-btn" onClick={() => { setPast(null); void send('/api/knowledge/fact/restore', 'POST', { entity: f.entity, relation: f.relation, validFrom: h.validFrom }); }}>Take this again</button>
                </div>
              )))}
            </div>
          ))}
        </section>
      )}
    </>
  );
}
