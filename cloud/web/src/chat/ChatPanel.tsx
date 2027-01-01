import { useEffect, useRef, useState } from 'react';
import type { BrowserAllowanceView } from './browserAllowance.js';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, ArrowDown, KeyRound, Layers, ChevronDown, Search, BookOpen, Calendar, Globe, GitBranch, MonitorPlay } from 'lucide-react';
import CascadeMark from '../components/CascadeMark.js';
import { flyDrop } from './motion.js';
import { useFollowEnd } from '@cascade/follow';
import { answerArrived, messageSent } from '@cascade/speech';
import Message, { splitThinking } from './Message.js';
import Composer, { type WorkspacePicker } from './Composer.js';
import WorkspaceRunCard from './WorkspaceRunCard.js';
import { LocalFileContext, LocalFilesListContext, type ListLocalFiles, type OpenLocalFile } from '../components/localFileLinks.js';
import type { SandboxOffer, WorkspaceRunView } from '../lib/workspaceRun.js';
import SandboxOfferCard from './SandboxOfferCard.js';
import type { BrowserSandbox, SandboxRuntime } from '../sandbox/sandbox.js';
import type { ThinkingLevel } from '../lib/prefs.js';
import PlanNotice from './PlanNotice.js';
import ActivityDrawer from './ActivityDrawer.js';
import { ReviewCard } from './ReviewCard.js';
import type { ActivityNode, BrowserStep, ChatMessage, ForceTier, PlanApproval, RoutingMode, SendInput , ReviewSummary} from './useChatSession.js';
import type { Skill } from '../lib/types.js';
import { useMediaQuery } from '../lib/useMediaQuery.js';
import { BrowserLiveView } from './BrowserLiveView.js';
import type { BrowserInputEvent } from './BrowserLiveView.js';
import { ToolApprovalPrompt } from './ToolApprovalPrompt.js';
import KeysText from './KeysText.js';
import { ClarificationPrompt } from './ClarificationPrompt.js';
import { takePendingPrompt } from '../lib/pendingPrompt.js';
import { useEngineStatus } from '../lib/localModel/useEngineStatus.js';
import { SaidInChat, UpNextList } from './SaidList.js';
import type { Said, UpNext } from './useSaid.js';
import type { ToolApproval } from './useChatSession.js';
import { keyOf } from './steadyKeys.js';

