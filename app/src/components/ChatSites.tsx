import { useEffect, useMemo, useState } from 'react';
import { changedPages } from '@cascade/sandbox/bridge.js';
import type { Socket } from 'socket.io-client';
import { isGiven } from '../../../src/core/given-files.js';
import { SiteCard } from './SiteCard.js';
import { askAboutSite } from '../lib/begin-message.js';
import { pathIn } from '../lib/changes.js';
import { filesOf, useStarting } from '../lib/places.js';
import { sameFolder } from '../lib/projects.js';
import { folderSite, isSiteFile, showing } from '../lib/site.js';
import { useAppSelector } from '../store/index.js';

/** The websites a chat has built: in its sandboxes, and in the open folder where it changed one. */
export function ChatSites({ chat, socket, version, working }: { chat: string; socket: Socket | null; version: string; working: boolean }) {
  const changes = useAppSelector((s) => s.app.changes);
  const workspace = useAppSelector((s) => s.app.workspacePath);
  const live = useAppSelector((s) => s.app.liveSite?.sessionId === chat ? s.app.liveSite : null);
  const mine = changes?.sessionId === chat && sameFolder(changes.folder, workspace) ? changes : null;
  // A deleted asset can still identify the page using it. A deleted page cannot be opened.
  const touched = live ? live.assets ?? [] : mine?.files.flatMap(({ filePath, gone }) => {
    const path = pathIn(workspace, filePath);
    if (!isSiteFile(path) || (gone && /\.html?$/i.test(path)) || /^(?:\/|[a-z]:)/i.test(path)) return [];
    // Deleted paths never pass through the folder listing. Skip hidden and package files here too.
    if (isGiven(path) || /(^|\/)(\.|(?:node_modules|bower_components|vendor|venv|env|__pycache__|target|site-packages)\/)/.test(path)) return [];
    return [path];
  }) ?? [];
  const page = live?.page ?? touched.find((p) => /\.html?$/i.test(p));
  // The source holds the host permissions and page storage of this chat alone.
  const folder = useMemo(() => (socket && workspace ? folderSite(socket, { folder: workspace }) : null), [socket, workspace, chat]);
  // Repeated edits to the same assets refresh the displayed page without searching the folder again.
  const assets = page ? '' : touched.join('\0');
  const [match, setMatch] = useState<{ folder: typeof folder; assets: string; page?: string }>();
  useEffect(() => {
    if (!folder || !assets) return;
    let closed = false;
    const timer = setTimeout(() => {
      void changedPages(folder, assets.split('\0'), () => closed, true).then(([page]) => {
        if (!closed) setMatch({ folder, assets, page });
      }).catch(() => {}); // The folder may have closed while the chat was open.
    }, 250);
    return () => { closed = true; clearTimeout(timer); };
  }, [folder, assets]);
  const start = page ?? (match?.folder === folder && match.assets === assets ? match.page : undefined);
  // A sandbox can start after this card first appears. Subscribe as soon as it does.
  const starting = useStarting(chat);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const boxes = useMemo(() => filesOf(chat), [chat, version, starting]);
  return (
    <>
      {boxes.map(({ place, from }, index) => <SiteCard key={place + index} source={from} version={version} working={working} onAsk={askAboutSite} />)}
      {socket && folder && start && (
        <SiteCard key={workspace} source={folder} version={live ?? mine} start={start} working={working} onAsk={askAboutSite}
          onShow={(path) => showing(socket, workspace, chat, path, folder)} />
      )}
    </>
  );
}
