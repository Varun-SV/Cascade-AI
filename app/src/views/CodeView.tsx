import { lazy, useState, useEffect, useMemo, useRef, Suspense } from 'react';
import type { Socket } from 'socket.io-client';
import { type OnMount } from '@monaco-editor/react';
import { Code2, Copy, FileCode, FolderOpen, Pin, Search, X, MessageSquare } from 'lucide-react';
import { FileTree } from '../components/FileTree.js';
import { menuAt } from '../components/ContextMenu.js';
import { FilePreview } from '../components/FilePreview.js';
import { MarkdownFile } from '../components/MarkdownFile.js';
import { SiteCard } from '../components/SiteCard.js';
import { folderSite, showing } from '../lib/site.js';
import { askAboutSite } from '../lib/begin-message.js';
import type { Choice } from '../components/Menu.js';
import { closeFile, editFile, isEdited, keepFile, openFile, refreshFiles, saveAndClose, saveFile, showAsText, showFile, takeDisk, useOpenFiles } from '../lib/open-files.js';
import { ChatPanel } from '../components/ChatPanel.js';
import { nameOf, pathIn } from '../lib/changes.js';
import { foldersOpened } from '../lib/projects.js';
import { useChats } from '../lib/useChats.js';
import { useAppSelector, useAppDispatch, openedInCode, toggleCodeChat } from '../store/index.js';

/** Read in only where there is something to edit: it is larger than the rest of the app. */
const MonacoEditor = lazy(() => import('../components/MonacoEditor.js').then((m) => ({ default: m.MonacoEditor })));

interface SearchHit { file: string; line: number; text: string }

/** A web page can be shown as one. Its text comes first: a file is opened here to be worked on. */
const canShow = (path: string): boolean => /\.html?$/i.test(path);
const asText = (file: { path: string; asText?: boolean }): boolean => file.asText ?? canShow(file.path);


