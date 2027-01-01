import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { fetchWorkspaceDevices } from '../lib/api.js';
import {
  AUTO_ENV, applyOfferEvent, applyWorkspaceEvent, autoEnvironment, clearWaiting, isComputer, parseWorkspaceEvent, workspaceDeviceForRun,
  type SandboxKind, type SandboxOffer, type WorkspaceDevice, type WorkspaceEvent, type WorkspaceRunView } from '../lib/workspaceRun.js';

/**
 * Where a run works, and what it did there.
 *
 * The choice (Cloud, or one of the user's desktops) is remembered per conversation, in this
 * page only: a new chat starts on Auto, or on Cloud where this tab has no sandbox to offer. The run's view (the folder's label, what is waiting
 * on the user's computer, the files it changed) comes from the server's `workspace:*` events
 * and is kept per conversation like the browser panel's. Nothing is stored or logged.
 *
 * `enabled` is `/api/config`'s `workspaceRelay`: with it off, this does nothing at all.
 */
const NONE: readonly SandboxKind[] = [];

export function useWorkspaceRun(
  socket: Socket | null, relay: boolean, conversationId: string | undefined, busy: boolean, sandbox = false,
  /**
   * With several chats running at once: each run start by its chat (the chat session's
   * `lastStart`), and whether the chat on screen is the one running. Without them, a start
   * is the window turning busy, as when one run at a time was all there was.
   */
  concurrent?: { lastStart: { key: string; seq: number } | null; busyHere: boolean },
  /** The sandboxes this tab can start: with any, a chat without a choice is on Auto. */
  can: readonly SandboxKind[] = NONE,
) {
  // The picker is there for either: a computer to work in (the relay), or a sandbox in this tab.
  const enabled = relay || sandbox;
  const key = conversationId ?? '';
  const [devices, setDevices] = useState<WorkspaceDevice[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const choicesRef = useRef(choices);
  choicesRef.current = choices;
  const [views, setViews] = useState<Record<string, WorkspaceRunView | undefined>>({});
  /**
   * The run now going, as it was sent: its conversation (the blank chat's '' until the
   * server names it) and the desktop it asked for. The consent notice is about this run
   * only, wherever the user looks meanwhile; `attached` is whether its computer answered.
   */
  type RunRecord = { deviceId: string | undefined; attached: boolean; named?: string };
  /** Every run going, by its chat ('' for a blank chat's first turn until it is named). */
  const [runs, setRuns] = useState<Record<string, RunRecord>>({});

  /** What a chat's run asked to have turned on, by its chat. */
  const [offers, setShownOffers] = useState<Record<string, SandboxOffer>>({});
  // Read by the next event at once: after a reconnect several come together, before the page has drawn any.
  const offersRef = useRef(offers);
  const setOffers = useCallback((change: (o: Record<string, SandboxOffer>) => Record<string, SandboxOffer>) => {
    offersRef.current = change(offersRef.current);
    setShownOffers(offersRef.current);
  }, []);

  const keyRef = useRef(key);
  keyRef.current = key;

  /** Re-read the list. Called when the picker opens, so an app opened a moment ago shows as online. */
  const refresh = useCallback(() => {
    if (!relay) { setDevices([]); return; }
    setLoading(true);
    fetchWorkspaceDevices().then(
      (r) => { setDevices(Array.isArray(r.devices) ? r.devices : []); setFailed(false); setLoading(false); },
      () => { setFailed(true); setLoading(false); },
    );
  }, [relay]);

  useEffect(() => { refresh(); }, [refresh]);

  /**
   * A first message starts a conversation with no id, and the server gives the run one:
   * the desktop that run was sent with goes with it, and the blank chat goes back to Cloud.
   * Called by the chat session for its own run's id only (`onFirstTurnConversation`), so
   * opening another chat while the first run starts carries nothing there.
   */
  const adoptFirstTurn = useCallback((conversationId: string, deviceId: string | undefined) => {
    setRuns((m) => {
      if (!m['']) return m;
      const { '': first, ...rest } = m;
      return { ...rest, [conversationId]: first };
    });
    setChoices((c) => {
      const { '': _blank, ...rest } = c;
      // Auto is no choice of its own: it is what a chat without one has.
      if (rest[conversationId] !== undefined || !deviceId || deviceId.startsWith(AUTO_ENV)) return c[''] === undefined ? c : rest;
      return { ...rest, [conversationId]: deviceId };
    });
  }, []);

  // A run starts: what it was sent with is what the composer shows now, the moment of the send.
  const record = (k: string): void => {
    setRuns((m) => ({ ...m, [k]: { deviceId: enabled ? choicesRef.current[k] : undefined, attached: false } }));
    setOffers((o) => without(o, k)); // what is said there is about the run before
  };
  const wasBusy = useRef(busy);
  useEffect(() => {
    const started = busy && !wasBusy.current;
    wasBusy.current = busy;
    if (started && !concurrent) record(keyRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, enabled]);
  // Each start, by its chat, when the chat session reports them (several chats at once).
  const startSeq = concurrent?.lastStart?.seq;
  useEffect(() => {
    if (concurrent?.lastStart) record(concurrent.lastStart.key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startSeq, enabled]);

  useEffect(() => {
    if (busy) return;
    setRuns({});
    // Nobody is asking any more. What went wrong is still worth reading.
    setOffers((o) => (Object.values(o).some((x) => x.state === 'asking' || x.state === 'starting') ? Object.fromEntries(Object.entries(o).filter(([, x]) => x.state === 'late' || x.state === 'failed')) : o));
    // A run that is over is not waiting on anyone.
    setViews((v) => {
      let changed = false;
      const next: typeof v = {};
      for (const [k, view] of Object.entries(v)) {
        const cleared = clearWaiting(view);
        if (cleared !== view) changed = true;
        next[k] = cleared;
      }
      return changed ? next : v;
    });
  }, [busy]);

  useEffect(() => {
    // Listened for whether or not /api/config has answered yet: a reload's replay (the
    // run's attachment first) can arrive before it, and is sent once. The server sends
    // these only when it has workspaces on, and what is shown still waits for `enabled`.
    if (!socket) return;
    const on = (type: WorkspaceEvent['type']) => (raw: unknown) => {
      const parsed = parseWorkspaceEvent(type, raw);
      if (!parsed) return;
      const k = parsed.conversationId ?? keyRef.current;
      // Its own run's computer answered (a first turn's id may not be adopted yet).
      // A first turn's chat has no id in the page until the run ends: the id its workspace
      // events carry is remembered, so the blank chat shows its workspace while it runs.
      if (parsed.event.type === 'attached') {
        setRuns((m) => {
          if (m[k]) return { ...m, [k]: { ...m[k]!, attached: true } };
          if (m['']) return { ...m, '': { ...m['']!, attached: true, named: k } };
          return m;
        });
        // Turned on during the run: the chat stays in it, and is not asked again.
        const offer = offersRef.current[k];
        if (offer) {
          setChoices((c) => ({ ...c, [k]: `sandbox:${offer.runtime}` }));
          setOffers((o) => without(o, k));
        }
      }
      setViews((v) => {
        const next = applyWorkspaceEvent(v[k], parsed.event);
        return next === v[k] ? v : { ...v, [k]: next };
      });
    };
    const handlers = (['attached', 'waiting', 'review', 'detached', 'call', 'result'] as const).map((t) => [`workspace:${t}`, on(t)] as const);
    const onOffer = (type: 'offer' | 'offer-closed' | 'not-started') => (raw: unknown) => {
      const said = (raw as { conversationId?: unknown } | null)?.conversationId;
      const k = typeof said === 'string' ? said : keyRef.current;
      // As above: a first turn's chat may not have its name in the page yet.
      if (type === 'offer') setRuns((m) => (!m[k] && m[''] ? { ...m, '': { ...m['']!, named: k } } : m));
      setOffers((o) => {
        const next = applyOfferEvent(o[k] ?? null, type, raw);
        return next === (o[k] ?? null) ? o : next ? { ...o, [k]: next } : without(o, k);
      });
    };
    const all = [...handlers, ...(['offer', 'offer-closed', 'not-started'] as const).map((t) => [`sandbox:${t}`, onOffer(t)] as const)];
    for (const [name, fn] of all) socket.on(name, fn);
    return () => { for (const [name, fn] of all) socket.off(name, fn); };
  }, [socket, setOffers]);

  const selected = enabled ? choices[key] : undefined;
  const select = useCallback((deviceId: string | undefined) => {
    setChoices((c) => {
      const next = { ...c };
      if (deviceId) next[keyRef.current] = deviceId; else delete next[keyRef.current];
      return next;
    });
  }, []);

  const run = runs[key];
  /** The chat whose run is on screen: a blank chat's first turn is known by the name its events carry. */
  const runKey = key === '' && run?.named ? run.named : key;
  const offer = enabled ? offers[runKey] : undefined;
  const answerOffer = useCallback((on: boolean) => {
    if (!offer || offer.state !== 'asking') return;
    socket?.emit('sandbox:answer', { requestId: offer.requestId, conversationId: runKey, on });
    // At once, not when the server says so: the button was pressed.
    setOffers((o) => (on ? { ...o, [runKey]: { ...offer, state: 'starting' } } : without(o, runKey)));
  }, [socket, offer, runKey, setOffers]);
  const askedDevice = run?.deviceId;
  const deviceName = askedDevice ? devices?.find((d) => d.id === askedDevice)?.name : undefined;
  return {
    enabled,
    devices: devices ?? [],
    devicesKnown: devices !== null,
    loading,
    failed,
    refresh,
    /** What was chosen for this conversation, or undefined for what a chat has without a choice. */
    selected,
    select,
    /** What goes in the run payload. */
    workspaceDeviceId: workspaceDeviceForRun(selected),
    /** What a run is started with: a device id, a sandbox choice, Auto with what this tab can start, or undefined for Cloud. */
    environment: selected ?? (enabled && can.length ? autoEnvironment(can) : undefined),
    /** What this chat's run asked to have turned on, and the answer to it. */
    offer,
    answerOffer,
    /** Whether a chat's run waits for that answer. */
    asksForSandbox: (id: string) => offers[id]?.state === 'asking',
    /** Whether the sandbox is offered here. */
    sandbox,
    /** For useChatSession's onFirstTurnConversation. */
    adoptFirstTurn,
    /** This run asked for a workspace and its computer has not answered yet. */
    // A sandbox asks no one: it is this tab.
    awaitingConsent: enabled && (concurrent ? concurrent.busyHere : busy) && !!run && isComputer(run.deviceId) && !run.attached,
    awaitingDeviceName: deviceName ?? 'your computer',
    view: enabled ? views[key] ?? views[runKey] : undefined,
  };
}

function without<T>(all: Record<string, T>, k: string): Record<string, T> {
  if (!(k in all)) return all;
  const { [k]: _gone, ...rest } = all;
  return rest;
}
