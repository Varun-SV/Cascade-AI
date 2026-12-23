import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { AnimatePresence, motion } from 'framer-motion';
import {
  SquarePen, Search, Folder, Sparkles, Trash2, PanelLeftClose, ChevronsUpDown,
  Settings, Brain, Plug, KeyRound, Upload, MonitorSmartphone, Gem, BookOpen, LogOut, ChartColumn, X, Plus, CalendarClock, ChevronLeft,
} from 'lucide-react';
import UsageMeter from './UsageMeter.js';
import CascadeMark from '../components/CascadeMark.js';
import Menu, { type MenuItem } from '../components/Menu.js';
import TierMix from './TierMix.js';
import PhoneChatRow from './PhoneChatRow.js';
import AccountSheet, { Avatar } from './AccountSheet.js';
import { deleteConversation, fetchUsage, importConversation, importMemories, searchConversations, type Project, type UsageInfo } from '../lib/api.js';
import { groupByDay } from '../lib/chatGroups.js';
import { toast } from '../lib/toast.js';
import type { CloudConversation, CloudUser } from '../lib/types.js';

interface Props {
  user: CloudUser;
  conversations: CloudConversation[];
  activeConversationId: string | undefined;
  /** The chats a run is working in right now, each marked with a pulsing dot. */
  runningConversationIds?: string[];
  contextTokens: number;
  contextWindow: number;
  lastTokens: number;
  usageRefreshSignal: unknown;
  /** Opens the chat search (⌘K / Ctrl+K reaches it from anywhere). */
  searchRequest?: number;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  onClose: () => void;
  onOpenSettings: () => void;
  onOpenFiles: () => void;
  onOpenSkills: () => void;
  onOpenMemory: () => void;
  onOpenConnectors: () => void;
  onOpenKeys: () => void;
  onOpenContinue: () => void;
  onOpenUpgrade: () => void;
  /** Opens the spend & savings report. */
  onOpenSpend: () => void;
  onLogout: () => void;
  /** Called after a chat is deleted so the parent can update its list/active id. */
  onDeleted: (id: string) => void;
  /** Called after chats/memories are imported so the parent can reload. */
  onImported: () => void;
  /** Renames a chat; a phone row offers it on a swipe or a long press. */
  onRename?: (id: string, title: string) => void | Promise<void>;
  projects?: Project[];
  /** The project whose chats are listed, in place of all of them; New chat starts one in it. */
  project?: Project | undefined;
  /** That project's chats, once they are here. */
  projectChats?: CloudConversation[] | null;
  onOpenProject?: (id: string | null) => void;
  /** Opens a project's settings, or those of a new one. */
  onEditProject?: (project: Project | null) => void;
  onOpenSchedules?: () => void;
  /**
   * The phone layout: a New chat button, a search box that is always there, chats that
   * swipe for Rename and Delete, and the account in a bottom sheet instead of a menu.
   */
  compact?: boolean;
}

