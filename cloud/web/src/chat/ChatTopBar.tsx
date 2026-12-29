import { useEffect, useState } from 'react';
import { ArrowLeft, Ellipsis, PanelLeft, ChevronDown, TrendingDown, Pencil, Folder, MonitorSmartphone, Trash2, ChartColumn, SquarePen, Link2, FolderInput } from 'lucide-react';
import type { Project } from '../lib/api.js';
import Menu, { MenuRows, type MenuItem } from '../components/Menu.js';
import Sheet from '../components/Sheet.js';

interface Props {
  title: string | undefined;
  /** Undefined until the chat exists on the server: a new chat has nothing to rename or delete. */
  conversationId: string | undefined;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  /** What delegation saved across this chat's replies (from their stored /why reports). */
  savedUsd: number;
  /** What those replies cost, and how many of them saved anything. */
  spentUsd?: number;
  savedReplies?: number;
  /** Opens /why on the latest reply. */
  onShowWhy: () => void;
  /** Opens the spend & savings report for every chat. */
  onOpenSpend: () => void;
  onRename: (conversationId: string, title: string) => Promise<void>;
  onContinueElsewhere: () => void;
  onOpenFiles: () => void;
  onDeleteChat: () => void;
  /** The project the chat is in, shown before its title, and those it can be moved to. */
  project?: Project | undefined;
  projects?: Project[];
  onMove?: (projectId: string | null) => void;
  onShare?: () => void;
  /** Starts a new chat; the header offers it whenever the sidebar (and its New chat) is hidden. */
  onNewChat?: () => void;
  /** On a phone the chat lies over the page it was opened from: this goes back there. */
  onBack?: () => void;
}

function money(v: number): string {
  return v < 0.01 ? v.toFixed(4) : v.toFixed(2);
}

