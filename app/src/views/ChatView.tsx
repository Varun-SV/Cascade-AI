import type { Socket } from 'socket.io-client';
import { Folder, Network, TerminalSquare } from 'lucide-react';
import { BesidePanel } from '../components/BesidePanel.js';
import { ChatPanel } from '../components/ChatPanel.js';
import { HelpButton } from '../help/HelpButton.js';
import { folderName } from '../lib/projects.js';
import { agentsOf, isBeside, money, tokens } from '../lib/run-facts.js';
import { useAppDispatch, useAppSelector, setBeside, setBesideTab, setShowWhyPanel, toggleTerminal } from '../store/index.js';

/** The chat, with those who work on it beside it. */
export function ChatView({ socket }: { socket: Socket | null }) {
  const dispatch = useAppDispatch();
  const { agents: everyone, crews, runActive, runSessionId, dismissedNodeIds, activeSessionId, sessionId, sessions, workspacePath, beside, messages, whyBySession, finished, terminalVisible, showWhyPanel } = useAppSelector((s) => s.app);
  const here = activeSessionId ?? sessionId;
  const crew = crews[here ?? ''];
  const agents = agentsOf(everyone, here, crew, dismissedNodeIds);
  const open = isBeside(beside, agents.length, runActive && runSessionId === here ? crew?.before : 0);
  const wide = beside === 'wide';

  // What its last run took. Not while the next one goes on: that is told of when it is over.
  const report = runActive && runSessionId === here ? undefined : whyBySession[here ?? ''];
  const costUnknown = finished[here ?? '']?.costUnknown;
  const chat = sessions.find((s) => s.sessionId === here);
  // The one the next message works in, which is the chat's own unless that could not be opened.
  const folder = workspacePath || chat?.workspacePath;
  const working = agents.filter((a) => a.status === 'ACTIVE').length;
  return (
    <div className="cx-chatview">
      {!wide && (
        <div className="cx-column">
          <header className="cx-top">
            <div className="cx-crumbs">
              {folder && <><Folder size={15} style={{ flexShrink: 0 }} /><span title={folder} style={{ whiteSpace: 'nowrap' }}>{folderName(folder)}</span><span aria-hidden>/</span></>}
              <strong className="cx-name">{chat?.title || (messages.length ? 'This chat' : 'New chat')}</strong>
            </div>
            <span style={{ flex: 1 }} />
            {report && (report.totalTokens > 0 || report.totalCostUsd > 0) && (
              <button
                type="button" className="cx-icon run-cost" aria-pressed={showWhyPanel} onClick={() => dispatch(setShowWhyPanel(!showWhyPanel))}
                style={{ fontVariantNumeric: 'tabular-nums' }}
                title={`${tokens(report.totalTokens)} tokens. ${costUnknown ? 'Some calls used a model with no published price: what they cost is not in this figure, and does not count toward a budget. ' : ''}Shows how the last run was done, and why`}
              >
                {money(report.totalCostUsd, costUnknown)}
              </button>
            )}
            <button type="button" className="cx-icon" aria-label="Terminal" aria-pressed={terminalVisible} title="Terminal (Ctrl `)" onClick={() => dispatch(toggleTerminal())}><TerminalSquare size={16} /></button>
            <button type="button" className="cx-icon" aria-label="Agents" aria-pressed={open} title={open ? 'Hide the agents' : 'Show the agents'} onClick={() => { if (!open) dispatch(setBesideTab('agents')); dispatch(setBeside(open ? 'closed' : 'open')); }}>
              <Network size={16} />{agents.length > 0 && (working ? `${working}/${agents.length}` : agents.length)}
            </button>
            <HelpButton context="chat" />
          </header>
          <div style={{ flex: 1, minHeight: 0 }}><ChatPanel socket={socket} /></div>
        </div>
      )}
      {open && <BesidePanel agents={agents} sessionId={here} />}
    </div>
  );
}