export function CodeView({ socket }: { socket: Socket | null }) {
  const workspacePath = useAppSelector((s) => s.app.workspacePath);
  // The chat beside the editor changes before its transcript has finished loading.
  const sessionId = useAppSelector((s) => s.app.activeSessionId ?? s.app.sessionId);
  const codeChatVisible = useAppSelector((s) => s.app.codeChatVisible);
  const dispatch = useAppDispatch();
  const { files, active: shown } = useOpenFiles();
  /** A tab to be closed with edits in it, until the person has said what becomes of them. */
  const [closing, setClosing] = useState<string | null>(null);
  const runActive = useAppSelector((s) => s.app.runActive);
  const [reloadToken, setReloadToken] = useState(0);
  const [mode, setMode] = useState<'files' | 'search'>('files');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  // Paths whose editor model is kept alive (keepCurrentModel) so undo history
  // survives a preview tab. A model is released once its tab is closed, so a
  // reopened file shows what is on disk, not the old buffer.
  const keptModels = useRef(new Set<string>());
  const splitRef = useRef<HTMLDivElement>(null);
  const live = useAppSelector((s) => s.app.liveSite);
  const [chatWidth, setChatWidth] = useState(320);
  const [resizingChat, setResizingChat] = useState(false);
  const [recent, setRecent] = useState<string[]>(foldersOpened);

  // Drag-resize the docked chat panel from its left edge, clamped to a sane
  // width range. Measured against the split container's own rect (not the
  // window) so it's correct regardless of other chrome to its left.
  useEffect(() => {
    if (!resizingChat) return;
    const onMove = (e: globalThis.MouseEvent) => {
      const rect = splitRef.current?.getBoundingClientRect();
      if (!rect) return;
      setChatWidth(Math.min(560, Math.max(240, rect.right - e.clientX)));
    };
    const onUp = () => setResizingChat(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  }, [resizingChat]);

  const active = files.find((f) => f.path === shown) ?? null;
  // Tabs outlive a workspace switch. Match the full folder name, including its case.
  const root = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '') + '/';
  const preview = active && canShow(active.path) && !asText(active) ? active.path.replace(/\\/g, '/') : null;
  const page = preview?.startsWith(root) ? preview.slice(root.length) : null;
  const draft = page && active && isEdited(active) ? active.content : undefined;
  // Only this Code tab sees its draft. Chat previews and agent reads still use the saved files.
  // Host permissions and page storage belong to this chat, even when the tab stays open.
  const site = useMemo(() => (socket && workspacePath && page ? {
    ...folderSite(socket, { folder: workspacePath }), editor: { path: page, draft },
  } : null), [socket, workspacePath, sessionId, page, draft]);

  useEffect(() => {
    if (active?.kind === 'text') keptModels.current.add(active.path);
  }, [active?.path, active?.kind]);
  useEffect(() => {
    // After the editor has moved off it: dispose the model of every closed tab.
    const monaco = monacoRef.current;
    if (!monaco) return;
    const open = new Set(files.map((f) => f.path));
    for (const path of [...keptModels.current]) {
      if (open.has(path)) continue;
      monaco.editor.getModel(monaco.Uri.parse(path))?.dispose();
      keptModels.current.delete(path);
    }
  }, [files]);
  useEffect(() => () => {
    // Leaving the Code view (for the chat, say): release every model it kept, after
    // the editor itself has gone (next tick). The tabs and their text stay (open-files.ts).
    const monaco = monacoRef.current;
    const paths = [...keptModels.current];
    keptModels.current.clear();
    if (!monaco || paths.length === 0) return;
    setTimeout(() => { for (const path of paths) monaco.editor.getModel(monaco.Uri.parse(path))?.dispose(); }, 0);
  }, []);

  // What is open is looked at again when it comes into sight, when the window does, and while a run may be at work on it.
  useEffect(() => {
    void refreshFiles();
    const again = () => void refreshFiles();
    window.addEventListener('focus', again);
    const often = runActive ? setInterval(again, 3_000) : undefined;
    return () => { window.removeEventListener('focus', again); clearInterval(often); };
  }, [runActive]);

  const wanted = useAppSelector((s) => s.app.codeFile);
  useEffect(() => {
    if (!wanted) return;
    dispatch(openedInCode());
    void openFile(wanted);
  }, [wanted, dispatch]);

  const closeTab = (f: (typeof files)[number]) => { if (isEdited(f)) { showFile(f.path); setClosing(f.path); } else closeFile(f.path); };

  const choicesOf = (f: (typeof files)[number]): Choice[] => {
    const others = files.filter((o) => o !== f && !isEdited(o));
    return [
      ...(f.passing ? [{ label: 'Keep open', icon: <Pin size={15} />, run: () => keepFile(f.path) }] : []),
      { label: 'Copy the path', icon: <Copy size={15} />, run: () => void navigator.clipboard.writeText(f.path) },
      { label: 'Show in its folder', icon: <FolderOpen size={15} />, run: () => void window.cascade?.fs.showInFolder(f.path) },
      { label: 'Close', icon: <X size={15} />, run: () => closeTab(f), apart: true },
      // Those with edits stay: each is asked about when it is closed by itself.
      ...(others.length ? [{ label: 'Close the others', icon: <X size={15} />, run: () => { for (const o of others) closeFile(o.path); } }] : []),
    ];
  };

  // Ctrl/Cmd+S saves the file in sight.
  useEffect(() => {
    if (!shown) return;
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void saveFile(shown); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [shown]);

  const { goToFolder } = useChats(socket);
  const openWorkspace = async (dir: string) => {
    // Make this the backend's actual task-execution root too — otherwise
    // file-creating runs kept landing wherever onboarding originally pointed,
    // one level off from whatever folder looked "open" here. First, since it
    // loads that folder's settings: when it can't (it has said why), all stays.
    if (!await goToFolder(dir)) return;
    setReloadToken((t) => t + 1); setMode('files'); setRecent(foldersOpened());
  };
  const openFolder = async () => {
    const dir = await window.cascade?.selectDirectory();
    if (dir) await openWorkspace(dir);
  };

  const runSearch = async () => {
    if (!window.cascade || !workspacePath || !query.trim()) { setResults([]); return; }
    setSearching(true);
    try { setResults(await window.cascade.fs.search(workspacePath, query.trim())); }
    finally { setSearching(false); }
  };

  const openHit = async (hit: SearchHit) => {
    await openFile(hit.file, { passing: true, asText: true });
    setTimeout(() => {
      const ed = editorRef.current;
      if (ed) { ed.revealLineInCenter(hit.line); ed.setPosition({ lineNumber: hit.line, column: 1 }); ed.focus(); }
    }, 140);
  };

  const iconBtn = (Icon: typeof Search, title: string, onClick: () => void, on = false) => (
    <button title={title} onClick={onClick} style={{
      width: 24, height: 24, display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: on ? 'var(--accent-soft)' : 'transparent', color: on ? 'var(--accent)' : 'var(--text-muted)',
      border: '1px solid ' + (on ? 'var(--accent)' : 'transparent'), borderRadius: 5, cursor: 'pointer',
    }}>
      <Icon size={14} />
    </button>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Header */}
      <div style={{ padding: '11px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10 }}>
        <Code2 size={15} style={{ color: 'var(--accent)' }} />
        <span style={{ fontWeight: 700, fontSize: 13, letterSpacing: '-0.2px' }}>Code</span>
        {active && (
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-muted)', padding: '2px 8px', background: 'var(--bg-raised)', borderRadius: 5, border: '1px solid var(--border)' }}>
            {pathIn(workspacePath, active.path)}{isEdited(active) ? ' •' : ''}
          </span>
        )}
        <div style={{ flex: 1 }} />
        {(active?.language === 'markdown' || (active && canShow(active.path))) && (
          <div className="cx-pick is-small" role="radiogroup" aria-label={active.language === 'markdown' ? 'Show Markdown as' : 'Show the web page as'}>
            <button type="button" role="radio" aria-checked={!asText(active)} onClick={() => showAsText(active.path, false)}>Page</button>
            <button type="button" role="radio" aria-checked={asText(active)} onClick={() => showAsText(active.path, true)}>Text</button>
          </div>
        )}
        {iconBtn(MessageSquare, 'Toggle chat panel', () => dispatch(toggleCodeChat()), codeChatVisible)}
      </div>

      {/* Split: explorer/search + editor + chat */}
      <div ref={splitRef} style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
        <div style={{ width: 240, borderRight: '1px solid var(--border)', overflow: 'hidden', flexShrink: 0, background: 'var(--bg-surface)', display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '6px 8px 6px 12px', display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--text-dim)', flex: 1 }}>
              {mode === 'search' ? 'Search' : 'Explorer'}
            </span>
            {iconBtn(Search, 'Search across files', () => setMode((m) => (m === 'search' ? 'files' : 'search')), mode === 'search')}
            {iconBtn(FolderOpen, 'Open folder', openFolder)}
          </div>

          {mode === 'search' ? (
            <div style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', flex: 1 }}>
              <div style={{ padding: '4px 10px 8px' }}>
                <input
                  value={query} autoFocus
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') runSearch(); }}
                  placeholder={workspacePath ? 'Search…  (Enter)' : 'Open a folder first'}
                  disabled={!workspacePath}
                  style={{ width: '100%', boxSizing: 'border-box', background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '6px 9px', fontSize: 12, outline: 'none' }}
                />
              </div>
              <div style={{ overflow: 'auto', flex: 1 }}>
                {searching && <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)' }}>Searching…</div>}
                {!searching && results.length === 0 && query && <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)' }}>No matches.</div>}
                {results.map((hit, i) => (
                  <div key={i} onClick={() => openHit(hit)}
                    style={{ padding: '5px 12px', cursor: 'pointer', borderBottom: '1px solid var(--border)' }}
                    onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = 'var(--bg-hover)'; }}
                    onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = 'transparent'; }}>
                    <div style={{ fontSize: 11, color: 'var(--accent)', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{nameOf(hit.file)}</span>
                      <span style={{ color: 'var(--text-dim)', flexShrink: 0 }}>:{hit.line}</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{hit.text}</div>
                  </div>
                ))}
              </div>
            </div>
          ) : workspacePath ? (
            <div style={{ overflow: 'auto', flex: 1 }}>
              <FileTree root={workspacePath} onFileClick={(path) => void openFile(path, { passing: true })} onFileKeep={(path) => void openFile(path)} reloadToken={reloadToken} onChanged={() => { setReloadToken((t) => t + 1); void refreshFiles(); }} />
            </div>
          ) : (
            <div style={{ padding: 12, color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.6 }}>
              No folder open. Click the <FolderOpen size={12} style={{ verticalAlign: 'middle' }} /> icon to open one, or run Cascade with a project.
            </div>
          )}
        </div>

        {/* Editor side */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {files.length > 0 && (
            <div role="tablist" aria-label="Open files" className="cx-files-open">
              {files.map((f) => (
                <div key={f.path} className={[f === active && 'is-shown', f.passing && 'is-passing'].filter(Boolean).join(' ') || undefined} title={f.passing ? `${f.path}\nDouble-click to keep it open` : f.path} onDoubleClick={() => keepFile(f.path)} onContextMenu={(e) => menuAt(e, `More for ${nameOf(f.path)}`, choicesOf(f))}>
                  <button type="button" role="tab" aria-selected={f === active} aria-label={isEdited(f) ? `${nameOf(f.path)}, not saved` : nameOf(f.path)} onClick={() => showFile(f.path)}>
                    {nameOf(f.path)}{isEdited(f) && <span className="cx-dot is-asking" />}
                  </button>
                  <button type="button" className="cx-icon" aria-label={`Close ${nameOf(f.path)}`} title="Close" onClick={() => closeTab(f)}><X size={13} /></button>
                </div>
              ))}
            </div>
          )}
          {active && closing === active.path && isEdited(active) ? (
            <div role="alertdialog" aria-label="Not saved" className="cx-notice">
              <span>{nameOf(active.path)} has changes that are not saved.</span>
              <button type="button" className="cx-btn" onClick={() => setClosing(null)}>Cancel</button>
              <button type="button" className="cx-btn is-no" onClick={() => { closeFile(active.path); setClosing(null); }}>Close without saving</button>
              <button type="button" className="cx-btn is-main" autoFocus onClick={() => void saveAndClose(active.path).then(() => setClosing(null))}>Save</button>
            </div>
          ) : active?.problem ? (
            <div role="alert" className="cx-notice">
              <span>{active.problem.doing === 'save' ? `${nameOf(active.path)} could not be saved` : `${nameOf(active.path)} can’t be read just now, so it may have changed on the disk`}: {active.problem.why}</span>
              <button type="button" className="cx-btn is-main" onClick={() => void (active.problem?.doing === 'save' ? saveFile(active.path) : refreshFiles())}>Try again</button>
            </div>
          ) : active?.onDisk !== undefined && (
            <div role="alert" className="cx-notice">
              <span>{active.onDisk === null ? `${nameOf(active.path)} was deleted while you were editing it.` : `${nameOf(active.path)} was changed by something else while you were editing it.`}</span>
              <button type="button" className="cx-btn" onClick={() => takeDisk(active.path)}>{active.onDisk === null ? 'Close it' : 'Take that version'}</button>
              <button type="button" className="cx-btn is-main" onClick={() => void saveFile(active.path, true)}>Save mine</button>
            </div>
          )}
          <div style={{ flex: 1, overflow: 'hidden' }}>
            {active && active.language === 'markdown' && !active.asText ? (
              <MarkdownFile key={active.path} path={active.path} text={active.content} />
            ) : preview && !page ? (
              <p role="alert" className="cx-site-said">Open the folder containing {nameOf(preview)} to preview it.</p>
            ) : active && site ? (
              <SiteCard key={active.path} full source={site} start={site.editor.path} version={live ?? active.saved} onAsk={askAboutSite}
                onShow={(path) => socket ? showing(socket, workspacePath, sessionId, path, site) : undefined} />
            ) : active && active.kind !== 'text' ? (
              <FilePreview key={active.path} path={active.path} kind={active.kind} mime={active.mime} size={active.size} />
            ) : active ? (
              <Suspense fallback={null}>
                <MonacoEditor
                  path={active.path}
                  value={active.content}
                  language={active.language}
                  onMount={(editor, monaco) => { editorRef.current = editor; monacoRef.current = monaco; }}
                  onChange={(text) => editFile(active.path, text ?? '')}
                />
              </Suspense>
            ) : !workspacePath ? (
              <div className="cx-empty">
                <FolderOpen size={26} />
                <h2>Open a folder to start</h2>
                <p>See its files, change them, and let Cascade work in it.</p>
                <button type="button" className="cx-btn is-main" onClick={() => void openFolder()}>Open a folder</button>
                {recent.length > 0 && (
                  <div style={{ width: '100%', maxWidth: 360, marginTop: 22 }}>
                    <div className="cx-label">Opened before</div>
                    {recent.map((p) => <button key={p} type="button" className="cx-row" title={p} onClick={() => void openWorkspace(p)}><FolderOpen size={15} /> {nameOf(p)} <small className="cx-name" style={{ textAlign: 'right' }}>{p}</small></button>)}
                  </div>
                )}
              </div>
            ) : (
              <div className="cx-empty"><FileCode size={26} /><p>Pick a file on the left to open it.</p></div>
            )}
          </div>
        </div>

        {codeChatVisible && (
          <>
            <div
              onMouseDown={() => setResizingChat(true)}
              title="Drag to resize"
              style={{ width: 4, flexShrink: 0, cursor: 'col-resize', background: resizingChat ? 'var(--accent)' : 'transparent' }}
            />
            <div style={{ width: chatWidth, flexShrink: 0, borderLeft: '1px solid var(--border)', overflow: 'hidden', display: 'flex', flexDirection: 'column', background: 'var(--bg-surface)' }}>
              <div style={{ padding: '6px 8px 6px 12px', display: 'flex', alignItems: 'center', gap: 6, borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
                <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--text-dim)', flex: 1 }}>Chat</span>
              </div>
              <div style={{ flex: 1, overflow: 'hidden' }}>
                <ChatPanel socket={socket} compact />
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