interface Props {
  /** The environment picker in the composer; absent when the server has no workspace relay. */
  workspace?: WorkspacePicker;
  /** The run working in a folder on the user's computer, if this conversation has one. */
  workspaceRun?: { view: WorkspaceRunView | undefined; awaitingConsent: boolean; awaitingDeviceName: string; sandboxFor?: (runId: string, runtime: SandboxRuntime) => Pick<BrowserSandbox, 'files' | 'read' | 'given' | 'life' | 'onWork'> & Partial<Pick<BrowserSandbox, 'onStatus'>> | null; offer?: SandboxOffer; onAnswerOffer?: (on: boolean) => void };
  /** Saves a file a reply links to from this chat's sandbox; absent when there is none. */
  openLocalFile?: OpenLocalFile;
  /** Every file in this chat's sandboxes now: a reply's backticked paths that are there get a card. */
  listLocalFiles?: ListLocalFiles;
  /** The chat on screen. */
  chatId?: string | null;
  completeActive?: boolean;
  messages: ChatMessage[];
  /** A run is going in the chat on screen. */
  busy: boolean;
  /** Other chats' runs are at the plan's limit (see Composer). */
  elsewhereBusy?: boolean;
  error: string | null;
  status: string | null;
  hasProviders: boolean;
  /** Every provider is an Azure deployment, which takes no thinking setting. */
  thinkingUnavailable?: boolean;
  thinking?: ThinkingLevel;
  onThinkingChange?: (level: ThinkingLevel) => void;
  skills: Skill[];
  skillId: string;
  onSkillChange: (id: string) => void;
  onSend: (input: SendInput) => void;
  onStop: () => void;
  /** Say something to the run going on here. */
  onSay?: (text: string) => void;
  /** What was said to it, and what goes once it is over (useSaid.ts). */
  said?: readonly Said[];
  upNext?: readonly UpNext[];
  onSetCourse?: (id: string, as: 'change' | 'next') => void;
  onTakeBack?: (id: string) => void;
  onSendWaiting?: (id: string) => void;
  onRegenerate: (assistantId?: string) => void;
  /** Branching: edit a user turn (forks a new branch and re-runs). */
  onEditMessage: (messageId: string, newText: string) => void;
  /** Branching: delete a message and its whole subtree. */
  onDeleteMessage: (messageId: string) => void;
  /** Branching: switch the active path to a sibling (the < n/m > arrows). */
  onSelectSibling: (messageId: string) => void;
  routingMode: RoutingMode;
  onRoutingModeChange: (m: RoutingMode) => void;
  forceTier: ForceTier;
  onForceTierChange: (t: ForceTier) => void;
  webSearch: boolean;
  clarifications: import('./useChatSession.js').ClarificationRequest[];
  onAnswerClarification: (requestId: string, answers: import('./useChatSession.js').ClarificationAnswer[]) => void;
  browserMode: boolean;
  onBrowserModeChange: (on: boolean) => void;
  /** False on a deployment with no hosted browser: the chip is absent, not inert. */
  browserAvailable: boolean;
  /** The only browser is the user's own Chrome, through the extension. */
  browserOwnOnly?: boolean;
  onWebSearchChange: (on: boolean) => void;
  /** Show the plan and the agent tree while a run works (Settings → Appearance). */
  runDetail: boolean;
  /** First name for the empty state's greeting. */
  userName?: string;
  /** Size of this chat against the model's window, for the "filling up" note. */
  contextTokens?: number;
  contextWindow?: number;
  onAddKey?: () => void;
  /** Whether a person can use their own GitHub Copilot plan on this server. */
  copilotOffered?: boolean;
  onManageSkills?: () => void;
  onManageConnectors?: () => void;
  /** Open /why on one reply (the top bar's saved figure asks for the latest). */
  whyRequest?: { messageId: string; seq: number } | null;
  /** Opens the spend & savings report (from a reply's /why). */
  onOpenSpend?: () => void;
  approval: PlanApproval | null;
  compactionNotice: string | null;
  providerNotice: string | null;
  knowledgeNotice: string | null;
  /** This run was refused the browser: every session was in use, or today's were spent. */
  browserRefusedNotice?: string | null;
  /** Which of the user's devices this run's browser is on, or why it has none. Shown while it works. */
  browserDeviceNotice?: { text: string; warn: boolean } | null;
  /** Today's browser sessions against the plan's allowance, when the server reports it. */
  browserAllowance?: BrowserAllowanceView;
  activity: ActivityNode[];
  /** Where the agent's browser can be watched, while it has one. */
  browserLiveView?: string | undefined;
  /** A browser is attached, whether or not the provider can stream it. */
  browserActive?: boolean;
  /** The newest frame of that browser, streamed by the page itself over CDP. */
  browserFrame?: { data: string; width: number; height: number; generation?: number } | undefined;
  /** Which run's browser the panel is showing. Its view identity, not a label. */
  browserTaskId?: string | undefined;
  /** The server confirmed the stream started, so an empty panel is worth explaining. */
  browserStreaming?: boolean;
  /** The user, not the agent, is driving that browser right now. */
  browserHuman?: boolean;
  /** Whether it is still being pictured while they drive it. */
  browserCapturing?: boolean;
  browserConfirmed?: boolean;
  /** Something the browser refused to do for this conversation. */
  browserNotice?: string | undefined;
  /** Set when the run is in the user's own browser: see BrowserLiveView. */
  browserDevice?: { name: string } | undefined;
  browserSteps?: BrowserStep[] | undefined;
  onFocusBrowser?: () => void;
  /** Ask for the browser, and give it back. */
  onTakeOverBrowser?: () => void;
  onHandBackBrowser?: () => void;
  /** One thing the user did to the page while holding it. */
  onBrowserInput?: (event: BrowserInputEvent) => void;
  /** Pause or resume the picture without giving the page back. */
  onBrowserCapture?: (on: boolean) => void;
  onBrowserFrameShown?: (taskId: string, generation: number) => void;
  /** Dangerous tool calls waiting on the user. */
  toolApprovals?: ToolApproval[];
  onDecideToolApproval?: (requestId: string, approved: boolean, always?: boolean) => void;
  /** Withdraw the browser from the run, without stopping the run itself. */
  onStopBrowser?: () => void;
}