export default function ConversationSidebar({
  user, conversations, activeConversationId, runningConversationIds = [],
  contextTokens, contextWindow, lastTokens, usageRefreshSignal, searchRequest,
  onSelect, onNewChat, onClose, onOpenSettings, onOpenFiles, onOpenSkills, onOpenMemory,
  onOpenConnectors, onOpenKeys, onOpenContinue, onOpenUpgrade, onOpenSpend, onLogout, onDeleted, onImported,
  onRename, compact = false, projects = [], project, projectChats, onOpenProject, onEditProject, onOpenSchedules,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [usage, setUsage] = useState<UsageInfo | null>(null);
  // The server's answer for the current query: it searches every chat, where
  // `conversations` is only the most recent page. It holds for the list it was
  // asked against — a rename or delete anywhere (the top bar's too) makes a new
  // list, and the search is asked again.
  const [found, setFound] = useState<{
    query: string; basis: CloudConversation[]; conversations: CloudConversation[]; hasMore: boolean;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [accountAnchor, setAccountAnchor] = useState<HTMLElement | null>(null);
  const [accountSheet, setAccountSheet] = useState(false);
  // The phone row swiped open to show Rename and Delete; one at a time.
  const [swiped, setSwiped] = useState<string | null>(null);

  useEffect(() => {
    fetchUsage().then(setUsage).catch(() => setUsage(null));
  }, [usageRefreshSignal]);

  useEffect(() => {
    if (!searchRequest) return;
    setSearching(true);
    // Focus after the input mounts.
    requestAnimationFrame(() => searchRef.current?.focus());
  }, [searchRequest]);

  async function remove(id: string) {
    try {
      await deleteConversation(id);
      onDeleted(id);
      // At once, without waiting for the search to be asked again.
      setFound((f) => (f ? { ...f, conversations: f.conversations.filter((c) => c.id !== id) } : f));
    } catch { toast('Could not delete that chat.'); }
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const data = JSON.parse(await f.text()) as { sessions?: unknown[]; memories?: unknown[] };
      let chats = 0;
      let mems = 0;
      for (const s of Array.isArray(data.sessions) ? data.sessions.slice(0, 100) : []) {
        const sess = s as { title?: string; messages?: Array<{ role?: string; content?: string }> };
        const messages = (sess.messages ?? [])
          .map((m) => ({ role: String(m.role ?? 'user'), content: String(m.content ?? '') }))
          .filter((m) => m.content.trim());
        if (messages.length) { await importConversation({ title: sess.title ?? null, skillId: null, messages }); chats++; }
      }
      if (Array.isArray(data.memories)) mems = (await importMemories(data.memories as Array<string | { content: string }>)).imported;
      toast(chats || mems ? `Imported ${chats} chat${chats === 1 ? '' : 's'}${mems ? `, ${mems} memor${mems === 1 ? 'y' : 'ies'}` : ''}.` : 'Nothing to import in that file.');
      if (chats) onImported();
    } catch {
      toast('That file could not be imported.');
    }
  }

  const q = query.trim().toLowerCase();
  useEffect(() => {
    if (!q) { setFound(null); return; }
    let current = true;
    // A pause in typing, not every keystroke, reaches the server.
    const timer = setTimeout(() => {
      searchConversations(q)
        .then((r) => { if (current) setFound({ query: q, basis: conversations, conversations: r.conversations, hasMore: r.hasMore }); })
        .catch(() => { /* the recent page's matches stay on screen */ });
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [q, conversations]);
  const answered = found && found.query === q && found.basis === conversations ? found : null;

  async function loadMore() {
    if (!answered || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await searchConversations(q, answered.conversations.at(-1));
      setFound((f) => {
        if (f !== answered) return f; // the query or the list moved on meanwhile
        const have = new Set(f.conversations.map((c) => c.id));
        return { ...f, conversations: [...f.conversations, ...r.conversations.filter((c) => !have.has(c.id))], hasMore: r.hasMore };
      });
    } catch {
      toast('Could not load more results.');
    } finally {
      setLoadingMore(false);
    }
  }

  // The recent page's matches show at once; the full search replaces them when it answers.
  // A conversation whose run just ended swaps its pulsing dot for a check that
  // draws itself, then settles back to a plain row.
  const prevRunning = useRef<string[]>(runningConversationIds);
  // Rows present on first paint appear as they are; later ones slide in.
  const listed = useRef(false);
  useEffect(() => { listed.current = true; }, []);
  const [justDone, setJustDone] = useState<string[]>([]);
  // One expiry timer PER conversation, owned by a ref rather than by the
  // effect's cleanup: the running set changes whenever any run starts (App
  // even passes a fresh [] while idle), and clearing the timer on every change
  // left a finished run's check stuck on screen if another run began within
  // its 2.6 s.
  const doneTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const ended = prevRunning.current.filter((id) => !runningConversationIds.includes(id));
    prevRunning.current = runningConversationIds;
    if (ended.length === 0) return;
    setJustDone((d) => [...d.filter((id) => !ended.includes(id)), ...ended]);
    for (const id of ended) {
      const timers = doneTimers.current;
      clearTimeout(timers.get(id));
      timers.set(id, setTimeout(() => {
        timers.delete(id);
        setJustDone((d) => d.filter((x) => x !== id));
      }, 2600));
    }
  }, [runningConversationIds]);
  useEffect(() => {
    const timers = doneTimers.current;
    return () => { timers.forEach(clearTimeout); timers.clear(); };
  }, []);

  const shown = !q
    // A chat in a project is listed there, not among the others.
    ? project ? projectChats ?? [] : conversations.filter((c) => !c.projectId || !projects.some((p) => p.id === c.projectId))
    : answered
      ? answered.conversations
      : conversations.filter((c) => (c.title ?? '').toLowerCase().includes(q));
  const name = user.name ?? user.email ?? 'Signed in';
  const atLimit = usage ? usage.dailyRuns >= usage.dailyRunLimit : false;
  const plan = usage?.plan ? usage.plan.charAt(0).toUpperCase() + usage.plan.slice(1) : null;

  const accountItems: MenuItem[] = [
    {
      kind: 'custom',
      key: 'usage',
      render: (
        <div className="px-2 pb-1">
          <UsageMeter contextTokens={contextTokens} contextWindow={contextWindow} lastRunTokens={lastTokens} refreshSignal={usageRefreshSignal} />
          <TierMix refreshSignal={usageRefreshSignal} />
        </div>
      ),
    },
    { kind: 'action', label: 'Spend & savings', icon: <ChartColumn size={15} />, onSelect: onOpenSpend },
    { kind: 'separator' },
    { kind: 'action', label: 'Settings', icon: <Settings size={15} />, onSelect: onOpenSettings },
    { kind: 'action', label: 'Memory', icon: <Brain size={15} />, onSelect: onOpenMemory },
    { kind: 'action', label: 'Connectors', icon: <Plug size={15} />, onSelect: onOpenConnectors },
    { kind: 'action', label: 'API keys', icon: <KeyRound size={15} />, onSelect: onOpenKeys },
    { kind: 'action', label: 'Files', icon: <Folder size={15} />, onSelect: onOpenFiles },
    { kind: 'action', label: 'Import chats or memories', icon: <Upload size={15} />, onSelect: () => fileRef.current?.click() },
    { kind: 'action', label: 'Continue on another device', icon: <MonitorSmartphone size={15} />, onSelect: onOpenContinue },
    { kind: 'action', label: 'Upgrade', icon: <Gem size={15} />, onSelect: onOpenUpgrade },
    { kind: 'action', label: 'Documentation', icon: <BookOpen size={15} />, onSelect: () => window.open('/docs', '_blank', 'noopener') },
    { kind: 'separator' },
    { kind: 'action', label: 'Sign out', icon: <LogOut size={15} />, onSelect: onLogout },
  ];

  const nav = 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[14px] text-ink-50 hover:bg-elev/[0.05]';

  // The running dot, or the check a just-finished run draws, at the end of a row.
  function markFor({ id, unseen }: CloudConversation) {
    return (
      <AnimatePresence initial={false} mode="popLayout">
        {runningConversationIds.includes(id) ? (
          <motion.span
            key="running"
            title="Working"
            className="mr-1.5 h-[7px] w-[7px] shrink-0 animate-pulse rounded-full bg-accent-500"
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            exit={{ scale: 0 }}
          />
        ) : unseen && id !== activeConversationId ? (
          <motion.span key="unseen" role="img" aria-label="New answer" title="New answer" className="mr-1.5 h-[7px] w-[7px] shrink-0 rounded-full bg-accent-500" initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }} />
        ) : justDone.includes(id) ? (
          <motion.svg
            key="done"
            width="12"
            height="12"
            viewBox="0 0 12 12"
            className="mr-1 shrink-0"
            initial={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            aria-label="Finished"
            role="img"
          >
            <motion.path
              d="M2 6.5 5 9l5-6"
              fill="none"
              stroke="rgb(var(--c-t3))"
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 0.4, ease: 'easeOut' }}
            />
          </motion.svg>
        ) : null}
      </AnimatePresence>
    );
  }

  function row(c: CloudConversation) {
    const active = c.id === activeConversationId;
    const title = c.title ?? 'Untitled conversation';
    if (compact) {
      return (
        <motion.div
          key={c.id}
          layout="position"
          initial={listed.current ? { opacity: 0, x: -12 } : false}
          animate={{ opacity: 1, x: 0 }}
          transition={{ type: 'spring', stiffness: 420, damping: 32 }}
        >
          <PhoneChatRow
            title={title}
            active={active}
            open={swiped === c.id}
            onOpenChange={(open) => setSwiped((s) => (open ? c.id : s === c.id ? null : s))}
            onSelect={() => onSelect(c.id)}
            onRename={(next) => onRename?.(c.id, next)}
            onDelete={() => void remove(c.id)}
            mark={markFor(c)}
          />
        </motion.div>
      );
    }
    return (
      <motion.div
        key={c.id}
        layout="position"
        initial={listed.current ? { opacity: 0, x: -12 } : false}
        animate={{ opacity: 1, x: 0 }}
        transition={{ type: 'spring', stiffness: 420, damping: 32 }}
        className={clsx(
          'group flex items-center rounded-lg',
          active ? 'bg-sunk text-ink-50' : 'text-ink-300 hover:bg-elev/[0.05] hover:text-ink-50',
        )}
      >
        <button
          type="button"
          onClick={() => onSelect(c.id)}
          aria-current={active ? 'page' : undefined}
          className="min-w-0 flex-1 truncate px-2.5 py-[7px] text-left text-[13.5px]"
          title={title}
        >
          {title}
        </button>
        {markFor(c)}
        <button
          type="button"
          aria-label="Delete chat"
          onClick={() => void remove(c.id)}
          className="cz-ib cz-ib-sm opacity-100 focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
        >
          <Trash2 size={13} />
        </button>
      </motion.div>
    );
  }

  const heading = (label: string) => (
    <div
      className={clsx(
        compact
          ? 'px-3 pb-1.5 pt-4 text-[12px] font-semibold uppercase tracking-[0.05em] text-ink-500'
          : 'px-2.5 pb-1.5 pt-[18px] text-[11.5px] font-medium tracking-[0.02em] text-ink-500',
      )}
    >
      {label}
    </div>
  );
  // A search shows its matches as one list; otherwise chats sit under the day they were last used.
  const groups = q ? [{ label: 'Results', items: shown }] : groupByDay(shown);

  const searchBox = (
    <label
      className={clsx('flex items-center gap-2 rounded-lg bg-card px-2.5', compact ? 'mx-1 h-10 rounded-xl' : 'my-0.5 h-[34px]')}
      style={{ boxShadow: 'inset 0 0 0 1px rgb(var(--c-elev) / 0.17)' }}
    >
      <Search size={compact ? 16 : 14} className="text-ink-300" />
      <span className="sr-only">Search chats</span>
      <input
        ref={searchRef}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') { setSearching(false); setQuery(''); } }}
        placeholder="Search chats"
        autoComplete="off"
        enterKeyHint="search"
        className={clsx('min-w-0 flex-1 bg-transparent text-ink-50 outline-none placeholder:text-ink-500', compact ? 'text-[15px]' : 'text-[14px]')}
      />
      {compact && query && (
        <button type="button" aria-label="Clear search" onClick={() => setQuery('')} className="cz-ib cz-ib-sm">
          <X size={14} />
        </button>
      )}
    </label>
  );

  return (
    <div className={clsx('flex h-full w-full min-w-0 flex-col gap-0.5', compact ? 'px-2.5 pb-[max(10px,env(safe-area-inset-bottom))] pt-2' : 'px-2.5 py-3')}>
      <div className={clsx('flex items-center gap-[9px] px-2', compact ? 'h-12' : 'pb-3 pt-1')}>
        <CascadeMark size={22} animate={false} className="cz-idle-mark" />
        <span className="flex-1 font-serif text-[20px] font-medium tracking-[-0.01em] text-ink-50">Cascade</span>
        <button type="button" aria-label="Close sidebar" onClick={onClose} className={compact ? 'cz-ib' : 'cz-ib cz-ib-sm'}>
          {compact ? <X size={20} /> : <PanelLeftClose size={14} />}
        </button>
      </div>

      {compact ? (
        <>
          <button
            type="button"
            onClick={onNewChat}
            className="mx-1 mb-2.5 mt-1 flex h-11 items-center justify-center gap-2 rounded-xl bg-accent-500 text-[15px] font-semibold text-white active:bg-accent-600"
          >
            <Plus size={18} /> New chat
          </button>
          {searchBox}
          <div className="mx-1 mb-1 mt-2.5 flex gap-2">
            <button
              type="button"
              onClick={onOpenFiles}
              className="flex h-[38px] flex-1 items-center justify-center gap-2 rounded-[11px] text-[14px] text-ink-200 ring-1 ring-inset ring-elev/[0.17] active:bg-elev/[0.05]"
            >
              <Folder size={16} /> Files
            </button>
            <button
              type="button"
              onClick={onOpenSkills}
              className="flex h-[38px] flex-1 items-center justify-center gap-2 rounded-[11px] text-[14px] text-ink-200 ring-1 ring-inset ring-elev/[0.17] active:bg-elev/[0.05]"
            >
              <Sparkles size={16} /> Skills
            </button>
            {onOpenSchedules && (
              <button
                type="button"
                onClick={onOpenSchedules}
                className="flex h-[38px] flex-1 items-center justify-center gap-2 rounded-[11px] text-[14px] text-ink-200 ring-1 ring-inset ring-elev/[0.17] active:bg-elev/[0.05]"
              >
                <CalendarClock size={16} /> Tasks
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <button type="button" onClick={onNewChat} className={nav}>
            <SquarePen size={17} className="text-ink-300" /> New chat
          </button>
          {searching ? searchBox : (
            <button type="button" onClick={() => { setSearching(true); requestAnimationFrame(() => searchRef.current?.focus()); }} className={nav}>
              <Search size={17} className="text-ink-300" /> Search
            </button>
          )}
          <button type="button" onClick={onOpenFiles} className={nav}>
            <Folder size={17} className="text-ink-300" /> Files
          </button>
          <button type="button" onClick={onOpenSkills} className={nav}>
            <Sparkles size={17} className="text-ink-300" /> Skills
          </button>
          {onOpenSchedules && (
            <button type="button" onClick={onOpenSchedules} className={nav}>
              <CalendarClock size={17} className="text-ink-300" /> Scheduled tasks
            </button>
          )}
        </>
      )}

      <div className={clsx('flex min-h-10 flex-1 flex-col overflow-y-auto', compact ? 'gap-0.5' : 'gap-px')}>
        {project && !q && (
          <div className="flex items-center gap-0.5 pt-3">
            <button type="button" onClick={() => onOpenProject?.(null)} aria-label="Back to all chats" title="All chats" className="cz-ib cz-ib-sm"><ChevronLeft size={16} /></button>
            <b className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink-50">{project.name}</b>
            <button type="button" onClick={() => onEditProject?.(project)} aria-label="Project settings" title="Project settings" className="cz-ib cz-ib-sm"><Settings size={15} /></button>
          </div>
        )}
        {!project && !q && onEditProject && (
          <div role="group" aria-label="Projects" className={clsx('flex flex-col', compact ? 'gap-0.5' : 'gap-px')}>
            <div className="flex items-end">
              <span className="flex-1">{heading('Projects')}</span>
              <button type="button" onClick={() => onEditProject(null)} aria-label="New project" title="New project" className="cz-ib cz-ib-sm"><Plus size={15} /></button>
            </div>
            {projects.map((p) => (
              <button
                key={p.id} type="button" onClick={() => onOpenProject?.(p.id)}
                className={clsx('flex items-center gap-2.5 rounded-lg px-2.5 text-left text-ink-300 hover:bg-elev/[0.05] hover:text-ink-50', compact ? 'min-h-[44px] text-[15px]' : 'py-[7px] text-[13.5px]')}
              >
                <Folder size={15} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                {p.chats > 0 && <span className="text-[12px] text-ink-500">{p.chats}</span>}
              </button>
            ))}
          </div>
        )}
        {groups.map((g) => (
          <div key={g.label} role="group" aria-label={g.label} className={clsx('flex flex-col', compact ? 'gap-0.5' : 'gap-px')}>
            {heading(g.label)}
            {g.items.map(row)}
          </div>
        ))}
        {shown.length === 0 && (
          <>
            {!q && !project && heading('Recents')}
            <p className="m-0 px-2.5 py-1.5 text-[13px] text-ink-500">
              {q ? 'No matches' : !project ? 'No chats yet' : projectChats ? 'No chats in this project yet. New chat starts one here.' : 'Loading…'}
            </p>
          </>
        )}
        {answered?.hasMore && (
          <button
            type="button"
            onClick={() => void loadMore()}
            disabled={loadingMore}
            className="rounded-lg px-2.5 py-[7px] text-left text-[13px] text-ink-400 hover:bg-elev/[0.05] hover:text-ink-50 disabled:opacity-60"
          >
            {loadingMore ? 'Loading…' : 'More results'}
          </button>
        )}
      </div>

      <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={onFile} />
      {compact ? (
        <button
          type="button"
          aria-label="Account"
          aria-haspopup="dialog"
          aria-expanded={accountSheet}
          onClick={() => setAccountSheet(true)}
          className="mx-1 mt-1.5 flex items-center gap-3 rounded-2xl bg-card px-3 py-2.5 text-left ring-1 ring-inset ring-elev/[0.14]"
        >
          <Avatar name={name} size={36} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14.5px] font-semibold text-ink-50">{name}</span>
            {usage && (
              <>
                <small className={clsx('mt-0.5 block truncate text-[12px]', atLimit ? 'text-danger-500' : 'text-ink-400')}>
                  {plan ? `${plan} · ` : ''}{usage.dailyRuns} of {usage.dailyRunLimit} runs today
                </small>
                <span className="mt-1.5 block h-[3px] overflow-hidden rounded-full bg-elev/10" aria-hidden="true">
                  <span
                    className={clsx('block h-full', atLimit ? 'bg-danger-500' : 'bg-accent-400')}
                    style={{ width: `${usage.dailyRunLimit > 0 ? Math.min(100, (usage.dailyRuns / usage.dailyRunLimit) * 100) : 0}%` }}
                  />
                </span>
              </>
            )}
          </span>
          <ChevronsUpDown size={16} className="shrink-0 text-ink-500" />
        </button>
      ) : (
        <button
          type="button"
          aria-label="Account"
          aria-haspopup="menu"
          aria-expanded={!!accountAnchor}
          onClick={(e) => setAccountAnchor(accountAnchor ? null : e.currentTarget)}
          className="mt-1.5 flex w-full items-center gap-2.5 rounded-[10px] p-2 text-left hover:bg-elev/[0.05]"
        >
          <Avatar name={name} size={30} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] text-ink-50">{name}</span>
            {usage && (
              <small className={clsx('block truncate text-[12px]', atLimit ? 'text-danger-500' : 'text-ink-500')}>
                {plan ? `${plan} · ` : ''}{usage.dailyRuns}/{usage.dailyRunLimit} runs today
              </small>
            )}
          </span>
          <ChevronsUpDown size={14} className="shrink-0 text-ink-400" />
        </button>
      )}
      {accountAnchor && (
        <Menu label="Account" anchor={accountAnchor} items={accountItems} onClose={() => setAccountAnchor(null)} />
      )}
      {accountSheet && (
        <AccountSheet
          name={name}
          usage={usage}
          onClose={() => setAccountSheet(false)}
          onOpenUpgrade={onOpenUpgrade}
          onOpenSpend={onOpenSpend}
          onOpenMemory={onOpenMemory}
          onImport={() => fileRef.current?.click()}
          onOpenConnectors={onOpenConnectors}
          onOpenKeys={onOpenKeys}
          onOpenSettings={onOpenSettings}
          onOpenContinue={onOpenContinue}
          onLogout={onLogout}
        />
      )}
    </div>
  );
}
