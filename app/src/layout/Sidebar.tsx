import { useEffect, useState } from 'react';
import type { Socket } from 'socket.io-client';
import {
  BarChart3, BookOpen, ChevronDown, ChevronRight, Code2, Copy, Download, Ellipsis, Folder, FolderOpen, FolderPlus, GitCompareArrows, Globe,
  MonitorSmartphone, Plus, RotateCcw, Search, Settings, Square, SquarePen, Trash2,
} from 'lucide-react';
import {
  useAppDispatch, useAppSelector, openSettingsAt, removeSession, setBeside, setBesideTab, setShowContinue, setShowPalette, setShowSettings, setView,
  store, type RuntimeSession, type ViewMode,
} from '../store/index.js';
import type { CloudUser } from '../App.js';
import { CascadeMark } from '../components/CascadeMark.js';
import { Menu, useOpened, type Choice } from '../components/Menu.js';
import { PromptDialog } from '../components/PromptDialog.js';
import { askedNow } from '../components/Questions.js';
import { undoAll } from '../lib/changes.js';
import { menuAt } from '../components/ContextMenu.js';
import { openDocs } from '../lib/docs.js';
import { ago, foldersOpened, forgetFolder, projectsOf, sameFolder, type Project } from '../lib/projects.js';
import { useChats } from '../lib/useChats.js';

const VIEWS: Array<{ view: ViewMode; label: string; icon: typeof Code2 }> = [
  { view: 'code', label: 'Code', icon: Code2 },
  { view: 'browser', label: 'Browser', icon: Globe },
  { view: 'insights', label: 'Insights', icon: BarChart3 },
];
/** Chats of a project shown at first. */
const SHOWN = 7;
const key = (k: string): string => ((window.cascade?.platform ?? 'darwin') === 'darwin' ? `⌘${k}` : `Ctrl ${k}`);

/**
 * All ways through the app: a new chat, the views, the chats by project, and at the foot what holds
 * in every view: the run going on, whether the app is connected, settings and account.
 */