export default function ChatTopBar({
  title, conversationId, sidebarOpen, onOpenSidebar, savedUsd, spentUsd = 0, savedReplies = 0, onShowWhy, onOpenSpend,
  onRename, onContinueElsewhere, onOpenFiles, onDeleteChat, onNewChat, project, projects = [], onMove, onShare, onBack,
}: Props) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [sheet, setSheet] = useState<'chat' | 'move' | null>(null);
  const [moveAnchor, setMoveAnchor] = useState<HTMLElement | null>(null);
  const [savedAnchor, setSavedAnchor] = useState<HTMLElement | null>(null);
  // The chat a rename began on: the draft is its title, and Save renames it.
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  // Opening another chat drops an unsaved rename of this one.
  useEffect(() => {
    setRenaming((r) => (r && r !== conversationId ? null : r));
  }, [conversationId]);

  const items: MenuItem[] = [
    { kind: 'action', label: 'Rename', icon: <Pencil size={15} />, onSelect: () => { setDraft(title ?? ''); setRenaming(conversationId ?? null); } },
    ...(onShare ? [{ kind: 'action' as const, label: 'Share by link', icon: <Link2 size={15} />, onSelect: onShare }] : []),
    ...(onMove && projects.length ? [{ kind: 'action' as const, label: 'Move to a project', icon: <FolderInput size={15} />, onSelect: () => { if (onBack) setSheet('move'); else setMoveAnchor(anchor); } }] : []),
    { kind: 'action', label: 'Files', icon: <Folder size={15} />, onSelect: onOpenFiles },
    { kind: 'action', label: 'Continue on another device', icon: <MonitorSmartphone size={15} />, onSelect: onContinueElsewhere },
    { kind: 'separator' },
    { kind: 'action', label: 'Delete chat', icon: <Trash2 size={15} />, onSelect: onDeleteChat },
  ];

  // The figure is the whole chat's, so it opens the whole chat's account —
  // the latest reply's /why explains only that reply.
  const allT1 = spentUsd + savedUsd;
  const savedItems: MenuItem[] = [
    {
      kind: 'custom',
      key: 'summary',
      render: (
        <div className="flex flex-col gap-2.5 px-[9px] py-2 text-[13px] text-ink-300">
          <p className="m-0 font-medium text-ink-50">
            Saved <span className="receipt text-success-300">${money(savedUsd)}</span>
            {allT1 > 0 && <> · {Math.round((savedUsd / allT1) * 100)}% less than all-T1</>}
          </p>
          <div className="receipt grid grid-cols-[4.5rem_1fr_auto] items-center gap-x-2.5 gap-y-1.5 text-ink-400">
            <span>This chat</span>
            <span className="h-1.5 overflow-hidden rounded-full bg-sunk">
              <span className="block h-full rounded-full" style={{ width: `${allT1 > 0 ? Math.max(2, (spentUsd / allT1) * 100) : 0}%`, background: 'var(--cascade-ramp-x)' }} />
            </span>
            <span>${spentUsd.toFixed(4)}</span>
            <span>All on T1</span>
            <span className="h-1.5 overflow-hidden rounded-full bg-sunk"><span className="block h-full w-full rounded-full bg-ink-500" /></span>
            <span>${allT1.toFixed(4)}</span>
          </div>
          <p className="m-0 text-[12px] text-ink-500">
            Across {savedReplies} {savedReplies === 1 ? 'reply' : 'replies'} that delegated below T1.
          </p>
        </div>
      ),
    },
    { kind: 'separator' },
    { kind: 'action', label: 'Explain the latest reply', onSelect: onShowWhy },
    { kind: 'action', label: 'All spending and savings', icon: <ChartColumn size={15} />, onSelect: onOpenSpend },
  ];

  async function submitRename(e: React.FormEvent) {
    e.preventDefault();
    const id = renaming;
    const next = draft.trim();
    setRenaming(null);
    if (id && next && next !== title) await onRename(id, next);
  }

  const renameForm = (
    <form onSubmit={(e) => void submitRename(e)} className={onBack ? 'flex min-w-0 flex-1 items-center gap-2' : 'flex items-center gap-2'}>
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') setRenaming(null); }}
        aria-label="Chat title"
        maxLength={120}
        className={onBack ? 'cz-field h-10 min-w-0 flex-1 text-[16px]' : 'cz-field h-8 w-[min(340px,50vw)]'}
      />
      <button type="submit" className={onBack ? 'cz-btn' : 'cz-btn cz-btn-sm'}>Save</button>
    </form>
  );
  const places = [{ id: null, name: 'No project' }, ...projects].map((p) => ({
    kind: 'radio' as const, label: p.name, checked: (project?.id ?? null) === p.id, onSelect: () => { onMove?.(p.id); setMoveAnchor(null); setSheet(null); },
  }));

  if (onBack) {
    return (
      <header className="flex shrink-0 items-center gap-1 border-b border-elev/10 px-2 pb-1.5 pt-[calc(6px+env(safe-area-inset-top,0px))]">
        <button type="button" aria-label="Back" onClick={onBack} className="cz-ib cz-ib-phone"><ArrowLeft size={21} /></button>
        {renaming ? renameForm : (
          <div className="min-w-0 flex-1 px-1">
            <div className="truncate text-[16px] font-semibold leading-tight text-ink-50">{title ?? 'New chat'}</div>
            {project && <div className="truncate text-[12.5px] leading-tight text-ink-400">{project.name}</div>}
          </div>
        )}
        {conversationId && !renaming && (
          <button type="button" aria-label="Chat options" aria-haspopup="dialog" onClick={() => setSheet('chat')} className="cz-ib cz-ib-phone"><Ellipsis size={21} /></button>
        )}
        {onNewChat && !renaming && <button type="button" aria-label="New chat" onClick={onNewChat} className="cz-ib cz-ib-phone"><SquarePen size={20} /></button>}
        {sheet === 'chat' && (
          <Sheet title={title ?? 'New chat'} onClose={() => setSheet(null)}>
            <MenuRows items={[...(savedUsd > 0 ? [...savedItems, { kind: 'separator' as const }] : []), ...items]} onClose={() => setSheet(null)} />
          </Sheet>
        )}
        {sheet === 'move' && (
          <Sheet title="Move to a project" onClose={() => setSheet(null)}><MenuRows items={places} onClose={() => setSheet(null)} /></Sheet>
        )}
      </header>
    );
  }

  return (
    <header className="flex h-[52px] shrink-0 items-center gap-1.5 px-3">
      {/* The sidebar's own close button lives in the sidebar; this reopens it. */}
      {!sidebarOpen && (
        <button type="button" aria-label="Open sidebar" onClick={onOpenSidebar} className="cz-ib">
          <PanelLeft size={17} />
        </button>
      )}
      <span className="min-w-0 flex-1" />
      {renaming ? renameForm : conversationId ? (
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={!!anchor}
          onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
          className="inline-flex min-w-0 max-w-[min(52vw,480px)] items-center gap-1 rounded-lg px-2.5 py-1.5 text-[13.5px] text-ink-300 hover:bg-elev/[0.05] hover:text-ink-50"
        >
          {project && <span className="max-w-[40%] shrink-0 truncate text-ink-500">{project.name} /</span>}
          <span className="truncate">{title ?? 'New chat'}</span>
          <ChevronDown size={14} className="shrink-0" />
        </button>
      ) : title ? (
        // A first turn's chat: named already, but not yet one to rename or delete.
        <span className="min-w-0 max-w-[min(52vw,480px)] truncate px-2.5 py-1.5 text-[13.5px] text-ink-300">{title}</span>
      ) : null}
      <span className="min-w-0 flex-1" />
      {savedUsd > 0 && (
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={!!savedAnchor}
          onClick={(e) => setSavedAnchor(savedAnchor ? null : e.currentTarget)}
          title="What delegation saved in this chat"
          className="receipt inline-flex shrink-0 items-center gap-1.5 rounded-lg px-[9px] py-[5px] text-success-300 hover:bg-elev/[0.05]"
        >
          <TrendingDown size={14} /> saved ${money(savedUsd)}
        </button>
      )}
      {!sidebarOpen && onNewChat && (
        <button type="button" aria-label="New chat" onClick={onNewChat} className="cz-ib">
          <SquarePen size={17} />
        </button>
      )}
      {anchor && <Menu label="Chat" anchor={anchor} items={items} onClose={() => setAnchor(null)} />}
      {moveAnchor && onMove && (
        <Menu
          label="Move to a project"
          anchor={moveAnchor}
          onClose={() => setMoveAnchor(null)}
          items={places}
        />
      )}
      {savedAnchor && <Menu label="What this chat saved" anchor={savedAnchor} items={savedItems} onClose={() => setSavedAnchor(null)} />}
    </header>
  );
}
