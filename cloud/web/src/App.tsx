import { useCallback, useEffect, useRef, useState } from 'react';
import { attachSandboxBridge } from './sandbox/bridge.js';
import type { SandboxRuntime } from './sandbox/sandbox.js';
import { adoptRunSandbox, browserCanSandbox, holdSandbox, ownedSandbox, setPythonRunnerOrigin } from './sandbox/tab.js';
import { listSandboxFiles, openSandboxFile } from './sandbox/openFile.js';
import { saveBytes } from './chat/SandboxFiles.js';
import clsx from 'clsx';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import LandingPage from './components/LandingPage.js';
import { takeOAuthReturn } from './lib/oauthReturn.js';
import Modal from './components/Modal.js';
import UpgradeModal from './components/UpgradeModal.js';
import MemoryModal from './components/MemoryModal.js';
import ConnectorsModal from './components/ConnectorsModal.js';
import FilesPanel from './components/FilesPanel.js';
import SkillsModal from './components/SkillsModal.js';
import SettingsModal from './components/SettingsModal.js';
import SpendReport from './components/SpendReport.js';
import ConversationSidebar from './chat/ConversationSidebar.js';
import ChatPanel from './chat/ChatPanel.js';
import ChatTopBar from './chat/ChatTopBar.js';
import ContinueModal from './chat/ContinueModal.js';
import { desktopHandoffNotice, handoffFileName, handoffFiles, switchThenSend } from './lib/desktopHandoff.js';
import { chatLeft, pageDictation } from '@cascade/speech';
import type { HandoffAttachment } from './lib/api.js';
import ProjectDialog from './components/ProjectDialog.js';
import SchedulesModal from './components/SchedulesModal.js';
import ShareDialog from './components/ShareDialog.js';
import { onNotificationClick, turnOffNotifications } from './lib/notifications.js';
import EscalationModal from './chat/EscalationModal.js';
import ContextApprovalDialog from './chat/ContextApprovalDialog.js';
import KeyVault from './keys/KeyVault.js';
import Toaster from './components/Toaster.js';
import { toast } from './lib/toast.js';
import { useMediaQuery } from './lib/useMediaQuery.js';
import { titleOf } from './lib/conversations.js';
import { keepOpenChat, openChat } from './lib/openChat.js';
import { leaveRunBehind } from './lib/client-id.js';
import { useWorkspaceRun } from './chat/useWorkspaceRun.js';
import { useChatSession, toChatMessage } from './chat/useChatSession.js';
import { useAutoTitler } from './chat/useAutoTitler.js';
import { useBrowserAllowance } from './chat/browserAllowance.js';
import { loadKeys, saveKeys, takeRetiredProviderNotice } from './keys/store.js';
import { loadWebSearch, saveWebSearch, webSearchPayload } from './keys/webSearch.js';
import {
  localModelEnabled, reduceMotionEnabled,
  themeMode, setThemeMode, density, setDensity, runDetail, setRunDetail,
  type ThemeMode, type Density,
} from './lib/prefs.js';
import { initTheme, applyTheme, applyDensity } from './lib/theme.js';
import {
  deleteConversation, fetchConfig, fetchMe, fetchSkills, fetchUsage, getMessages, listConversations, logout, renameConversation,
  type CloudConfig,
  fetchBrowserPrefs, setBrowserSource, type BrowserPrefs,
  fetchProjectChats, moveToProject, type Project,
} from './lib/api.js';
import { closeSocket, getSocket } from './lib/socket.js';
import type { CloudConversation, CloudUser, ProviderConfig, Skill } from './lib/types.js';

const SIDEBAR_OPEN_KEY = 'cascade-cloud-sidebar-open';
const DEFAULT_SKILL = 'general';