export default function ChatPanel({
  workspace, workspaceRun, openLocalFile, listLocalFiles,
  chatId, messages, busy, completeActive, elsewhereBusy = false, error, status, hasProviders, thinkingUnavailable, thinking, onThinkingChange, skills, skillId, onSkillChange, onSend, onStop, onRegenerate,
  onSay, said = [], upNext = [], onSetCourse, onTakeBack, onSendWaiting,
  onEditMessage, onDeleteMessage, onSelectSibling,
  routingMode, onRoutingModeChange, forceTier, onForceTierChange, webSearch, onWebSearchChange,
  clarifications, onAnswerClarification,
  browserMode, onBrowserModeChange, browserAvailable, browserOwnOnly, runDetail, userName, contextTokens = 0, contextWindow = 0,
  onAddKey, copilotOffered, onManageSkills, onManageConnectors, whyRequest, onOpenSpend, approval,
  compactionNotice, providerNotice, knowledgeNotice, browserRefusedNotice, browserDeviceNotice, browserAllowance, activity, browserLiveView, browserActive,
  browserFrame, browserTaskId, browserStreaming, browserHuman, browserCapturing, browserConfirmed, browserNotice,
  onStopBrowser, onTakeOverBrowser, onHandBackBrowser, onBrowserInput, onBrowserCapture,
  browserDevice, browserSteps, onFocusBrowser,
  onBrowserFrameShown,
  toolApprovals, onDecideToolApproval,
}: Props) {
  const threadRef = useRef<HTMLDivElement>(null);
  const statusMarkRef = useRef<HTMLSpanElement>(null);
  const wasBusy = useRef(busy);
  const [activityOpen, setActivityOpen] = useState(false);
  const [draftRequest, setDraftRequest] = useState<{ text: string; seq: number; add?: boolean } | null>(null);
  // A prompt poured into the landing page before signing in lands in the
  // composer, ready to edit or send. Taken once, and never sent by itself.
  useEffect(() => {
    const pending = takePendingPrompt();
    if (pending) setDraftRequest({ text: pending, seq: Date.now() });
  }, []);
  // The browser gets a pane of its own where there is room for one beside the
  // thread; on a narrower screen it stays above the composer, so its Stop
  // control is never scrolled away with the messages.
  const wide = useMediaQuery('(min-width: 1024px)');
  // The opt-in on-device model, while it loads (it never loads unless that is on).
  const localModel = useEngineStatus();

  // Follow the conversation for as long as the reader is at its end. The thread itself is scrolled:
  // scrollIntoView would scroll every ancestor too, the overflow-hidden ones included, and could
  // push the top bar and thread off screen above the composer.
  const { following, toEnd } = useFollowEnd(threadRef, chatId, messages.reduce((n, m) => n + (m.role === 'user' ? 1 : 0), 0));

  // A run starting: a drop leaves the composer's button and falls into the
  // run's Cascade mark, so the hand-off from you to the organization is seen.
  useEffect(() => {
    const started = busy && !wasBusy.current;
    wasBusy.current = busy;
    if (!started) return;
    let raf = 0, tries = 0;
    const launch = () => {
      const from = document.querySelector('[data-composer-action]');
      const to = statusMarkRef.current;
      if (from && to) { void flyDrop(from, to); return; }
      if (tries++ < 90) raf = requestAnimationFrame(launch);
    };
    raf = requestAnimationFrame(launch);
    return () => cancelAnimationFrame(raf);
  }, [busy]);

  // Which tiers are working right now, to light those arcs of the status mark.
  const litTiers = Array.from(new Set(activity
    .filter((n) => !/COMPLETE|DONE|FAIL|ERROR|BLOCK|SKIP|CANCEL/i.test(n.status))
    .map((n) => (n.role.startsWith('T1') ? 0 : n.role.startsWith('T2') ? 1 : n.role.startsWith('T3') ? 2 : -1))
    .filter((i) => i >= 0)));

  // The most recent verdict across the live tiers. Reviews come from T1, so
  // there is at most one in flight; scanning the whole list rather than
  // assuming a position keeps this correct if that ever stops being true.
  const latestReview = activity.reduce<ReviewSummary | undefined>(
    (found, node) => node.review ?? found,
    undefined,
  );

  // The answer watched here is complete: the finished reply has taken the streaming one's place.
  const last = messages.at(-1);
  // A status reply should stay in view even after the streamed answer fills the screen.
  const during = last?.streaming ? said.filter((s) => s.status !== 'answered') : [];
  const below = last?.streaming ? said.filter((s) => s.status === 'answered') : said;
  const wasStreaming = useRef(false);
  useEffect(() => {
    if (wasStreaming.current && last?.role === 'assistant' && !last.streaming && !last.cancelled) {
      answerArrived(splitThinking(last.content).answer);
    }
    wasStreaming.current = last?.streaming === true;
  }, [last]);
  const empty = messages.length === 0 && !busy;
  // The status line clears when the answer starts streaming, but the run is
  // still working until it ends: its plan and tree stay for the whole of it.
  const detailShown = runDetail && (!!approval || activity.length > 0);
  // On a phone the plan and the tree of agents fold behind the status line's Details,
  // even with run details set to show: open, they pushed the reply off a small screen
  // and repeated the status line word for word.
  const phone = useMediaQuery('(max-width: 639px)');
  const detailAlways = runDetail && !phone;
  const shownStatus = status ?? (phone && detailShown ? 'Working…' : null);
  // Whether the status line opens something: the tree, or (with run details on) the plan.
  const canFold = !detailAlways && (activity.length > 0 || (runDetail && !!approval));
  const ctxWindow = contextWindow > 0 ? contextWindow : 128_000;
  const ctxFull = contextTokens > 0 && contextTokens / ctxWindow >= 0.85;

  const suggestions: Array<{ label: string; prompt: string; icon: React.ReactNode; browser?: boolean }> = [
    { label: 'Research a topic', prompt: 'Build a competitor report on AI coding CLIs and export it as a Word doc', icon: <BookOpen size={14} /> },
    { label: 'Plan something', prompt: 'Plan a team offsite', icon: <Calendar size={14} /> },
    ...(browserAvailable ? [{ label: 'Check a live page', prompt: 'Open example.com/pricing and tell me the Team plan price with annual billing', icon: <Globe size={14} />, browser: true }] : []),
    { label: 'Summarise repos', prompt: 'Summarise every repository in our GitHub org', icon: <GitBranch size={14} /> },
  ];

  const browserView = (
    <BrowserLiveView
      key={browserTaskId ?? 'no-browser-task'}
      active={browserActive === true}
      liveViewUrl={browserLiveView}
      frame={browserFrame}
      taskId={browserTaskId}
      streaming={browserStreaming}
      human={browserHuman}
      capturing={browserCapturing}
      confirmed={browserConfirmed}
      notice={browserNotice}
      device={browserDevice}
      steps={browserSteps}
      {...(onFocusBrowser ? { onFocus: onFocusBrowser } : {})}
      onStop={() => onStopBrowser?.()}
      onTakeOver={() => onTakeOverBrowser?.()}
      onHandBack={() => onHandBackBrowser?.()}
      onInput={(e) => onBrowserInput?.(e)}
      onCapture={(on) => onBrowserCapture?.(on)}
      onFrameShown={(g) => { if (browserTaskId) onBrowserFrameShown?.(browserTaskId, g); }}
    />
  );
  const paneOpen = wide && browserActive === true;

  const note = 'flex items-center gap-2 text-[12.5px] text-ink-300';

  return (
    <LocalFileContext.Provider value={openLocalFile ?? null}>
    <LocalFilesListContext.Provider value={listLocalFiles ?? null}>
      <div className="flex h-full min-h-0">
        <div className={`relative flex min-w-0 flex-1 flex-col ${empty ? 'justify-center' : ''}`}>
          {/* `relative`: the thread is the containing block for anything
              absolutely placed in it (the receipts' screen-reader labels), so
              its scrolling clips them rather than letting them stretch the page. */}
          <div ref={threadRef} className={empty ? 'flex-none px-5 pb-[18px] pt-2.5' : 'relative min-h-0 flex-1 overflow-y-auto px-5 pb-7 pt-3'}>
            {empty ? (
              <motion.div
                className="flex flex-col items-center gap-3.5 text-center"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4 }}
              >
                <CascadeMark size={40} animate={false} className="cz-draw-mark" />
                <h1 className="m-0 font-serif text-[clamp(28px,4.2vw,38px)] font-normal tracking-[-0.015em] text-ink-50">
                  {greeting()}{userName ? `, ${userName}` : ''}
                </h1>
              </motion.div>
            ) : (
              <div className="mx-auto flex max-w-[720px] flex-col gap-[26px]">
                <AnimatePresence initial={false}>
                  {messages.map((m) => (
                    <motion.div
                      key={keyOf(m)}
                      layout="position"
                      initial={m.role === 'user' ? { opacity: 0, y: 28, scale: 0.97 } : { opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0 }}
                      transition={m.role === 'user' ? { type: 'spring', stiffness: 380, damping: 26 } : { duration: 0.25, ease: 'easeOut' }}
                    >
                      {/* What was asked for along the way, between the request and its answer. */}
                      {m.role === 'assistant' && (m.streaming
                        ? during.length > 0 && <div className="mb-[26px]"><SaidInChat items={during} live onLater={(id) => onSetCourse?.(id, 'next')} /></div>
                        : m.steered && <SaidInChat items={m.steered} />)}
                      <Message
                        message={m}
                        busy={busy}
                        whyRequest={whyRequest?.messageId === m.id ? whyRequest.seq : undefined}
                        onRegenerate={m.role === 'assistant' && !m.streaming ? () => { messageSent(false); onRegenerate(m.id); } : undefined}
                        onEdit={m.role === 'user' ? (text) => { messageSent(false); onEditMessage(m.id, text); } : undefined}
                        onDelete={!m.streaming ? () => onDeleteMessage(m.id) : undefined}
                        onSelectSibling={onSelectSibling}
                        onOpenSpend={onOpenSpend}
                      />
                    </motion.div>
                  ))}
                </AnimatePresence>
                {busy && <SaidInChat items={below} live onLater={(id) => onSetCourse?.(id, 'next')} />}
                {compactionNotice && (
                  <div className={note}><Layers size={14} className="shrink-0 text-ink-500" /><span>{compactionNotice}</span></div>
                )}
                {providerNotice && (
                  <div className={note}><AlertTriangle size={14} className="shrink-0 text-warning-500" /><span><KeysText text={providerNotice} onOpen={onAddKey} /></span></div>
                )}
                {busy && browserDeviceNotice && (
                  <div role="status" className={note}>
                    {browserDeviceNotice.warn
                      ? <AlertTriangle size={14} className="shrink-0 text-warning-500" />
                      : <MonitorPlay size={14} className="shrink-0 text-ink-500" />}
                    <span>{browserDeviceNotice.text}</span>
                  </div>
                )}
                {browserRefusedNotice && (
                  <div role="status" className={note}><AlertTriangle size={14} className="shrink-0 text-warning-500" /><span>{browserRefusedNotice}</span></div>
                )}
                {workspaceRun?.offer && <SandboxOfferCard offer={workspaceRun.offer} onAnswer={workspaceRun.onAnswerOffer ?? (() => {})} />}
                {workspaceRun && (
                  <WorkspaceRunCard view={workspaceRun.view} awaitingConsent={workspaceRun.awaitingConsent} awaitingDeviceName={workspaceRun.awaitingDeviceName} onAsk={(text) => setDraftRequest({ text, seq: Date.now(), add: true })} {...(workspaceRun.sandboxFor ? { sandboxFor: workspaceRun.sandboxFor } : {})} />
                )}
                {knowledgeNotice && (
                  <div className={note}><Search size={14} className="shrink-0 text-ink-500" /><span>{knowledgeNotice}</span></div>
                )}
                {busy && (status || detailShown || latestReview) && (
                  <motion.div className="grid grid-cols-[3px_1fr] gap-4" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}>
                    {/* The spine: the brand ramp flowing down beside live work. */}
                    <div className="cascade-spine rounded-full" aria-hidden="true" />
                    <div className="flex min-w-0 flex-col gap-2.5">
                      {shownStatus && (
                      <button
                        type="button"
                        onClick={() => canFold && setActivityOpen((o) => !o)}
                        disabled={!canFold}
                        className={`group flex items-center gap-[9px] self-start text-[14px] text-ink-300 ${canFold ? 'cursor-pointer hover:text-ink-50' : 'cursor-default'}`}
                        aria-expanded={detailAlways ? undefined : activityOpen}
                      >
                        <span ref={statusMarkRef} className="inline-flex"><CascadeMark size={18} lit={litTiers} /></span>
                        <AnimatePresence mode="wait" initial={false}>
                          <motion.span
                            key={shownStatus}
                            className="shimmer-text"
                            initial={{ opacity: 0, y: 4 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -4 }}
                            transition={{ duration: 0.18 }}
                          >
                            {shownStatus}
                          </motion.span>
                        </AnimatePresence>
                        {canFold && (
                          <ChevronDown size={13} className={`text-ink-500 transition-transform group-hover:text-ink-300 ${activityOpen ? 'rotate-180' : ''}`} />
                        )}
                      </button>
                      )}
                      {runDetail && (detailAlways || activityOpen) && approval && <PlanNotice approval={approval} />}
                      <AnimatePresence initial={false}>
                        {(detailAlways || activityOpen) && activity.length > 0 && <ActivityDrawer activity={activity} />}
                      </AnimatePresence>
                      {/* A rejected review is shown WITHOUT waiting for the tree to be
                          opened: it explains why the run is repeating itself, which is
                          the one thing a user watching a replan actually needs. */}
                      <AnimatePresence initial={false}>
                        {latestReview && <ReviewCard review={latestReview} />}
                      </AnimatePresence>
                    </div>
                  </motion.div>
                )}
              </div>
            )}
          </div>

          {!empty && (
            <div className="relative z-10 h-0">
              <button
                type="button"
                onClick={toEnd}
                aria-label="Go to the latest text"
                title="Go to the latest text"
                tabIndex={following ? -1 : 0}
                aria-hidden={following}
                className={`cz-latest absolute bottom-3 left-1/2 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-ink-700 bg-ink-900 text-ink-200 shadow-lg transition duration-200 hover:text-ink-50 ${following ? 'pointer-events-none translate-y-2 opacity-0' : ''}`}
              >
                <ArrowDown size={16} />
              </button>
            </div>
          )}
          <div className="flex shrink-0 flex-col gap-2.5 px-5 pb-[max(16px,env(safe-area-inset-bottom))] [&>*]:mx-auto [&>*]:w-full [&>*]:max-w-[720px]" style={empty ? { paddingBottom: '12vh' } : undefined}>
            {error && (
              <div className="flex items-center gap-2 rounded-xl bg-danger-500/[0.08] px-3 py-2 text-[13px] text-danger-300">
                <AlertTriangle size={14} className="shrink-0" />
                <span><KeysText text={error} onOpen={onAddKey} /></span>
              </div>
            )}
            {/* The run is BLOCKED on these, so they sit right above the composer. */}
            <div className="flex max-h-[48vh] flex-col gap-2 overflow-y-auto empty:hidden">
              <ClarificationPrompt clarifications={clarifications} onAnswer={onAnswerClarification} />
              <ToolApprovalPrompt
                approvals={toolApprovals ?? []}
                onDecide={(id, ok, always) => onDecideToolApproval?.(id, ok, always)}
              />
            </div>
            {!paneOpen && browserActive && <div>{browserView}</div>}
            {!hasProviders && (
              <div className={note}>
                <KeyRound size={14} className="shrink-0 text-ink-500" />
                <span className="flex-1">To start, sign in with OpenRouter for free models, or add a key from OpenAI, Anthropic, Google or another AI provider{copilotOffered ? ', or use your GitHub Copilot plan' : ''}.</span>
                {onAddKey && <button type="button" onClick={onAddKey} className="cz-btn cz-btn-ghost cz-btn-sm">Add a key</button>}
              </div>
            )}
            {localModel.stage === 'loading' && (
              <div className={note} role="status">
                <Layers size={14} className="shrink-0 text-ink-500" />
                <span>
                  Loading on-device assist{typeof localModel.progress === 'number' && localModel.progress > 0 ? ` · ${Math.round(localModel.progress * 100)}%` : '…'} Your messages don't wait for it.
                </span>
              </div>
            )}
            {ctxFull && (
              <div className={note}>
                <AlertTriangle size={14} className="shrink-0 text-warning-500" />
                <span>This chat is filling the model's window — start a new chat to keep replies sharp.</span>
              </div>
            )}
            <UpNextList items={upNext} onNow={(id) => onSetCourse?.(id, 'change')} onSend={(id) => onSendWaiting?.(id)} onRemove={(id) => onTakeBack?.(id)} />
            <Composer
              chatId={chatId}
              completeActive={completeActive}
              onSay={onSay}
              skills={skills}
              skillId={skillId}
              onSkillChange={onSkillChange}
              hasProviders={hasProviders}
              onNeedsKey={onAddKey}
              thinkingUnavailable={thinkingUnavailable}
              thinking={thinking}
              onThinkingChange={onThinkingChange}
              busy={busy}
              elsewhereBusy={elsewhereBusy}
              onSend={onSend}
              onStop={onStop}
              routingMode={routingMode}
              onRoutingModeChange={onRoutingModeChange}
              forceTier={forceTier}
              onForceTierChange={onForceTierChange}
              webSearch={webSearch}
              browserMode={browserMode}
              onBrowserModeChange={onBrowserModeChange}
              browserAvailable={browserAvailable}
              browserOwnOnly={browserOwnOnly}
              browserAllowance={browserAllowance ?? null}
              onWebSearchChange={onWebSearchChange}
              onManageSkills={onManageSkills}
              onManageConnectors={onManageConnectors}
              draftRequest={draftRequest}
              workspace={workspace}
            />
            {empty && (
              <div className="flex flex-wrap justify-center gap-2">
                {suggestions.map((sg) => (
                  <button
                    key={sg.label}
                    type="button"
                    className="cz-chip"
                    onClick={() => {
                      if (sg.browser) onBrowserModeChange(true);
                      setDraftRequest({ text: sg.prompt, seq: Date.now() });
                    }}
                  >
                    {sg.icon} {sg.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {paneOpen && (
          <aside aria-label="Browser" className="z-[18] flex w-[min(480px,44%)] shrink-0 flex-col border-l border-elev/10 bg-side">
            <div className="min-h-0 flex-1 overflow-y-auto p-[18px]">{browserView}</div>
          </aside>
        )}
      </div>
    </LocalFilesListContext.Provider>
    </LocalFileContext.Provider>
  );
}

function greeting(now = new Date()): string {
  const h = now.getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}
