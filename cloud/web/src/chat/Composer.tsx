import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { DEFAULT_SKILL, isPickedSkill } from '../lib/skillChoice.js';
import { messageSent, pageDictation } from '@cascade/speech';
import { DictationButton, DictationStatus, useDictation } from './Dictation.js';
import { browserChip, CHECKING, type BrowserAllowanceView } from './browserAllowance.js';
import clsx from 'clsx';
import {
  ArrowUp, Paperclip, X, Loader2, Globe, Square, Zap, FileText, MonitorPlay, Plus, SlidersHorizontal,
  ChevronDown, ChevronRight, Sparkles, Settings2, Plug, Brain, Laptop, Cloud, Wrench, Shuffle, Layers,
} from 'lucide-react';
import Menu, { MenuRows, type MenuItem } from '../components/Menu.js';
import Sheet from '../components/Sheet.js';
import Modal from '../components/Modal.js';
import { createPortal } from 'react-dom';
import { useMediaQuery } from '../lib/useMediaQuery.js';
import { fetchMcpServers, setMcpServerEnabled, uploadImage, uploadDocument, uploadUrl, type McpServer } from '../lib/api.js';
import type { Skill } from '../lib/types.js';
import { THINKING_LEVELS, type ThinkingLevel } from '../lib/prefs.js';
import { AUTO_ENV, CLOUD_ENV, NO_DEVICES_HINT, chosenDeviceName, isComputer, isPlace, pickerOptions, sandboxesHere, type WorkspaceDevice } from '../lib/workspaceRun.js';
import { linuxVmImage } from '../sandbox/tab.js';
import type { ChatAttachment, ForceTier, RoutingMode, SendInput } from './useChatSession.js';

const ALLOWED = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
// Document MIME types + a filename-extension fallback (browsers often report a
// blank or octet-stream type for .md/.csv/.txt). Parsing happens server-side.
const DOC_MIME = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain', 'text/markdown', 'text/csv', 'text/tab-separated-values',
  'application/json', 'text/json', 'application/xml', 'text/xml', 'text/html',
  'text/yaml', 'application/x-yaml', 'text/x-yaml',
]);
const DOC_EXT = /\.(pdf|docx|txt|md|markdown|csv|tsv|json|xml|html?|ya?ml)$/i;
const FILE_ACCEPT =
  'image/png,image/jpeg,image/gif,image/webp,application/pdf,.docx,.txt,.md,.csv,.tsv,.json,.xml,.html,.yaml,.yml';
const MAX_FILES = 6;

function isImage(f: File): boolean {
  return ALLOWED.has(f.type);
}
function isDocument(f: File): boolean {
  return DOC_MIME.has(f.type) || DOC_EXT.test(f.name);
}

// An image is uploaded before it joins the list, so its preview is the
// server's copy (`uploadUrl`), exactly as the sent message will show it —
// not an object URL built in the page from the picked file.
type Pending = ChatAttachment;

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

const ROUTING_MODES: Array<{ value: RoutingMode; label: string; sub: string }> = [
  { value: 'auto', label: 'Auto', sub: 'Best value per step' },
  { value: 'quality', label: 'Quality', sub: 'Stronger models' },
  // 'Economy', not 'Fast': it picks cheaper models, while Depth's Quick
  // decides how much of the organization runs. Two controls, two words.
  { value: 'fast', label: 'Economy', sub: 'Cheaper, quicker models' },
];

/**
 * Depth: how much of the organization a run uses. Stored as the run's root
 * tier (forceTier), named here for what each one does. Same names as the
 * CLI's /depth and the desktop app (core/depth.ts).
 */
const DEPTHS: Array<{ value: ForceTier; label: string; sub: string }> = [
  { value: 'auto', label: 'Auto', sub: 'Cascade decides for each request' },
  { value: 'T3', label: 'Quick', sub: 'One agent works alone: fastest' },
  { value: 'T2', label: 'Standard', sub: 'A manager splits the work across workers' },
  { value: 'T1', label: 'Thorough', sub: 'Planner, managers, workers, review and a fix pass' },
];

/** How many browser sessions are left, for the Browser switch's second line. */
function browserSub(allowance: BrowserAllowanceView, ownOnly: boolean): string {
  // The user's own Chrome is the only browser here: nothing is rationed, and the
  // one thing they need to know is what has to be running for it to work.
  if (ownOnly) return 'Your Chrome, with the Cascade extension on';
  if (allowance === CHECKING) return 'Checking today’s sessions…';
  if (!allowance) return 'A real browser for this run';
  const left = Math.max(0, allowance.limit - allowance.used);
  return left === 0 ? `All ${allowance.limit} used today` : `${left} of ${allowance.limit} left today`;
}