export default function App() {
  const [config, setConfig] = useState<CloudConfig | null>(null);
  const [user, setUser] = useState<CloudUser | null | undefined>(undefined);
  const [conversations, setConversations] = useState<CloudConversation[]>([]);
  const [providers, setProviders] = useState<ProviderConfig[]>(() => loadKeys());
  // loadKeys() migrates retired provider types out of the vault as a side
  // effect. Read the notice in the same initializer pass so it is captured
  // before any re-render clears it — a key vanishing without explanation
  // looks like data loss, and the alternative (finding out via a failed run)
  // is worse.
  const [retiredNotice, setRetiredNotice] = useState<string | null>(() => takeRetiredProviderNotice());
  const [webSearch, setWebSearch] = useState(() => loadWebSearch());
  const [skills, setSkills] = useState<Skill[]>([]);
  const [skillId, setSkillId] = useState<string>(DEFAULT_SKILL);
  const [showVault, setShowVault] = useState(false);
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [showMemory, setShowMemory] = useState(false);
  const [showConnectors, setShowConnectors] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showContinue, setShowContinue] = useState(false);
  const [showFiles, setShowFiles] = useState(false);
  const [showSpend, setShowSpend] = useState(false);
  const [showSchedules, setShowSchedules] = useState(false);
  const [taskRan, setTaskRan] = useState(0);
  const [sharing, setSharing] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  // The project whose chats the sidebar lists; a chat started meanwhile goes in it.
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectChats, setProjectChats] = useState<{ id: string; chats: CloudConversation[] } | null>(null);
  const [editingProject, setEditingProject] = useState<{ project: Project | null } | null>(null);
  const project = projects.find((p) => p.id === projectId);
  const [reduceMotion, setReduceMotion] = useState(() => reduceMotionEnabled());
  const [theme, setTheme] = useState<ThemeMode>(() => themeMode());
  const [densityMode, setDensityMode] = useState<Density>(() => density());
  const [detail, setDetail] = useState(() => runDetail());
  // One sidebar, in whichever container fits: flush beside the chat on a
  // desktop, a drawer over it on a phone. Mounting both copies (one hidden by
  // CSS) would duplicate its search box and account menu.
  const desktop = useMediaQuery('(min-width: 768px)');
  // Bumped to open the sidebar's chat search (⌘K / Ctrl+K), and to open /why
  // on a reply from the top bar's saved figure.
  const [searchRequest, setSearchRequest] = useState(0);
  const [whyRequest, setWhyRequest] = useState<{ messageId: string; seq: number } | null>(null);
  // The chat last opened, as the server named it — the recent list may not
  // hold it (an older chat opened from search).
  const [opened, setOpened] = useState<{ id: string; title: string | null; projectId?: string | null } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    const stored = localStorage.getItem(SIDEBAR_OPEN_KEY);
    // No explicit preference yet: default open on desktop (today's always-visible
    // sidebar), closed on narrow viewports (a drawer covering the whole screen
    // on first mobile visit is a worse default than starting collapsed).
    return stored !== null ? stored !== '0' : window.innerWidth >= 768;
  });

  // Apply the stored theme + density on mount and follow the OS while in
  // "system" mode (initTheme returns the listener-cleanup).
  useEffect(() => initTheme(), []);

  function changeTheme(m: ThemeMode) { setTheme(m); setThemeMode(m); applyTheme(m); }
  function changeDensity(d: Density) { setDensityMode(d); setDensity(d); applyDensity(d); }
  function changeDetail(on: boolean) { setDetail(on); setRunDetail(on); }

  function setSidebar(next: boolean) {
    setSidebarOpen(next);
    try { localStorage.setItem(SIDEBAR_OPEN_KEY, next ? '1' : '0'); } catch { /* storage unavailable */ }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSidebar(true);
        setSearchRequest((n) => n + 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const refreshSkills = useCallback(() => {
    fetchSkills().then((r) => setSkills(r.skills)).catch(() => setSkills([]));
  }, []);

  useEffect(() => {
    fetchConfig()
      .then(setConfig)
      .catch(() => setConfig({ githubEnabled: false, googleEnabled: false, googleClientId: null, devLoginEnabled: false }));
    refreshSkills();
  }, [refreshSkills]);

  const refreshMe = useCallback(() => {
    fetchMe().then((r) => setUser(r.user)).catch(() => setUser(null));
  }, []);

  useEffect(() => { refreshMe(); }, [refreshMe]);
  // Back to an app's "Sign in with Cascade" page, when signing in was a step on the way there.
  useEffect(() => {
    if (!user) return;
    const back = takeOAuthReturn();
    if (back) window.location.replace(back);
  }, [user]);

  const refreshConversations = useCallback(() => {
    listConversations().then((r) => { setConversations(r.conversations); setProjects(r.projects ?? []); }).catch(() => {});
  }, []);
  // A project's chats, however old: the recent list may not hold them. Read again with it.
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    fetchProjectChats(projectId).then((r) => { if (live) setProjectChats({ id: projectId, chats: r.conversations }); }, () => {});
    return () => { live = false; };
  }, [projectId, conversations]);

  useEffect(() => {
    if (user) refreshConversations();
  }, [user, refreshConversations]);

  // Re-fetch once logged in so the user's own custom skills join the built-ins
  // (the pre-login fetch only sees the public catalog).
  useEffect(() => {
    if (user) refreshSkills();
  }, [user, refreshSkills]);

  const socket = user ? getSocket() : null;
  // Routing, web and browser are always a menu away now (there is no Simple
  // view that hides them), so the controls are always visible to the session.
  // Where a run works: the user's own computer, when the server has the workspace relay and
  // one is chosen. The chat reads the choice when it sends; the choice follows the chat's
  // conversation, so the two hooks meet through this ref.
  const workspaceDeviceRef = useRef<string | undefined>(undefined);
  // The chat this tab most recently started, from when the server saved it (useAutoTitler).
  const [freshChat, setFreshChat] = useState<string | undefined>(undefined);
  const adoptFirstTurnRef = useRef<((conversationId: string, deviceId: string | undefined) => void) | undefined>(undefined);
  const chat = useChatSession(
    socket, providers, skillId, webSearchPayload(webSearch), undefined, true,
    () => workspaceDeviceRef.current,
    (conversationId, deviceId, runId) => {
      adoptFirstTurnRef.current?.(conversationId, deviceId);
      // The first turn's sandbox (kept under its run) becomes that chat's, now that it has an id (sandbox/tab.ts).
      adoptRunSandbox(runId, conversationId);
      // The server has titled the new chat already (chat-title.ts): list it now, so the
      // header and the sidebar name it while its first run works, not after.
      refreshConversations();
      // And the on-device model, when it is on, names it better meanwhile.
      setFreshChat(conversationId);
    },
    () => project?.id,
  );
  // How many runs this account may have going at once (the plan's), read like the usage
  // meter reads it, so a chat waits with a reason at the limit rather than being refused.
  const [runLimit, setRunLimit] = useState<number | null>(null);
  useEffect(() => {
    if (!user) { setRunLimit(null); return; }
    fetchUsage().then((u) => setRunLimit(u.maxConcurrentRuns), () => setRunLimit(null));
  }, [user, chat.busy]);
  const workspace = useWorkspaceRun(socket, config?.workspaceRelay === true, chat.activeConversation, chat.busy, config?.browserSandbox === true && browserCanSandbox(), { lastStart: chat.lastStart, busyHere: chat.busyHere });
  workspaceDeviceRef.current = workspace.environment;
  // The sandbox answers runs that ask for it, on this tab's socket (sandbox/bridge.ts).
  // One sandbox per chat: a run opens its chat's, or, for a first turn, one kept under the run
  // itself until the chat has an id. Never the chat on screen, which may have changed by then.
  // Python runs only on the server's runner site, a site of its own: without one, no Python here.
  useEffect(() => {
    setPythonRunnerOrigin(config?.sandboxRuntimes?.python ? config.pythonSandboxOrigin : null);
  }, [config?.sandboxRuntimes?.python, config?.pythonSandboxOrigin]);
  useEffect(() => (socket && config?.browserSandbox === true
    ? attachSandboxBridge(socket, (runtime, owner) => ownedSandbox(runtime, owner), { hold: holdSandbox })
    : undefined), [socket, config?.browserSandbox]);
  adoptFirstTurnRef.current = workspace.adoptFirstTurn;
  // Re-read as each run starts and ends, which is when a session can be spent.
  // Two ways a run can have a browser: the deployment's hosted one, and the
  // user's own Chrome through the extension. Only the hosted one is rationed, so
  // only it reads the daily allowance.
  const hostedBrowser = config?.remoteBrowserEnabled === true;
  const ownBrowser = config?.browserRelay === true;
  // Where this user's runs get a browser (Settings → Browser): read once signed in.
  const [browserPrefs, setBrowserPrefs] = useState<BrowserPrefs | null>(null);
  useEffect(() => {
    if (!user) { setBrowserPrefs(null); return; }
    fetchBrowserPrefs().then(setBrowserPrefs, () => setBrowserPrefs(null));
  }, [user]);
  const ownEndpoint = browserPrefs?.source === 'endpoint' && browserPrefs.endpoint !== null && browserPrefs.offers.endpoint;
  const toDesktop = browserPrefs?.source === 'desktop';
  // A message that needs the browser, under "Run on my desktop": handed to the desktop app.
  // Its files go with it (images as bytes, documents as text); any that can't be read are named.
  const [desktopHandoff, setDesktopHandoff] = useState<{
    prompt: string; files: HandoffAttachment[]; missed: string[]; input: Parameters<typeof chat.send>[0];
    /** Which dialog this is, and the chat it was opened from: a later answer checks both. */
    seq: number; chatId: string | null;
  } | null>(null);
  const handoffSeqRef = useRef(0);
  // The live chat and its send, for an answer that arrives after a render (see sendViaMyDevices).
  const chatNowRef = useRef<{ id: string | null; send: typeof chat.send }>({ id: null, send: chat.send });
  chatNowRef.current = { id: chat.conversationId ?? chat.activeConversation ?? null, send: chat.send };
  const closeDesktopHandoff = () => { handoffSeqRef.current += 1; setDesktopHandoff(null); };
  const send: typeof chat.send = (input) => {
    if (chat.browserMode && toDesktop) {
      const seq = ++handoffSeqRef.current;
      const chatId = chatNowRef.current.id;
      void handoffFiles(input.attachments ?? []).then(({ files, missed }) => {
        if (handoffSeqRef.current === seq) setDesktopHandoff({ prompt: input.prompt, files, missed, input, seq, chatId });
      });
      return;
    }
    chat.send(input);
  };
  // "Use my devices instead": switch Settings → Browser back to My devices and send the same
  // message here, so a paired extension, CLI or desktop app gets it through the relay. Only if
  // the dialog is still this one and the same chat is still on screen once the switch is saved.
  const sendViaMyDevices = async () => {
    const pending = desktopHandoff;
    if (!pending) return;
    const outcome = await switchThenSend({
      switchToDevices: async () => { setBrowserPrefs(await setBrowserSource('device')); },
      stillWanted: () => handoffSeqRef.current === pending.seq && chatNowRef.current.id === pending.chatId,
      send: () => { closeDesktopHandoff(); chatNowRef.current.send(pending.input); },
    });
    if (outcome === 'failed') toast('Could not switch to your devices. Try Settings → Browser.');
    else if (outcome === 'dropped' && handoffSeqRef.current === pending.seq) {
      // Still open, but another chat is on screen now: don't send into it.
      closeDesktopHandoff();
      toast('Switched to My devices. Send your message again in the chat you want it in.');
    }
  };
  // The files in this chat's sandboxes, for a reply's backticked paths (Message.tsx). Kept the
  // same function while the chat and run are, so a reply doesn't read the sandbox every render.
  const sandboxChat = chat.activeConversation;
  const sandboxRun = workspace.view?.runId;
  const listLocalFiles = useCallback(
    () => listSandboxFiles((['python', 'linux'] as const).map((rt) => ownedSandbox(rt, { chat: sandboxChat, run: sandboxRun }, false))),
    [sandboxChat, sandboxRun],
  );
  const browserAllowance = useBrowserAllowance(user?.id, hostedBrowser, chat.busy, chat.browserMode, chat.setBrowserMode);
  const [localModelOn, setLocalModelOn] = useState(() => localModelEnabled());

  // A run may have created a new conversation or renamed one — refresh the
  // sidebar once the run settles (covers the initial idle mount too, which
  // is a harmless extra fetch).
  useEffect(() => {
    if (user && !chat.busy) refreshConversations();
  }, [user, chat.busy, refreshConversations]);

  // Opt-in on-device titling: a chat started here is named while its first run works.
  useAutoTitler({
    enabled: localModelOn,
    // Only while that chat is the one on screen: its messages are the ones to read.
    freshId: freshChat && (chat.conversationId ?? chat.activeConversation) === freshChat ? freshChat : undefined,
    messages: chat.messages,
    busy: chat.busyHere,
    onTitled: refreshConversations,
  });

  // Reflect the reduce-motion preference on the document so CSS can honor it.
  useEffect(() => {
    document.documentElement.dataset['reduceMotion'] = reduceMotion ? '1' : '0';
  }, [reduceMotion]);

  function updateProviders(next: ProviderConfig[]) {
    setProviders(next);
    saveKeys(next);
  }

  function updateWebSearch(next: import('./lib/types.js').WebSearchSettings | null) {
    setWebSearch(next);
    saveWebSearch(next);
  }

  async function selectConversation(id: string) {
    const { conversation, messages } = await getMessages(id);
    chatLeft();
    pageDictation().leave(); // the message box is the same one in every chat
    setOpened(conversation ? { id: conversation.id, title: conversation.title, projectId: conversation.projectId ?? null } : null);
    setConversations((prev) => (prev.some((c) => c.id === id && c.unseen) ? prev.map((c) => (c.id === id ? { ...c, unseen: false } : c)) : prev));
    chat.setConversationId(id);
    if (conversation?.skillId) setSkillId(conversation.skillId);
    chat.loadMessages(messages.map(toChatMessage));
  }

  // A chat to open from outside: a notification, or a shared chat just copied to this account.
  const selectRef = useRef(selectConversation);
  selectRef.current = selectConversation;
  const openFromOutside = useCallback((id: string) => {
    selectRef.current(id).catch(() => toast('That chat is not there any more.'));
  }, []);
  useEffect(() => onNotificationClick(openFromOutside), [openFromOutside]);
  useEffect(() => {
    if (!user) return;
    const wanted = new URLSearchParams(window.location.search).get('chat');
    if (!wanted) return;
    window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    openFromOutside(wanted);
  }, [user, openFromOutside]);

  // A refresh comes back to the chat this tab had open (unless a link names another).
  const [comingBack, setComingBack] = useState(() => (new URLSearchParams(window.location.search).has('chat') ? null : openChat()));
  useEffect(() => {
    if (user && comingBack) void selectRef.current(comingBack).catch(() => {}).finally(() => setComingBack(null));
  }, [user, comingBack]);
  const chatHere = chat.conversationId ?? chat.activeConversation;
  useEffect(() => { if (user && !comingBack) keepOpenChat(chatHere); }, [user, comingBack, chatHere]);
  // And a run whose tab was closed comes back to a page with no chat on it: its chat opens.
  const ranOn = !comingBack && !chat.conversationId && !chat.messages.some((m) => m.role === 'user') ? chat.activeConversation : undefined;
  useEffect(() => { if (ranOn) openFromOutside(ranOn); }, [ranOn, openFromOutside]);
  useEffect(() => {
    if (!chat.busy) return;
    const leaving = () => { if (document.visibilityState === 'hidden') leaveRunBehind(); };
    document.addEventListener('visibilitychange', leaving);
    return () => document.removeEventListener('visibilitychange', leaving);
  }, [chat.busy]);

  // A scheduled task ran, wherever the person is in the app.
  const openChatRef = useRef<string | undefined>(undefined);
  openChatRef.current = chat.conversationId;
  useEffect(() => {
    if (!socket) return;
    const onDone = (e: { name: string; conversationId: string | null; error: string | null; paused: boolean }) => {
      toast(e.error === null ? `“${e.name}” is done` : e.paused ? `“${e.name}” keeps failing and is paused` : `“${e.name}” failed`);
      setTaskRan((n) => n + 1);
      if (e.conversationId && e.conversationId === openChatRef.current) openFromOutside(e.conversationId);
      refreshConversations();
    };
    socket.on('schedule:done', onDone);
    return () => { socket.off('schedule:done', onDone); };
  }, [socket, refreshConversations, openFromOutside]);

  async function moveChat(id: string, to: string | null) {
    try {
      await moveToProject(id, to);
      setOpened((o) => (o?.id === id ? { ...o, projectId: to } : o));
      refreshConversations();
      toast(to ? `Moved to ${projects.find((p) => p.id === to)?.name ?? 'the project'}` : 'Taken out of the project');
    } catch { toast('Could not move that chat.'); }
  }

  function newChat() {
    chatLeft();
    pageDictation().leave();
    setOpened(null);
    chat.setConversationId(undefined);
    chat.loadMessages([]);
  }

  // A code redeemed in the Continue modal seeded a new cloud conversation —
  // refresh the sidebar and open it so the user keeps going right where the
  // other device left off.
  async function handleRedeemed(conversationId: string) {
    setShowContinue(false);
    refreshConversations();
    await selectConversation(conversationId);
  }

  async function handleLogout() {
    // While still signed in: the next person at this browser is not to be told of these runs.
    await turnOffNotifications().catch(() => {});
    await logout();
    keepOpenChat(undefined);
    closeSocket();
    setUser(null);
    setConversations([]);
  }

  if (user === undefined || config === null || (user && comingBack)) {
    return (
      <div className="flex h-dvh items-center justify-center text-ink-400">
        <motion.span
          className="shimmer-text text-sm font-medium"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
        >
          Loading Cascade…
        </motion.span>
      </div>
    );
  }

  if (!user) {
    return <LandingPage config={config} onDevLogin={refreshMe} reduceMotion={reduceMotion} />;
  }

  // A first turn's chat is known by its adopted id until the run ends.
  const activeId = chat.conversationId ?? chat.activeConversation;
  const activeProjectId = conversations.find((c) => c.id === activeId)?.projectId ?? (opened?.id === activeId ? opened?.projectId : null);
  const activeTitle = titleOf(chat.conversationId ?? chat.activeConversation, conversations, opened);
  // What delegation saved across this chat, from each reply's stored /why
  // report — so the figure is the same after a reload, or on another day.
  const replies = chat.messages.filter((m) => m.role === 'assistant' && !m.streaming);
  const savedUsd = replies.reduce((sum, m) => sum + Math.max(0, m.why?.savedUsd ?? 0), 0);
  const spentUsd = replies.reduce((sum, m) => sum + Math.max(0, m.costUsd ?? 0), 0);
  const savedReplies = replies.filter((m) => (m.why?.savedUsd ?? 0) > 0).length;
  const lastWithWhy = [...chat.messages].reverse().find((m) => m.role === 'assistant' && !m.streaming && m.why);
  const narrow = () => !desktop;

  function removedConversation(id: string) {
    setConversations((prev) => prev.filter((c) => c.id !== id));
    if (chat.conversationId === id) newChat();
    refreshConversations();
  }

  async function deleteActive() {
    const id = chat.conversationId;
    if (!id) return;
    try { await deleteConversation(id); removedConversation(id); } catch { toast('Could not delete that chat.'); }
  }

  async function renameChat(id: string, title: string) {
    try {
      // The server keeps at most 120 characters; show what it stored.
      const stored = (await renameConversation(id, title)).title;
      setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, title: stored } : c)));
      setOpened((o) => (o?.id === id ? { ...o, title: stored } : o));
    } catch {
      toast('Could not rename that chat.');
    }
  }

  // The current transcript, shaped for a handoff (only settled user/assistant
  // turns — drop the in-flight streaming placeholder and any empty content).
  const continueTranscript = {
    title: activeTitle ?? null,
    skillId,
    messages: chat.messages
      .filter((m) => !m.streaming && m.content.trim())
      .map((m) => ({ role: m.role, content: m.content })),
  };

  const sidebar = (
    <ConversationSidebar
      user={user}
      conversations={conversations}
      // A first turn's chat is the open one from the moment it is saved, not when its run ends.
      activeConversationId={chat.conversationId ?? chat.activeConversation}
      // Where the runs are, not where the user is looking: switching chats
      // mid-run must not move the marker off the chat that is working.
      runningConversationIds={chat.busy ? chat.runningConversationIds : []}
      contextTokens={chat.contextTokens}
      contextWindow={chat.contextWindow}
      lastTokens={chat.lastTokens}
      usageRefreshSignal={chat.busy}
      searchRequest={searchRequest}
      onSelect={(id) => { void selectConversation(id); if (narrow()) setSidebarOpen(false); }}
      onNewChat={() => { newChat(); if (narrow()) setSidebarOpen(false); }}
      onClose={() => setSidebar(false)}
      onOpenSettings={() => setShowSettings(true)}
      onOpenFiles={() => { setShowFiles(true); if (narrow()) setSidebarOpen(false); }}
      onOpenSkills={() => setShowSkills(true)}
      onOpenMemory={() => setShowMemory(true)}
      onOpenConnectors={() => setShowConnectors(true)}
      onOpenKeys={() => setShowVault(true)}
      onOpenContinue={() => setShowContinue(true)}
      onOpenUpgrade={() => setShowUpgrade(true)}
      onOpenSpend={() => { setShowSpend(true); if (narrow()) setSidebarOpen(false); }}
      onLogout={() => void handleLogout()}
      onDeleted={removedConversation}
      onImported={refreshConversations}
      onRename={renameChat}
      compact={!desktop}
      projects={projects}
      project={project}
      projectChats={projectChats?.id === projectId ? projectChats?.chats ?? null : null}
      onOpenProject={(id) => { setProjectId(id); newChat(); }}
      onEditProject={(p) => setEditingProject({ project: p })}
      onOpenSchedules={() => { setShowSchedules(true); if (narrow()) setSidebarOpen(false); }}
    />
  );

  return (
    <MotionConfig reducedMotion={reduceMotion ? 'always' : 'user'}>
    <div className="relative flex h-dvh gap-0 overflow-hidden">
      {retiredNotice && (
        <div
          role="status"
          className="glass absolute inset-x-3 top-3 z-50 flex items-start gap-3 rounded-xl px-4 py-3 text-sm text-ink-100"
        >
          <span className="flex-1">{retiredNotice}</span>
          <button
            type="button"
            className="shrink-0 rounded px-2 py-0.5 text-xs text-ink-400 hover:text-ink-100"
            onClick={() => setRetiredNotice(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Desktop: a flush sidebar that slides away */}
      {desktop && (
        <div
          className={clsx(
            'shrink-0 overflow-hidden transition-[width] duration-200 ease-out',
            sidebarOpen ? 'w-[260px]' : 'w-0',
          )}
        >
          <div className="h-full w-[260px] overflow-hidden border-r border-elev/10 bg-side">{sidebarOpen && sidebar}</div>
        </div>
      )}

      {/* Phone: the same sidebar over the chat, with a scrim */}
      <AnimatePresence>
        {!desktop && sidebarOpen && (
          <>
            <motion.div
              key="scrim"
              className="fixed inset-0 z-30 bg-black/60"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setSidebarOpen(false)}
            />
            <motion.div
              key="drawer"
              className="fixed inset-y-0 left-0 z-40 w-[min(85vw,330px)] overflow-hidden bg-side shadow-[var(--glass-shadow-strong)]"
              initial={{ x: '-105%' }}
              animate={{ x: 0 }}
              exit={{ x: '-105%' }}
              transition={{ duration: 0.22, ease: 'easeOut' }}
            >
              {sidebar}
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Main chat panel */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <ChatTopBar
          title={activeTitle}
          conversationId={chat.conversationId}
          // On a phone the sidebar is an overlay, so the chat always needs a way to open it.
          sidebarOpen={sidebarOpen && desktop}
          onOpenSidebar={() => setSidebar(true)}
          savedUsd={savedUsd}
          spentUsd={spentUsd}
          savedReplies={savedReplies}
          onShowWhy={() => { if (lastWithWhy) setWhyRequest({ messageId: lastWithWhy.id, seq: Date.now() }); }}
          onOpenSpend={() => setShowSpend(true)}
          onRename={renameChat}
          onContinueElsewhere={() => setShowContinue(true)}
          onOpenFiles={() => setShowFiles(true)}
          onDeleteChat={() => void deleteActive()}
          onNewChat={newChat}
          project={activeId ? projects.find((p) => p.id === activeProjectId) : undefined}
          projects={projects}
          onMove={(to) => { if (chat.conversationId) void moveChat(chat.conversationId, to); }}
          onShare={() => setSharing(true)}
        />
        <div className="min-h-0 flex-1">
          <ChatPanel
            messages={chat.messages}
            // This chat's run only: a run left going in another chat is not this one's progress.
            busy={chat.busyHere}
            // Other chats may run alongside, up to the plan's limit: at the limit, this one waits.
            elsewhereBusy={chat.busy && !chat.busyHere && (chat.startWaits || (runLimit !== null && chat.runCount >= runLimit))}
            error={chat.error}
            status={chat.status}
            hasProviders={providers.length > 0}
            thinkingUnavailable={providers.length > 0 && providers.every((p) => p.type === 'azure')}
            thinking={chat.thinking}
            onThinkingChange={chat.setThinking}
            // Always there once the server's config is known: with workspaces off the button's menu
            // says so, rather than the feature looking missing.
            workspace={workspace.enabled ? {
              devices: workspace.devices, known: workspace.devicesKnown, loading: workspace.loading, failed: workspace.failed,
              selected: workspace.selected, onSelect: workspace.select, onOpen: workspace.refresh,
              sandbox: workspace.sandbox, relay: config?.workspaceRelay === true,
              python: config?.sandboxRuntimes?.python ?? false,
              linux: config?.sandboxRuntimes?.linux ?? config?.browserSandbox === true,
            } : config ? {
              devices: [], known: true, loading: false, selected: undefined, onSelect: () => {}, onOpen: () => {}, unavailable: true,
            } : undefined}
            openLocalFile={workspace.enabled ? (path: string) => openSandboxFile((['python', 'linux'] as const).map((rt) => ownedSandbox(rt, { chat: chat.activeConversation, run: workspace.view?.runId }, false)), path, saveBytes) : undefined}
            listLocalFiles={workspace.enabled ? listLocalFiles : undefined}
            workspaceRun={workspace.enabled ? { view: workspace.view, awaitingConsent: workspace.awaitingConsent, awaitingDeviceName: workspace.awaitingDeviceName, sandboxFor: (runId: string, runtime: SandboxRuntime) => ownedSandbox(runtime, { chat: chat.activeConversation, run: runId }, false) } : undefined}
            skills={skills}
            skillId={skillId}
            onSkillChange={setSkillId}
            onSend={send}
            onStop={chat.stop}
            browserLiveView={chat.browserLiveView}
            browserActive={chat.browserActive}
            browserFrame={chat.browserFrame}
            browserTaskId={chat.browserTaskId}
            browserStreaming={chat.browserStreaming}
            browserHuman={chat.browserHuman}
            browserCapturing={chat.browserCapturing}
            browserConfirmed={chat.browserConfirmed}
            browserNotice={chat.browserNotice}
            browserDevice={chat.browserDevice}
            browserSteps={chat.browserSteps}
            onFocusBrowser={chat.focusBrowser}
            onTakeOverBrowser={chat.takeOverBrowser}
            onHandBackBrowser={chat.handBackBrowser}
            onBrowserInput={chat.sendBrowserInput}
            onBrowserCapture={chat.setBrowserCapture}
            onBrowserFrameShown={chat.markBrowserFrameShown}
            toolApprovals={chat.toolApprovals}
            onDecideToolApproval={chat.resolveToolApproval}
            onStopBrowser={chat.stopBrowser}
            onRegenerate={chat.regenerate}
            onEditMessage={chat.editMessage}
            onDeleteMessage={chat.deleteMessage}
            onSelectSibling={chat.selectSibling}
            routingMode={chat.routingMode}
            onRoutingModeChange={chat.setRoutingMode}
            forceTier={chat.forceTier}
            onForceTierChange={chat.setForceTier}
            webSearch={chat.webSearch}
            onWebSearchChange={chat.setWebSearch}
            clarifications={chat.clarifications}
            onAnswerClarification={chat.answerClarification}
            browserMode={chat.browserMode}
            onBrowserModeChange={chat.setBrowserMode}
            browserAvailable={hostedBrowser || ownBrowser || ownEndpoint || toDesktop}
            browserOwnOnly={(ownBrowser || ownEndpoint || toDesktop) && !hostedBrowser}
            runDetail={detail}
            userName={(user.name ?? '').trim().split(/\s+/)[0] || undefined}
            contextTokens={chat.contextTokens}
            contextWindow={chat.contextWindow}
            onAddKey={() => setShowVault(true)}
            onManageSkills={() => setShowSkills(true)}
            onManageConnectors={() => setShowConnectors(true)}
            whyRequest={whyRequest}
            onOpenSpend={() => setShowSpend(true)}
            approval={chat.approval}
            compactionNotice={chat.compactionNotice}
            providerNotice={chat.providerNotice}
            knowledgeNotice={chat.knowledgeNotice}
            browserRefusedNotice={chat.browserRefusedNotice}
            browserDeviceNotice={chat.browserDeviceNotice}
            browserAllowance={browserAllowance}
            activity={chat.activity}
          />
        </div>
      </main>

      <AnimatePresence>
        {/* Settings renders FIRST so that a sub-modal opened from it (Skills,
            Memory, API keys…) paints ABOVE Settings' briefly-exiting backdrop
            instead of behind it — otherwise the exiting scrim eats clicks. */}
        {showSettings && (
          <SettingsModal
            user={user}
            providers={providers}
            browserRelay={config?.browserRelay === true}
            workspaceRelay={config?.workspaceRelay === true}
            onBrowserPrefsChange={setBrowserPrefs}
            onClose={() => setShowSettings(false)}
            onOpenSkills={() => setShowSkills(true)}
            onOpenMemory={() => setShowMemory(true)}
            onOpenConnectors={() => setShowConnectors(true)}
            onOpenKeyVault={() => setShowVault(true)}
            onOpenUpgrade={() => setShowUpgrade(true)}
            onLogout={handleLogout}
            onLocalModelChange={setLocalModelOn}
            onReduceMotionChange={setReduceMotion}
            theme={theme}
            onThemeChange={changeTheme}
            density={densityMode}
            onDensityChange={changeDensity}
            runDetail={detail}
            onRunDetailChange={changeDetail}
            onChatsCleared={() => { setConversations([]); newChat(); refreshConversations(); }}
          />
        )}
        {/* A parked run waiting on a decision. Rendered ahead of the other
            modals because the run is blocked until it is answered — everything
            else can wait, this cannot. */}
        {chat.escalations.length > 0 && (
          <EscalationModal
            requests={chat.escalations}
            onResolve={chat.resolveEscalation}
            // Dismissing is 'skip', not silence: the run is parked, so closing
            // the window without an answer would leave it waiting out the full
            // timeout and then failing the section for no reason. Applied to
            // every section in the window, because that reasoning is about each
            // of them rather than about whichever was on top.
            onDismiss={chat.skipAllEscalations}
            // The countdown running out is not a decision — the server already
            // failed the section, so only clear that prompt.
            onExpire={chat.clearEscalation}
          />
        )}
        {showVault && (
          <Modal title="API keys" onClose={() => setShowVault(false)}>
            <KeyVault
              keys={providers}
              onChange={updateProviders}
              webSearch={webSearch}
              onWebSearchChange={updateWebSearch}
              syncEnabled={!!user}
              onFirstKey={() => {
                setShowVault(false);
                toast('Key saved. Ask Cascade anything.');
                // Back to what they came to type, once the window has let go of the focus.
                setTimeout(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Cascade"]')?.focus(), 250);
              }}
            />
          </Modal>
        )}
        {showUpgrade && (
          <Modal title="Upgrade" onClose={() => setShowUpgrade(false)} maxWidth="max-w-lg">
            <UpgradeModal />
          </Modal>
        )}
        {showMemory && <MemoryModal onClose={() => setShowMemory(false)} socket={socket} providers={providers} />}
        {showConnectors && <ConnectorsModal onClose={() => setShowConnectors(false)} />}
        {showSpend && (
          <SpendReport
            onClose={() => setShowSpend(false)}
            onOpenChat={(id) => { setShowSpend(false); void selectConversation(id); }}
          />
        )}
        {showFiles && <FilesPanel onClose={() => setShowFiles(false)} onUpgrade={() => { setShowFiles(false); setShowUpgrade(true); }} />}
        {showSkills && (
          <SkillsModal
            skills={skills}
            onClose={() => setShowSkills(false)}
            onChange={refreshSkills}
            activeSkillId={skillId}
            onUse={setSkillId}
            useLocked={chat.busy}
            socket={socket}
            providers={providers}
          />
        )}
        {sharing && chat.conversationId && (
          <ShareDialog
            key={chat.conversationId}
            conversationId={chat.conversationId}
            messages={chat.messages.filter((m) => !m.streaming).length}
            onClose={() => setSharing(false)}
          />
        )}
        {editingProject && (
          <ProjectDialog
            project={editingProject.project}
            onClose={() => setEditingProject(null)}
            onSaved={(saved) => {
              setEditingProject(null);
              setProjects((prev) => [...prev.filter((p) => p.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)));
              if (!editingProject.project) { setProjectId(saved.id); newChat(); }
            }}
            onDeleted={() => { setEditingProject(null); setProjectId(null); refreshConversations(); }}
          />
        )}
        {showSchedules && (
          <SchedulesModal
            providers={providers}
            refreshSignal={taskRan}
            onOpenChat={(id) => { setShowSchedules(false); void selectConversation(id); }}
            onClose={() => setShowSchedules(false)}
          />
        )}
        {showContinue && (
          <ContinueModal
            transcript={continueTranscript}
            onClose={() => setShowContinue(false)}
            onRedeemed={handleRedeemed}
          />
        )}
        {desktopHandoff !== null && (
          <ContinueModal
            transcript={{
              ...continueTranscript,
              messages: [
                ...continueTranscript.messages,
                { role: 'user', content: desktopHandoff.prompt, ...(desktopHandoff.files.length ? { attachments: desktopHandoff.files } : {}) },
              ],
            }}
            notice={desktopHandoffNotice(desktopHandoff.files.map(handoffFileName), desktopHandoff.missed)}
            {...(browserPrefs?.offers.device ? {
              alternative: {
                label: 'Use my devices instead',
                detail: 'Switches Settings → Browser to My devices and sends this message to your browser extension, CLI or desktop app, whichever is online.',
                onChoose: sendViaMyDevices,
              },
            } : {})}
            onClose={closeDesktopHandoff}
            onRedeemed={handleRedeemed}
          />
        )}
        {chat.contextApprovals.length > 0 && (
          <ContextApprovalDialog infos={chat.contextApprovals} onResolve={chat.resolveContextApproval} />
        )}
      </AnimatePresence>
      <Toaster />
    </div>
    </MotionConfig>
  );
}