export function Sidebar({ socket, rail }: { socket: Socket | null; rail: boolean }) {
  const dispatch = useAppDispatch();
  const { sessions, activeSessionId, sessionId, workspacePath, view, backendPort, authToken, runActive, runSessionId } = useAppSelector((s) => s.app);
  const { openChat: open, emptyChat, newChat, newChatIn, goToFolder, chooseFolder } = useChats(socket);
  /** From here a chat opens in the chat view, from beside the code too: that is the way back to it. */
  const openChat = (chat: RuntimeSession) => { dispatch(setView('chat')); return open(chat); };
  const here = activeSessionId ?? sessionId;
  const [ask, setAsk] = useState<{ what: 'undo' | 'delete'; chat: RuntimeSession } | { what: 'project'; project: Project } | null>(null);
  const [note, setNote] = useState('');
  /** Projects the person opened or closed; the one the app works in is open by itself. */
  const [spread, setSpread] = useState<Record<string, boolean>>({});

  const api = (path: string, init: RequestInit = {}) =>
    fetch(`http://localhost:${backendPort}/api${path}`, { ...init, headers: { Authorization: `Bearer ${authToken}` } });
  const say = (text: string) => { setNote(text); setTimeout(() => setNote(''), 6000); };

  // Said here as well as in the panel beside the chat, which reads them anew.
  const undo = async (chat: RuntimeSession) => { say(await undoAll(chat.sessionId)); };
  const remove = async (chat: RuntimeSession) => {
    try { await api(`/sessions/${chat.sessionId}`, { method: 'DELETE' }); } catch { /* not connected: gone from the list only */ }
    dispatch(removeSession(chat.sessionId));
    if (chat.sessionId === here) emptyChat();
  };
  /** The project with its chats, all of them: the list holds only the latest. Its folder stays as it is on the disk. */
  const removeProject = async (project: Project) => {
    const inside = (s: { workspacePath?: string }) => sameFolder(s.workspacePath ?? '', project.folder);
    if (store.getState().app.sessions.some((s) => inside(s) && s.status === 'ACTIVE') || (runActive && project.chats.some((c) => c.sessionId === runSessionId))) { say(`Cascade is at work in ${project.name}. Stop that first.`); return; }
    // The app always works in some folder: another project's, where there is one.
    const next = project.open ? projects.find((p) => p.folder && !p.open) : undefined;
    if (next && !await goToFolder(next.folder)) return;
    try {
      for (let round = 0; round < 50; round++) {
        const res = await api('/runtime?scope=workspace');
        if (!res.ok) throw new Error();
        const ids = ((await res.json()) as { sessions: RuntimeSession[] }).sessions.filter(inside).map((s) => s.sessionId);
        if (!ids.length) break;
        const gone = await api('/sessions', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
        if (!gone.ok) throw new Error();
        for (const id of ids) dispatch(removeSession(id));
        if (here && ids.includes(here)) emptyChat();
      }
    } catch { say(`Not all of ${project.name} could be deleted. Try again.`); return; }
    forgetFolder(project.folder);
    say(project.open && !next ? `Its chats are deleted. ${project.name} is the folder that is open, so it stays listed until you open another one.` : `${project.name} is deleted. Its folder is still on your computer.`);
  };
  const save = async (chat: RuntimeSession) => {
    try {
      const res = await api(`/export?sessions=${chat.sessionId}`);
      if (!res.ok) throw new Error();
      const name = (chat.title || 'chat').replace(/[^a-z0-9-_ ]/gi, '').trim().slice(0, 40) || 'chat';
      await window.cascade?.saveJson?.(`cascade-${name}.json`, await res.text());
    } catch { say('This chat could not be exported.'); }
  };

  if (rail) {
    return (
      <nav className="cx-side is-rail" aria-label="Cascade">
        <div className="cx-side-top">
          <button type="button" className="cx-icon" aria-label="New chat" title="New chat" onClick={newChat}><SquarePen size={17} /></button>
          <button type="button" className="cx-icon" aria-label="Search" title={`Search (${key('K')})`} onClick={() => dispatch(setShowPalette(true))}><Search size={17} /></button>
          <button type="button" className="cx-icon" aria-label="Chat" title="Chat" aria-pressed={view === 'chat'} onClick={() => dispatch(setView('chat'))}><CascadeMark size={18} animate={false} /></button>
          {VIEWS.map(({ view: v, label, icon: Icon }) => (
            <button key={v} type="button" className="cx-icon" aria-label={label} title={label} aria-pressed={view === v} onClick={() => dispatch(setView(v))}><Icon size={17} /></button>
          ))}
        </div>
        <div style={{ flex: 1 }} />
        <Foot socket={socket} rail />
      </nav>
    );
  }

  const projects = projectsOf(sessions, workspacePath, foldersOpened());
  const isSpread = (p: Project) => spread[p.folder] ?? (p.open || (!workspacePath && projects[0] === p) || p.chats.some((c) => c.sessionId === here));

  return (
    <nav className="cx-side" aria-label="Cascade">
      <div className="cx-side-top">
        <button type="button" className="cx-new" onClick={newChat}><SquarePen size={16} /> New chat</button>
        <button type="button" className="cx-row" onClick={() => dispatch(setShowPalette(true))}><Search size={16} /> Search <span className="cx-kbd">{key('K')}</span></button>
        {VIEWS.map(({ view: v, label, icon: Icon }) => (
          <button key={v} type="button" className="cx-row" aria-current={view === v ? 'page' : undefined} onClick={() => dispatch(setView(v))}><Icon size={16} /> {label}</button>
        ))}
      </div>

      <div className="cx-side-list">
        <div className="cx-label">
          Projects
          <button type="button" className="cx-icon" aria-label="Open a folder as a project" title="Open a folder as a project" onClick={() => void chooseFolder()}><FolderPlus size={15} /></button>
        </div>
        {projects.length === 0 && <p style={{ padding: '2px 9px', color: 'var(--text-muted)', fontSize: 12.5, lineHeight: 1.5 }}>Your chats will be listed here, by the folder they work in.</p>}
        {projects.map((p) => (
          <ProjectChats
            key={p.folder} project={p} spread={isSpread(p)} here={view === 'chat' || view === 'code' ? here : null}
            onSpread={() => setSpread((s) => ({ ...s, [p.folder]: !isSpread(p) }))}
            onNew={() => void newChatIn(p.folder)}
            onOpen={(chat) => void openChat(chat)}
            more={[
              ...(p.folder ? [
                { label: 'New chat here', icon: <SquarePen size={15} />, run: () => void newChatIn(p.folder) },
                { label: 'Open its files', icon: <Code2 size={15} />, run: () => { void goToFolder(p.folder).then((ok) => { if (ok) dispatch(setView('code')); }); } },
                { label: 'Copy the path', icon: <Copy size={15} />, run: () => void navigator.clipboard.writeText(p.folder) },
              ] : []),
              { label: p.folder ? 'Delete the project' : 'Delete these chats', icon: <Trash2 size={15} />, run: () => setAsk({ what: 'project', project: p }), bad: true, apart: !!p.folder },
            ]}
            choices={(chat) => [
              { label: 'Review changes', icon: <GitCompareArrows size={15} />, run: () => void openChat(chat).then(() => { dispatch(setBesideTab('changes')); dispatch(setBeside('open')); }) },
              { label: 'Undo its file changes', icon: <RotateCcw size={15} />, run: () => setAsk({ what: 'undo', chat }) },
              { label: 'Export', icon: <Download size={15} />, run: () => void save(chat) },
              { label: 'Delete', icon: <Trash2 size={15} />, run: () => setAsk({ what: 'delete', chat }), bad: true, apart: true },
            ]}
          />
        ))}
      </div>

      {note && <div role="status" style={{ padding: '8px 19px', color: 'var(--text-muted)', fontSize: 12.5, lineHeight: 1.45 }}>{note}</div>}
      <Foot socket={socket} />

      {ask && (
        <PromptDialog
          title={ask.what === 'project'
            ? `Delete ${ask.project.folder ? `the project "${ask.project.name}"` : 'these chats'}${ask.project.folder && ask.project.chats.length ? ' and all its chats' : ''}? ${ask.project.folder ? 'The folder and its files stay on your computer.' : 'The files they changed stay as they are.'}`
            : ask.what === 'undo'
            ? `Undo the file changes of "${ask.chat.title || 'Untitled chat'}"? Its files go back to what they were before.`
            : `Delete "${ask.chat.title || 'Untitled chat'}"? The files it changed stay as they are.`}
          confirmOnly
          confirmLabel={ask.what === 'undo' ? 'Undo changes' : 'Delete'}
          onSubmit={() => { void (ask.what === 'project' ? removeProject(ask.project) : (ask.what === 'undo' ? undo : remove)(ask.chat)); setAsk(null); }}
          onCancel={() => setAsk(null)}
        />
      )}
    </nav>
  );
}

function ProjectChats({ project, spread, here, onSpread, onNew, onOpen, choices, more }: {
  /** What can be done with the project itself. */
  more: Choice[];
  project: Project; spread: boolean; here: string | null;
  onSpread: () => void; onNew: () => void; onOpen: (chat: RuntimeSession) => void;
  choices: (chat: RuntimeSession) => React.ComponentProps<typeof Menu>['choices'];
}) {
  const [all, setAll] = useState(false);
  const { open, toggle, close, box } = useOpened<HTMLDivElement>();
  const { runSessionId, pendingApprovals, pendingPlan, pendingEscalations } = useAppSelector((s) => s.app);
  const asking = new Set([...pendingApprovals.map((a) => a.sessionId), pendingPlan?.sessionId, ...pendingEscalations.map((e) => e.sessionId)]);
  // The one on screen is never among those left out.
  const chats = all ? project.chats : project.chats.filter((c, i) => i < SHOWN || c.sessionId === here);
  const Icon = spread ? FolderOpen : Folder;
  const Chevron = spread ? ChevronDown : ChevronRight;
  return (
    <section>
      <div className="cx-chat is-project" ref={box} onContextMenu={(e) => menuAt(e, `More for ${project.name}`, more)}>
        <button type="button" className="cx-row" style={{ color: 'var(--text)' }} aria-expanded={spread} title={project.folder} onClick={onSpread}>
          <Icon size={16} /><span className="cx-name" style={project.open ? { fontWeight: 580 } : undefined}>{project.name}</span>
        </button>
        <span className="cx-when"><Chevron size={14} /></span>
        {project.folder && <button type="button" className="cx-icon cx-more" aria-label={`New chat in ${project.name}`} title={`New chat in ${project.name}`} onClick={onNew}><Plus size={15} /></button>}
        <button type="button" className="cx-icon cx-more" style={project.folder ? { right: 30 } : undefined} aria-haspopup="menu" aria-expanded={open} aria-label={`More for ${project.name}`} title="More" onClick={toggle}><Ellipsis size={15} /></button>
        {open && <Menu label={`More for ${project.name}`} choices={more} onDone={close} style={{ top: 32, right: 0 }} />}
      </div>
      {spread && (
        <div className="cx-chats">
          {chats.map((c) => (
            <ChatRow
              key={c.sessionId} chat={c} here={c.sessionId === here} choices={choices(c)} onOpen={() => onOpen(c)}
              state={asking.has(c.sessionId) ? 'asking' : c.sessionId === runSessionId || c.status === 'ACTIVE' ? 'on' : null}
            />
          ))}
          {chats.length === 0 && <button type="button" className="cx-row" style={{ color: 'var(--text-muted)' }} onClick={onNew}>Start a chat here</button>}
          {project.chats.length > SHOWN && (
            <button type="button" className="cx-row" style={{ color: 'var(--text-muted)', fontSize: 12.5 }} onClick={() => setAll((a) => !a)}>{all ? 'Show fewer' : `Show all ${project.chats.length}`}</button>
          )}
        </div>
      )}
    </section>
  );
}

function ChatRow({ chat, here, state, choices, onOpen }: { chat: RuntimeSession; here: boolean; state: 'on' | 'asking' | null; choices: React.ComponentProps<typeof Menu>['choices']; onOpen: () => void }) {
  const { open, toggle, close, box } = useOpened<HTMLDivElement>();
  const title = chat.title || 'Untitled chat';
  return (
    <div className="cx-chat" ref={box} onContextMenu={(e) => menuAt(e, `More for ${title}`, choices)}>
      <button type="button" className="cx-row" aria-current={here ? 'page' : undefined} title={chat.latestPrompt || title} onClick={onOpen}>
        <span className="cx-name">{title}</span>
      </button>
      <span className="cx-when">
        {state ? <span className={`cx-dot is-${state}`} role="img" aria-label={state === 'asking' ? 'Waiting for you' : 'Working'} style={{ display: 'block' }} /> : ago(chat.updatedAt)}
      </span>
      <button type="button" className="cx-icon cx-more" aria-haspopup="menu" aria-expanded={open} aria-label={`More for ${title}`} onClick={toggle}><Ellipsis size={15} /></button>
      {open && <Menu label={`More for ${title}`} choices={choices} onDone={close} style={{ top: 30, right: 0 }} />}
    </div>
  );
}

/** What holds in every view. A run can be stopped from any of them. */
function Foot({ socket, rail = false }: { socket: Socket | null; rail?: boolean }) {
  const dispatch = useAppDispatch();
  const { connected, reconnecting, backendError, runActive, runSessionId, agents, sessions } = useAppSelector((s) => s.app);
  const asking = useAppSelector((s) => askedNow(s.app) !== null);
  const { openChat } = useChats(socket);
  const [user, setUser] = useState<CloudUser | null>(null);
  const elsewhere = useAppSelector((s) => s.app.showContinue || s.app.showSettings);
  useEffect(() => {
    // Signing in and out is done in those windows: read again when they close.
    if (!elsewhere) void window.cascade?.cloud?.status().then((s) => setUser(s.signedIn ? s.user : null)).catch(() => {});
  }, [elsewhere]);

  const busy = agents.filter((a) => a.sessionId === runSessionId && a.status === 'ACTIVE').length;
  const chat = sessions.find((s) => s.sessionId === runSessionId);
  const stop = () => socket?.emit('session:halt', { sessionId: runSessionId ?? undefined });
  const link = connected
    ? { dot: 'is-well', says: 'On this computer' }
    : reconnecting ? { dot: 'is-asking', says: 'Connecting…' } : { dot: 'is-off', says: 'Not connected' };
  const name = user?.name || user?.email || 'Not signed in';
  const toAccount = () => dispatch(openSettingsAt('account'));
  const face = <span className="cx-face" aria-hidden>{user ? name.split(/[\s@.]+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') : <CascadeMark size={15} animate={false} mono />}</span>;

  if (rail) {
    return (
      <div className="cx-side-foot">
        {runActive && <button type="button" className="cx-icon" aria-label="Stop the run" title="Stop the run" style={{ color: 'var(--danger)' }} onClick={stop}><Square size={14} fill="currentColor" /></button>}
        {!connected && <button type="button" className="cx-icon" aria-label={`${link.says}. Try again`} title={backendError ?? link.says} onClick={() => void window.cascade?.restartBackend?.()}><span className={`cx-dot ${link.dot}`} /></button>}
        <button type="button" className="cx-icon" aria-label="Settings" title="Settings" onClick={() => dispatch(setShowSettings(true))}><Settings size={17} /></button>
        <button type="button" className="cx-icon" aria-label={`Account: ${name}`} title={name} onClick={toAccount}>{face}</button>
      </div>
    );
  }
  return (
    <div className="cx-side-foot">
      {runActive && (
        <div className="cx-running">
          <span className={`cx-dot ${asking ? 'is-asking' : 'is-on'}`} />
          <button type="button" className="cx-row" title={chat?.title} onClick={() => { if (chat) void openChat(chat); else dispatch(setView('chat')); }}>
            <span className="cx-name">{asking ? 'Waiting for you' : busy > 1 ? `${busy} agents at work` : 'Working…'}</span>
          </button>
          <button type="button" className="cx-icon" onClick={stop} title="Stop the run"><Square size={10} fill="currentColor" /> Stop</button>
        </div>
      )}
      <button type="button" className="cx-row" title="Opens on the website" onClick={openDocs}><BookOpen size={16} /> Documentation</button>
      <button type="button" className="cx-row" onClick={() => dispatch(setShowSettings(true))}><Settings size={16} /> Settings</button>
      {!connected && !reconnecting && <button type="button" className="cx-row" title={backendError ?? undefined} style={{ color: 'var(--accent)' }} onClick={() => void window.cascade?.restartBackend?.()}><span className={`cx-dot ${link.dot}`} />Not connected. Try again</button>}
      <div className="cx-who">
        <button type="button" className="cx-row" aria-label={`Account: ${name}`} title={user ? 'Your account' : 'Sign in to Cascade'} onClick={toAccount}>
          {face}
          <span className="cx-name">{name}{(connected || reconnecting) && <small><span className={`cx-dot ${link.dot}`} />{link.says}</small>}</span>
        </button>
        <button type="button" className="cx-icon" aria-label="Continue on another device" title="Continue on another device, or bring a chat here" onClick={() => dispatch(setShowContinue(true))}><MonitorSmartphone size={16} /></button>
      </div>
    </div>
  );
}