/** The environment picker: where this chat's runs work. Absent only until the server's config is known. */
export interface WorkspacePicker {
  devices: WorkspaceDevice[];
  /** The list has been read at least once. */
  known: boolean;
  loading: boolean;
  /** The last read of the list failed. */
  failed?: boolean;
  /** The chosen device's id; undefined is Cloud. */
  selected: string | undefined;
  onSelect: (deviceId: string | undefined) => void;
  /** The picker opened: re-read the list. */
  onOpen: () => void;
  /**
   * This server has workspaces off. The button is still there, so the feature does not look
   * missing, but its menu says why and offers Cloud only.
   */
  unavailable?: boolean;
  /** A sandbox in this tab is offered. */
  sandbox?: boolean;
  /** The server offers the Python sandbox (it is off without a runner site of its own). */
  python?: boolean;
  /** The server offers the Linux VM. */
  linux?: boolean;
  /** Computers can serve runs here (the workspace relay); without it only Cloud and the sandbox show. */
  relay?: boolean;
}

/** What this server and this device have to offer in this tab. */
export function sandboxOffered(w: Pick<WorkspacePicker, 'sandbox' | 'python' | 'linux'>): { sandbox: boolean; python: boolean; linux: boolean; deviceMemoryGB?: number } {
  const deviceMemoryGB = (navigator as { deviceMemory?: number }).deviceMemory;
  return {
    sandbox: w.sandbox === true,
    python: w.python === true,
    // The Linux VM ships only in builds that downloaded its image (vite.config.ts).
    linux: w.linux === true && linuxVmImage() !== null,
    ...(typeof deviceMemoryGB === 'number' ? { deviceMemoryGB } : {}),
  };
}

interface Props {
  workspace?: WorkspacePicker;
  skills: Skill[];
  skillId: string;
  onSkillChange: (id: string) => void;
  hasProviders: boolean;
  /** Send was pressed with no key to run it on. What was typed stays. */
  onNeedsKey?: () => void;
  /** A run is going in THIS chat: Stop takes Send's place, and what is typed is for that run. */
  busy: boolean;
  chatId?: string | null;
  completeActive?: boolean;
  /** Says something to the run going on. Without it, typing waits for the run to end. */
  onSay?: (text: string) => void;
  /**
   * Runs in OTHER chats of this window already use every run the plan allows at once:
   * Send waits for one to finish, and says so.
   */
  elsewhereBusy?: boolean;
  onSend: (input: SendInput) => void;
  onStop: () => void;
  routingMode: RoutingMode;
  onRoutingModeChange: (m: RoutingMode) => void;
  forceTier: ForceTier;
  onForceTierChange: (t: ForceTier) => void;
  webSearch: boolean;
  browserMode: boolean;
  onBrowserModeChange: (on: boolean) => void;
  browserAvailable: boolean;
  /** The only browser is the user's own Chrome, through the extension (no hosted one). */
  browserOwnOnly?: boolean;
  /** Today's browser sessions against the plan's allowance. See `browserChip`. */
  browserAllowance?: BrowserAllowanceView;
  onWebSearchChange: (on: boolean) => void;
  onManageSkills?: () => void;
  onManageConnectors?: () => void;
  /** A suggestion from the empty state, placed in the box for the user to send or edit. */
  draftRequest?: { text: string; seq: number; /** Behind what is in the box already, not in its place. */ add?: boolean } | null;
  /** Every provider is an Azure deployment, which takes no thinking setting. */
  thinkingUnavailable?: boolean;
  /** The run's thinking level, and how to change it (the chat session owns it). */
  thinking?: ThinkingLevel;
  onThinkingChange?: (level: ThinkingLevel) => void;
}

/** The thinking levels, as the menu offers them. */
const THINKING_OPTIONS: Record<ThinkingLevel, { label: string; sub: string }> = {
  auto: { label: 'Auto', sub: "Each model's default" },
  off: { label: 'Off', sub: 'As little as each model allows' },
  low: { label: 'Low', sub: 'Quick, light reasoning' },
  medium: { label: 'Medium', sub: 'Balanced' },
  high: { label: 'High', sub: 'Thinks longest; slower, costs more' },
};

type MenuKey = 'plus' | 'tools' | 'mode' | 'env' | 'thinking';

/** What the phone's options sheet shows: the summary, or one part of the options. */
type SheetView = 'home' | 'env' | 'tools' | 'routing' | 'depth' | 'thinking' | 'skill';

export default function Composer({
  skills, skillId, onSkillChange, hasProviders, onNeedsKey, busy, chatId, completeActive, onSay, elsewhereBusy = false, onSend, onStop,
  routingMode, onRoutingModeChange, forceTier, onForceTierChange, webSearch, onWebSearchChange,
  browserMode, onBrowserModeChange, browserAvailable, browserOwnOnly = false, browserAllowance, thinkingUnavailable = false, thinking = 'auto', onThinkingChange,
  onManageSkills, onManageConnectors, draftRequest, workspace,
}: Props) {
  const chip = browserChip(browserAllowance ?? null);
  const [input, setInput] = useState('');
  const [pending, setPending] = useState<Pending[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  // Fast answer applies to the next message only, like the prototype's toggle.
  const [fastNext, setFastNext] = useState(false);
  const [review, setReview] = useState(false);
  const selected = workspace?.selected;
  useEffect(() => setReview(false), [input, pending, chatId, selected, busy, browserMode, fastNext, skillId, hasProviders]);
  useEffect(() => {
    if (!review) return;
    const dismiss = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setReview(false); };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [review]);
  // A workspace run uses tools on the user's computer, and a fast answer uses none: the two
  // cannot be asked for together, so choosing a computer turns Fast answer off and holds it off.
  const workspaceChosen = isPlace(workspace?.selected);
  useEffect(() => { if (workspaceChosen) setFastNext(false); }, [workspaceChosen]);
  /** What a chat has without a choice, and what it is called when no place is chosen. */
  const envDefault = workspace && !workspace.unavailable && sandboxesHere(sandboxOffered(workspace)).length ? AUTO_ENV : CLOUD_ENV;
  const envPlain = envDefault === AUTO_ENV && workspace?.selected === undefined ? 'Auto' : 'Cloud';
  const chooseThinking = (level: ThinkingLevel) => onThinkingChange?.(level);
  const [menu, setMenu] = useState<{ key: MenuKey; anchor: HTMLElement } | null>(null);
  // A phone: one row (attach, an options chip, send), and the options in a bottom sheet.
  const compact = useMediaQuery('(max-width: 639px)');
  // The sheet opens on a short summary, one row per kind of option; a row opens just that part.
  const [sheet, setSheet] = useState<SheetView | null>(null);
  const sheetOpen = sheet !== null;
  const [servers, setServers] = useState<McpServer[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  // Grow with the draft, up to a limit, then scroll.
  useEffect(() => {
    const t = textRef.current;
    if (!t) return;
    t.style.height = 'auto';
    t.style.height = `${Math.min(t.scrollHeight, 200)}px`;
  }, [input]);

  useEffect(() => {
    if (!draftRequest) return;
    pageDictation().leave(); // or its next words would be written over this
    setInput((now) => (draftRequest.add && now.trim() ? `${now.trimEnd()}\n${draftRequest.text}` : draftRequest.text));
    textRef.current?.focus();
  }, [draftRequest]);

  // Words appear where the cursor is as they are spoken, to be read and edited before sending.
  const dictation = useDictation(input, setInput, textRef);

  // A run takes its options when it starts, so they are locked until it ends:
  // a switch flipped mid-run would describe a run that never had it.
  useEffect(() => {
    if (busy) { setMenu(null); setSheet(null); }
  }, [busy]);

  // The tools menu lists your connectors; read them when it opens so a change
  // made in the Connectors window shows up here.
  useEffect(() => {
    if (menu?.key !== 'tools' && !sheetOpen) return;
    fetchMcpServers().then((r) => setServers(r.servers)).catch(() => setServers([]));
  }, [menu?.key, sheetOpen]);

  async function addFiles(files: FileList | File[]) {
    const usable = Array.from(files).filter((f) => isImage(f) || isDocument(f));
    if (!usable.length) return;
    setUploadError(null);
    setUploading(true);
    try {
      for (const file of usable) {
        if (pending.length >= MAX_FILES) break;
        try {
          const base64 = await fileToBase64(file);
          if (isImage(file)) {
            const { id, mime } = await uploadImage(file.type, base64);
            setPending((prev) =>
              prev.length >= MAX_FILES ? prev : [...prev, { id, mime, kind: 'image' }],
            );
          } else {
            const res = await uploadDocument(file.type || 'application/octet-stream', base64, file.name);
            setPending((prev) =>
              prev.length >= MAX_FILES
                ? prev
                : [...prev, { id: res.id, mime: res.mime, kind: 'document', filename: res.filename ?? file.name, charCount: res.charCount ?? null }],
            );
          }
        } catch (err) {
          setUploadError(err instanceof Error ? err.message : `Couldn't add "${file.name}".`);
        }
      }
    } finally {
      setUploading(false);
    }
  }

  function removePending(id: string) {
    setPending((prev) => prev.filter((p) => p.id !== id));
  }

  function submit(complete = false) {
    if (complete && (!review || !canSend || !hasProviders || fastNext || browserMode)) return;
    setReview(false);
    if (busy) {
      if (!canSay) return;
      messageSent(dictation.takeDictated());
      onSay!(input);
      setInput('');
      return;
    }
    if (!input.trim() || elsewhereBusy || uploading || dictation.pending) return;
    if (!hasProviders) { onNeedsKey?.(); return; }
    messageSent(dictation.takeDictated());
    onSend({
      prompt: input,
      attachments: pending.map(({ id, mime, kind, filename, charCount }) => ({ id, mime, kind, filename, charCount })),
      fast: fastNext,
      ...(complete ? { completeIn: { chat: chatId ?? '', place: isPlace(selected) ? selected : 'cloud' } } : {}),
    });
    setFastNext(false);
    setInput('');
    setUploadError(null);
    setPending([]);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (dictation.stage === 'recording') void pageDictation().finish();
      else submit();
    } else if (e.key === 'Escape' && dictation.pending) {
      e.preventDefault();
      pageDictation().cancel();
    }
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(e.clipboardData.files);
    if (files.some((f) => isImage(f) || isDocument(f))) {
      e.preventDefault();
      void addFiles(files);
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files);
  }


  async function toggleServer(server: McpServer) {
    const next = !server.enabled;
    setServers((prev) => prev?.map((s) => (s.id === server.id ? { ...s, enabled: next } : s)) ?? prev);
    try { await setMcpServerEnabled(server.id, next); }
    catch { setServers((prev) => prev?.map((s) => (s.id === server.id ? { ...s, enabled: !next } : s)) ?? prev); }
  }

  const skillName = skills.find((s) => s.id === skillId)?.name;
  const openMenu = (key: MenuKey) => (e: React.MouseEvent<HTMLElement>) => {
    const anchor = e.currentTarget;
    setMenu((m) => (m?.key === key ? null : { key, anchor }));
  };

  function itemsFor(key: MenuKey): MenuItem[] {
    if (key === 'env' && workspace?.unavailable) {
      return [
        { kind: 'label', label: 'Where this chat works' },
        { kind: 'radio', label: 'Cloud (no files)', sub: 'Runs here with no access to your files', checked: true, onSelect: () => setMenu(null) },
        { kind: 'separator' },
        { kind: 'custom', key: 'env-off', render: <p className="m-0 px-[9px] py-1 text-[12.5px] leading-snug text-ink-300">This server doesn&apos;t have workspaces turned on, so runs work in the Cloud only.</p> },
        {
          kind: 'custom', key: 'env-selfhost',
          render: (
            <p className="m-0 px-[9px] py-1 text-[12px] leading-snug text-ink-500">
              Running your own server? Set <code className="rounded bg-sunk px-1">WORKSPACE_RELAY</code> and <code className="rounded bg-sunk px-1">BROWSER_RELAY</code> on it.{' '}
              <a href="/docs/workspaces" target="_blank" rel="noopener noreferrer" className="text-accent-500 underline">How workspaces work</a>
            </p>
          ),
        },
      ];
    }
    if (key === 'env' && workspace) {
      const opts = pickerOptions(workspace.devices, workspace.selected, sandboxOffered(workspace));
      const items: MenuItem[] = [{ kind: 'label', label: 'Where this chat works' }];
      for (const o of opts) {
        const isDefault = o.value === envDefault;
        items.push({
          kind: 'radio', label: o.label, ...(o.sub ? { sub: o.sub } : {}),
          checked: workspace.selected === undefined ? isDefault : workspace.selected === o.value,
          disabled: o.disabled,
          ...(o.online !== undefined ? { dot: o.online ? 'on' as const : 'off' as const } : {}),
          ...(o.disabled ? { title: o.sub ?? '' } : {}),
          onSelect: () => { workspace.onSelect(isDefault ? undefined : o.value); setMenu(null); },
        });
      }
      if (workspace.loading && !workspace.known) items.push({ kind: 'custom', key: 'env-loading', render: <p className="m-0 px-[9px] py-1 text-[12.5px] text-ink-500">Looking for your computers…</p> });
      else if (workspace.failed && !workspace.known) items.push({ kind: 'custom', key: 'env-failed', render: <p className="m-0 px-[9px] py-1 text-[12.5px] text-ink-500">Could not load your computers. Try again.</p> });
      else if (workspace.relay !== false && workspace.known && workspace.devices.length === 0) items.push({ kind: 'custom', key: 'env-none', render: <p className="m-0 px-[9px] py-1 text-[12.5px] text-ink-500">{NO_DEVICES_HINT}</p> });
      if (workspaceChosen) items.push({ kind: 'custom', key: 'env-fast', render: <p className="m-0 px-[9px] py-1 text-[12px] text-ink-500">Fast answer is off while a computer or the sandbox is chosen: it uses no tools, so it cannot work there.</p> });
      return items;
    }
    if (key === 'thinking') {
      return [
        { kind: 'label', label: 'Thinking' },
        ...THINKING_LEVELS.map<MenuItem>((level) => ({
          kind: 'radio', label: THINKING_OPTIONS[level].label, sub: THINKING_OPTIONS[level].sub,
          checked: (thinkingUnavailable ? 'auto' : thinking) === level, onSelect: () => chooseThinking(level), disabled: thinkingUnavailable,
        })),
        {
          kind: 'custom', key: 'thinking-azure',
          render: <p className="m-0 px-[9px] py-1 text-[12px] text-ink-500">{thinkingUnavailable ? "Not available: Azure deployments don't take a thinking setting." : 'Not sent to Azure deployments.'}</p>,
        },
      ];
    }
    if (key === 'plus') {
      return [
        {
          kind: 'action', label: 'Attach files', icon: <Paperclip size={15} />,
          disabled: !hasProviders || uploading || pending.length >= MAX_FILES,
          onSelect: () => fileRef.current?.click(),
        },
        { kind: 'separator' },
        { kind: 'label', label: 'Skill' },
        ...skills.map<MenuItem>((s) => ({ kind: 'radio', label: s.name, checked: s.id === skillId, onSelect: () => onSkillChange(s.id) })),
        ...(onManageSkills ? [{ kind: 'action', label: 'Manage skills', icon: <Settings2 size={15} />, onSelect: onManageSkills } as MenuItem] : []),
      ];
    }
    if (key === 'tools') {
      const list: MenuItem[] = [
        { kind: 'toggle', label: 'Web search', icon: <Globe size={15} />, checked: webSearch, onToggle: () => onWebSearchChange(!webSearch) },
      ];
      // Absent, not disabled, where no provider is configured: the capability
      // does not exist until an operator supplies an endpoint. Web and Browser
      // are mutually exclusive; `useChatSession` clears one when the other is set.
      if (browserAvailable) {
        list.push({
          kind: 'toggle', label: 'Browser', icon: <MonitorPlay size={15} />, checked: browserMode,
          sub: browserSub(browserAllowance ?? null, browserOwnOnly),
          ...(browserOwnOnly
            ? { title: 'Lets this run use a tab in your own Chrome. Pair Chrome once with the Cascade extension; it asks you before each run starts.' }
            : { title: chip.title, disabled: chip.disabled }),
          onToggle: () => onBrowserModeChange(!browserMode),
        });
      }
      list.push({ kind: 'separator' }, {
        kind: 'action', label: '⚠ Complete Autonomous', disabled: !canSend || !hasProviders || fastNext || browserMode,
        onSelect: () => { setMenu(null); setSheet(null); setReview(true); },
      });
      if (!canSend || !hasProviders || fastNext || browserMode) list.push({
        kind: 'custom', key: 'complete-help', render: <p className="m-0 px-[9px] pb-1 text-[12px] text-ink-500">
          {fastNext || browserMode ? 'Turn off Browser and Fast answer to run without prompts.' : 'Enter a task in an idle chat with a model to run once without prompts.'}
        </p>,
      });
      list.push({ kind: 'separator' }, { kind: 'label', label: 'Connectors' });
      if (servers === null) list.push({ kind: 'custom', key: 'loading', render: <p className="m-0 px-[9px] py-1 text-[12.5px] text-ink-500">Loading…</p> });
      else if (servers.length === 0) list.push({ kind: 'custom', key: 'none', render: <p className="m-0 px-[9px] py-1 text-[12.5px] text-ink-500">None connected yet</p> });
      else list.push(...servers.map<MenuItem>((s) => ({ kind: 'toggle', label: s.name, icon: <Plug size={15} />, checked: s.enabled, onToggle: () => void toggleServer(s) })));
      if (onManageConnectors) list.push({ kind: 'action', label: 'Manage connectors', icon: <Settings2 size={15} />, onSelect: onManageConnectors });
      return list;
    }
    return [
      { kind: 'label', label: 'Routing' },
      ...routingRows(),
      { kind: 'separator' },
      { kind: 'label', label: 'Depth' },
      ...depthRows(),
      { kind: 'separator' },
      fastAnswerRow(),
    ];
  }
  function routingRows(): MenuItem[] {
    return ROUTING_MODES.map<MenuItem>((m) => ({ kind: 'radio', label: m.label, sub: m.sub, checked: routingMode === m.value, onSelect: () => onRoutingModeChange(m.value) }));
  }
  function depthRows(): MenuItem[] {
    return DEPTHS.map<MenuItem>((d) => ({ kind: 'radio', label: d.label, sub: d.sub, checked: forceTier === d.value, onSelect: () => onForceTierChange(d.value) }));
  }
  function fastAnswerRow(): MenuItem {
    return {
      kind: 'toggle', label: 'Fast answer', icon: <Zap size={15} />, checked: fastNext, onToggle: () => setFastNext((f) => !f),
      sub: workspaceChosen ? 'Off while a computer is chosen: it uses no tools' : 'Next message skips orchestration',
      disabled: workspaceChosen,
    };
  }

  // What is switched on shows as a chip beside the menus, with its own way off —
  // a billed capability like the browser is never on without saying so.
  const tokens: Array<{ key: string; icon: ReactNode; label: string; off: () => void }> = [];
  if (fastNext) tokens.push({ key: 'fast', icon: <Zap size={14} />, label: 'Fast answer', off: () => setFastNext(false) });
  if (webSearch) tokens.push({ key: 'web', icon: <Globe size={14} />, label: 'Web', off: () => onWebSearchChange(false) });
  if (browserMode) tokens.push({ key: 'browser', icon: <MonitorPlay size={14} />, label: 'Browser', off: () => onBrowserModeChange(false) });
  const envName = workspace ? chosenDeviceName(workspace.devices, workspace.selected) : null;
  if (envName) tokens.push({ key: 'env', icon: <Laptop size={14} />, label: envName, off: () => workspace?.onSelect(undefined) });
  if (isPickedSkill(skillId) && skillName) tokens.push({ key: 'skill', icon: <Sparkles size={14} />, label: skillName, off: () => onSkillChange(DEFAULT_SKILL) });

  // The thinking button names the level when it is not Auto, so it needs no chip of its own.
  const thinkingShown = thinkingUnavailable ? 'auto' : thinking;
  const routeLabel = ROUTING_MODES.find((m) => m.value === routingMode)?.label ?? 'Auto';
  // To the run going on. A file cannot go with it: it stays here, with its message, until the run is over.
  const canSay = busy && !!onSay && !uploading && !dictation.pending && !pending.length && input.trim().length > 0;
  const canSend = (hasProviders || !!onNeedsKey) && !busy && !elsewhereBusy && !uploading && !dictation.pending && input.trim().length > 0;

  // The phone's options chip names what is set, in place of the desktop's row of chips.
  const summary = [
    ...(workspace && envPlain !== 'Auto' ? [envName ?? 'Cloud'] : envName ? [envName] : []), // the routing says Auto already
    ...(webSearch ? ['Web'] : []),
    ...(browserMode ? ['Browser'] : []),
    ...(fastNext ? ['Fast'] : []),
    ...(thinkingShown !== 'auto' ? [`Thinking ${THINKING_OPTIONS[thinkingShown].label}`] : []),
    ...(isPickedSkill(skillId) && skillName ? [skillName] : []),
    routeLabel + (forceTier !== 'auto' ? ` ${DEPTHS.find((d) => d.value === forceTier)?.label ?? ''}`.trimEnd() : ''),
  ];
  // The phone's options, as a summary first: each row names what is set and opens just
  // its own part. All in one list they ran to several screens, and what was below the
  // first one went unseen.
  const connectorsOn = servers?.filter((s) => s.enabled).length ?? 0;
  const toolsShown = [
    ...(webSearch ? ['Web'] : []),
    ...(browserMode ? ['Browser'] : []),
    ...(connectorsOn > 0 ? [`${connectorsOn} connector${connectorsOn === 1 ? '' : 's'}`] : []),
  ].join(', ') || 'Off';
  const views: Array<{ view: Exclude<SheetView, 'home'>; label: string; icon: ReactNode; value: string }> = [
    ...(workspace ? [{ view: 'env' as const, label: 'Where it works', icon: workspaceChosen ? <Laptop size={17} /> : <Cloud size={17} />, value: envName ?? envPlain }] : []),
    { view: 'tools', label: 'Tools', icon: <Wrench size={17} />, value: toolsShown },
    { view: 'routing', label: 'Routing', icon: <Shuffle size={17} />, value: routeLabel },
    { view: 'depth', label: 'Depth', icon: <Layers size={17} />, value: DEPTHS.find((d) => d.value === forceTier)?.label ?? 'Auto' },
    { view: 'thinking', label: 'Thinking', icon: <Brain size={17} />, value: THINKING_OPTIONS[thinkingShown].label },
    { view: 'skill', label: 'Skill', icon: <Sparkles size={17} />, value: skillName ?? 'Automatic skill' },
  ];
  const viewTitle: Record<SheetView, string> = {
    home: 'Options for this chat', env: 'Where this chat works', tools: 'Tools', routing: 'Routing', depth: 'Depth', thinking: 'Thinking', skill: 'Skill',
  };
  // One part of the options. A choice there takes the sheet back to the summary, which
  // shows it; a switch stays, since several may be flipped in a row.
  function viewItems(view: Exclude<SheetView, 'home'>): MenuItem[] {
    const rows: MenuItem[] =
      view === 'env' ? itemsFor('env')
        : view === 'tools' ? itemsFor('tools')
          : view === 'routing' ? routingRows()
            : view === 'depth' ? depthRows()
              : view === 'thinking' ? itemsFor('thinking')
                : itemsFor('plus').filter((it) => !(it.kind === 'action' && it.label === 'Attach files'));
    // The part's own heading is the sheet's title now.
    const body = rows.filter((it, i) => !(i === 0 && it.kind === 'label') && !(it.kind === 'label' && it.label === 'Skill'));
    while (body[0]?.kind === 'separator') body.shift();
    return body.map((it) => (it.kind === 'radio' ? { ...it, onSelect: () => { it.onSelect(); setSheet('home'); } } : it));
  }
  const openSheet = () => { workspace?.onOpen(); setSheet('home'); };

  const sendButton = (can: boolean) => (
    <button
      type="button"
      aria-label="Send"
      data-composer-action=""
      onClick={() => submit()}
      disabled={!can}
      className={clsx(
        'inline-flex shrink-0 items-center justify-center transition-colors',
        compact ? 'h-[38px] w-[38px] rounded-full' : 'h-[34px] w-[34px] rounded-[10px]',
        can ? 'bg-accent-500 text-white hover:bg-accent-600' : 'cursor-not-allowed bg-sunk text-ink-500',
      )}
    >
      <ArrowUp size={compact ? 18 : 16} />
    </button>
  );
  const sendOrStop = !busy ? sendButton(canSend) : (
    <>
    <button
      type="button" aria-label="Stop" title="Stop this run" onClick={onStop} data-composer-action=""
      className={compact
        ? 'inline-flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full bg-elev/10 text-ink-50 ring-[1.5px] ring-inset ring-elev/35'
        : 'inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[10px] bg-ink-50 text-paper'}
    >
      <Square size={14} fill="currentColor" />
    </button>
    {canSay && sendButton(true)}
    </>
  );

  return (
    <div
      className={clsx(
        'cz-composer flex flex-col rounded-[20px] bg-card p-2 transition-shadow',
        dragOver ? 'ring-2 ring-accent-500' : '',
      )}
      style={{ boxShadow: 'var(--glass-shadow), inset 0 0 0 1px rgb(var(--c-elev) / 0.17)' }}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      {completeActive && busy && <div role="status" className="px-2 pb-1 text-[13px] font-medium text-amber-500">⚠ Complete Autonomous · Running without prompts</div>}
      {review && canSend && !fastNext && !browserMode && createPortal(
        <Modal title="⚠ Complete Autonomous" onClose={() => setReview(false)} zIndexClassName="z-[70]">
          <div className="space-y-3 overflow-y-auto px-5 pb-5 text-[14px] leading-relaxed">
            <strong>One run · {envName ?? 'Cloud'}</strong>
            <p className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-sunk p-3">{input}</p>
            <p>Cascade can use enabled tools and connectors to run commands, change or delete files and send data without asking. Some actions can’t be undone.</p>
            {isComputer(selected) ? <p>Confirm the trusted folder and Complete Autonomous separately on that computer. Its own permissions still apply.</p>
              : !isPlace(selected) && <p>Cloud has no terminal. To run code, choose a sandbox or trusted computer before confirming.</p>}
            <p>Spending limits still apply. Use Stop to end this run.</p>
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button type="button" className="rounded-lg px-3 py-2 hover:bg-sunk" onClick={() => setReview(false)} autoFocus>Cancel</button>
              <button type="button" className="rounded-lg bg-red-700 px-3 py-2 font-medium text-white hover:bg-red-800" onClick={() => submit(true)}>Run without prompts</button>
            </div>
          </div>
        </Modal>, document.body)}
      <input
        ref={fileRef}
        type="file"
        accept={FILE_ACCEPT}
        multiple
        hidden
        onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ''; }}
      />
      {pending.length > 0 && (
        <div className="flex flex-wrap gap-2 px-1.5 pb-0.5 pt-1.5">
          {pending.map((p) =>
            p.kind === 'document' ? (
              <div
                key={p.id}
                className="relative inline-flex h-[34px] max-w-[240px] items-center gap-[7px] rounded-lg bg-card px-2.5 text-[12.5px] text-ink-100"
                style={{ boxShadow: 'inset 0 0 0 1px rgb(var(--c-elev) / 0.17)' }}
              >
                <FileText size={14} className="shrink-0 text-ink-300" />
                <span className="truncate">{p.filename ?? 'document'}</span>
                {typeof p.charCount === 'number' && p.charCount > 0 && (
                  <span className="font-mono text-ink-500">{p.charCount >= 1000 ? `${Math.round(p.charCount / 1000)}k` : p.charCount}</span>
                )}
                <RemoveAttachment onClick={() => removePending(p.id)} />
              </div>
            ) : (
              <div key={p.id} className="relative">
                <img src={uploadUrl(p.id)} alt="pending" className="block h-[52px] w-[52px] rounded-lg object-cover" />
                <RemoveAttachment onClick={() => removePending(p.id)} />
              </div>
            ),
          )}
        </div>
      )}
      {busy && onSay && pending.length > 0 && <div className="px-2 pt-1.5 text-[12px] text-ink-400">A message with a file can go once this answer is done.</div>}
      {uploadError && <div className="px-2 pt-1.5 text-[12px] text-danger-500">{uploadError}</div>}

      <textarea
        ref={textRef}
        aria-label="Message Cascade"
        className="max-h-[200px] min-h-12 w-full resize-none bg-transparent px-2 pb-1.5 pt-2 text-[15.5px] leading-[1.45] text-ink-50 outline-none placeholder:text-ink-500"
        placeholder={elsewhereBusy ? 'Your other chats are using every run your plan allows at once. Send when one finishes.' : busy && onSay ? 'Ask for progress, change the task, or queue another' : 'Ask Cascade anything'}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        readOnly={dictation.pending}
        rows={1}
      />
      {dictation.supported && <DictationStatus />}

      {compact ? (
        <div className="flex items-center gap-2 px-0.5 pb-0.5">
          <button
            type="button" aria-label="Attach files" title="Attach files"
            onClick={() => fileRef.current?.click()}
            disabled={busy || !hasProviders || uploading || pending.length >= MAX_FILES}
            className="cz-ib h-[34px] w-[34px] rounded-full"
            style={{ boxShadow: 'inset 0 0 0 1px rgb(var(--c-elev) / 0.17)' }}
          >
            {uploading ? <Loader2 size={17} className="animate-spin" /> : <Plus size={17} />}
          </button>
          <button
            type="button" aria-label="Options" aria-haspopup="dialog" aria-expanded={sheetOpen}
            onClick={openSheet} disabled={busy}
            className="inline-flex h-[34px] min-w-0 items-center gap-1.5 rounded-full px-3 text-[13.5px] text-ink-200 disabled:opacity-60"
            style={{ boxShadow: 'inset 0 0 0 1px rgb(var(--c-elev) / 0.17)' }}
          >
            {workspaceChosen ? <Laptop size={15} className="shrink-0 text-accent-500" /> : <SlidersHorizontal size={15} className="shrink-0" />}
            <span className="truncate" data-testid="options-summary">{summary.join(' · ')}</span>
            <ChevronDown size={14} className="shrink-0 text-ink-400" />
          </button>
          <span className="ml-auto" />
          <DictationButton control={dictation} disabled={!hasProviders} />
          {sendOrStop}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" aria-label="Attach and skills" aria-haspopup="menu" aria-expanded={menu?.key === 'plus'} onClick={openMenu('plus')} disabled={busy} className="cz-ib">
            {uploading ? <Loader2 size={17} className="animate-spin" /> : <Plus size={17} />}
          </button>
          <button
            type="button"
            aria-label="Tools"
            aria-haspopup="menu"
            aria-expanded={menu?.key === 'tools'}
            onClick={openMenu('tools')}
            disabled={busy}
            className={clsx('cz-ib', (webSearch || browserMode) && 'text-accent-500')}
          >
            <SlidersHorizontal size={17} />
          </button>
          <button
            type="button"
            aria-label={thinkingShown === 'auto' ? 'Thinking' : `Thinking: ${THINKING_OPTIONS[thinkingShown].label}`}
            title="Thinking level"
            aria-haspopup="menu"
            aria-expanded={menu?.key === 'thinking'}
            onClick={openMenu('thinking')}
            disabled={busy}
            className={clsx('cz-ib', thinkingShown !== 'auto' && 'w-auto gap-1 px-2 text-[13px] text-accent-500')}
          >
            <Brain size={17} />
            {thinkingShown !== 'auto' && <span className="font-medium">{THINKING_OPTIONS[thinkingShown].label}</span>}
          </button>
          {workspace && (
            <button
              type="button"
              aria-label="Environment"
              title="Where this chat works"
              aria-haspopup="menu"
              aria-expanded={menu?.key === 'env'}
              onClick={(e) => {
                // Re-read the list as it opens: an app opened a moment ago should show as online.
                if (menu?.key !== 'env') workspace.onOpen();
                openMenu('env')(e);
              }}
              disabled={busy}
              className={clsx('cz-ib', workspaceChosen && 'text-accent-500')}
            >
              <Laptop size={17} />
            </button>
          )}
          {tokens.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {tokens.map((t) => (
                <span key={t.key} className="cz-chip" aria-pressed="true">
                  {t.icon} {t.label}
                  {!busy && (
                    <button type="button" aria-label={`Remove ${t.label}`} onClick={t.off} className="inline-flex opacity-70 hover:opacity-100">
                      <X size={14} />
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}
          <span className="min-w-0 flex-1" />
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menu?.key === 'mode'}
            title="Routing and depth"
            onClick={openMenu('mode')}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-[5px] text-[13px] text-ink-300 hover:bg-elev/[0.05] hover:text-ink-50 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
          >
            <b className="font-medium text-ink-50">{routeLabel}</b>
            {forceTier !== 'auto' && <span>· {DEPTHS.find((d) => d.value === forceTier)?.label ?? forceTier}</span>}
            <ChevronDown size={14} />
          </button>
          <DictationButton control={dictation} disabled={!hasProviders} />
          {sendOrStop}
        </div>
      )}
      {sheet && (
        <Sheet
          title={viewTitle[sheet]}
          onClose={() => setSheet(null)}
          {...(sheet !== 'home' ? { onBack: () => setSheet('home') } : {})}
        >
          {sheet === 'home' ? (
            <>
              {views.map((v) => (
                <button
                  key={v.view}
                  type="button"
                  onClick={() => setSheet(v.view)}
                  className="cz-mi"
                  aria-label={`${v.label}: ${v.value}`}
                >
                  <span className="flex shrink-0 text-ink-400" aria-hidden="true">{v.icon}</span>
                  <span className="min-w-0 flex-1" aria-hidden="true">{v.label}</span>
                  <span className="max-w-[45%] truncate text-[13.5px] text-ink-400" aria-hidden="true">{v.value}</span>
                  <ChevronRight size={16} className="shrink-0 text-ink-500" aria-hidden="true" />
                </button>
              ))}
              <div className="mx-1.5 my-[5px] h-px bg-elev/10" />
              <MenuRows items={[fastAnswerRow()]} onClose={() => setSheet(null)} />
            </>
          ) : (
            <MenuRows items={viewItems(sheet)} onClose={() => setSheet(null)} />
          )}
        </Sheet>
      )}
      {menu && (
        <Menu
          label={menu.key === 'plus' ? 'Attach and skills' : menu.key === 'tools' ? 'Tools' : menu.key === 'env' ? 'Environment' : menu.key === 'thinking' ? 'Thinking' : 'Routing and depth'}
          anchor={menu.anchor}
          items={itemsFor(menu.key)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

function RemoveAttachment({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Remove attachment"
      onClick={onClick}
      className="absolute -right-[7px] -top-[7px] flex h-[19px] w-[19px] items-center justify-center rounded-full bg-card p-0 text-ink-300"
      style={{ boxShadow: '0 0 0 1px rgb(var(--c-elev) / 0.17)' }}
    >
      <X size={12} />
    </button>
  );
}
