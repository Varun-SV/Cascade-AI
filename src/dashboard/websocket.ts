// ─────────────────────────────────────────────
//  Cascade AI — WebSocket (Socket.io)
// ─────────────────────────────────────────────

import { Server as SocketServer } from 'socket.io';
import { attachmentIdsFrom } from './run-files.js';
import parser from 'socket.io-msgpack-parser';
import type { Server as HttpServer } from 'node:http';
import type {
  CascadeEvent,
  PeerMessageEvent,
  PermissionDecisionPayload,
  PermissionRequest,
  RuntimeRefreshPayload,
  SessionSubscriptionPayload,
  ThinkingLevel,
} from '../types.js';
import { thinkingLevelFrom } from '../providers/thinking.js';
import { sandboxFrom } from './run-sandbox.js';
import type { SandboxRuntime, SandboxTransport } from '../workspace/page-sandbox.js';
import { verifyToken } from './auth.js';
import type { SettingsPayload, SettingsSnapshot } from '../config/settings-payload.js';
import {
  normalizePermissionDecisionPayload,
  normalizeRuntimeRefreshPayload,
  normalizeSessionSubscriptionPayload,
} from './socket-protocol.js';

interface DashboardSocketOptions {
  authRequired: boolean;
  secret: string;
  corsOrigin?: string | string[];
}

/**
 * The Settings save as it arrives over the socket — the SAME type the desktop
 * IPC bridge takes.
 *
 * It was a narrower hand-written copy, and the narrowing was not harmless: the
 * panel posts one payload to both surfaces, so a field missing from this
 * declaration was not missing from the wire, merely invisible to the code
 * handling it. That hid the endpoint a key was typed beside (a public-host key
 * ended up stored against a gateway) and then hid budget, Azure, web-search and
 * advanced entirely (controls that reported success and changed nothing).
 */
export type ConfigUpdatePayload = SettingsPayload;

/** What the save could not store, phrased for the person who typed it. */
export interface ConfigUpdateResult {
  refused: Array<{ type: string; reason: string; message: string }>;
  /** What is actually stored now — the panel re-hydrates from this. */
  snapshot?: SettingsSnapshot;
  /**
   * Set when the save could not be written to disk. Its absence is the only
   * thing that makes this acknowledgement mean "durable" rather than merely
   * "the handler ran".
   */
  error?: string;
}

/** A message for a run that is going on, as the desktop app or the API sends it. */
export interface SaidToRun {
  message: string;
  sessionId?: string;
  /** One worker of the run, and nobody else: a hint its managers are not told of. */
  nodeId?: string;
  /** The app's name for it, for its updates to go by. */
  id?: string;
  as?: 'change' | 'next';
}

export class DashboardSocket {
  private io: SocketServer;
  private authRequired: boolean;
  private secret: string;

  constructor(httpServer: HttpServer, options: DashboardSocketOptions) {
    const corsOrigin = options.corsOrigin ?? '*';
    this.io = new SocketServer(httpServer, {
      cors: { origin: corsOrigin, methods: ['GET', 'POST'] },
      parser,
    });
    this.authRequired = options.authRequired;
    this.secret = options.secret;
    this.setupHandlers();
  }

  /** How many sockets are currently in a room — 0 means nobody can answer. */
  roomSize(room: string): number {
    return this.io.sockets.adapter.rooms.get(room)?.size ?? 0;
  }

  /** Is this exact connection still live? A reconnect issues a NEW socket id. */
  hasSocket(socketId: string): boolean {
    return this.io.sockets.sockets.has(socketId);
  }

  /** To everyone in a room, or in any of several: once to each. A socket's own id is a room with only it in. */
  broadcastToRoom(room: string | string[], event: string, data: unknown): void {
    this.io.to(room).emit(event, data);
  }

  broadcast(event: string, data: unknown): void {
    this.io.emit(event, data);
  }

  emitCascadeEvent(ev: CascadeEvent): void {
    this.io.emit('cascade:event', ev);
  }

  /**
   * `extra` exists because this signature is positional: every field the tier
   * emits that is not named here is silently dropped on this path, while the
   * other two forwarders spread the whole event through. That asymmetry is how
   * a field can reach the web dashboard from one code path and not another.
   */
  emitTierStatus(
    tierId: string, role: string, status: string, sessionId: string, action?: string,
    extra?: Record<string, unknown>,
  ): void {
    const payload = { tierId, role, status, action, timestamp: new Date().toISOString(), sessionId, ...extra };
    this.io.emit('tier:status', payload);
    this.io.to(`session:${sessionId}`).emit('tier:status', payload);
  }

  emitStreamToken(tierId: string, text: string, sessionId: string): void {
    this.io.to(`session:${sessionId}`).emit('stream:token', { tierId, text, sessionId });
  }

  emitPeerMessage(event: PeerMessageEvent): void {
    this.io.to(`session:${event.sessionId}`).emit('peer:message', event);
  }

  /** To the session's own viewers: its input is the run's, and may be a local-only subtask's. */
  emitApprovalRequest(request: PermissionRequest, sessionId: string): void {
    this.io.to(`session:${sessionId}`).emit('permission:user-required', { sessionId, ...request });
  }

  onApprovalResponse(callback: (data: PermissionDecisionPayload) => void): void {
    this.io.on('connection', (socket) => {
      socket.on('permission:decision', (payload: PermissionDecisionPayload) => {
        callback(normalizePermissionDecisionPayload(payload));
      });
    });
  }

  private setupHandlers(): void {
    this.io.on('connection', (socket) => {
      const token = typeof socket.handshake.auth?.token === 'string'
        ? socket.handshake.auth.token
        : undefined;
      const user = token ? verifyToken(token, this.secret) : null;

      if (this.authRequired && !user) {
        socket.emit('auth:error', { error: 'Unauthorized socket connection' });
        socket.disconnect(true);
        return;
      }

      socket.data.user = user ?? undefined;

      socket.emit('runtime:refresh', { scope: 'workspace' } satisfies RuntimeRefreshPayload);
      socket.emit('runtime:refresh', { scope: 'global' } satisfies RuntimeRefreshPayload);
      socket.on('runtime:refresh', (payload?: RuntimeRefreshPayload) => {
        this.io.emit('runtime:refresh', normalizeRuntimeRefreshPayload(payload));
      });
      socket.on('session:halt', (payload: { sessionId?: string }) => {
        this.io.emit('session:halt', payload);
      });
      socket.on('session:approve', (payload: { nodeId?: string }) => {
        this.io.emit('session:approve', payload);
      });
      socket.on('session:message-injected', (payload: { message?: string }) => {
        this.io.emit('session:message-injected', payload);
      });
      socket.on('join:session', (payload: SessionSubscriptionPayload) => {
        const { sessionId } = normalizeSessionSubscriptionPayload(payload);
        socket.join(`session:${sessionId}`);
      });
      socket.on('leave:session', (payload: SessionSubscriptionPayload) => {
        const { sessionId } = normalizeSessionSubscriptionPayload(payload);
        socket.leave(`session:${sessionId}`);
      });
      socket.on('session:rate', (payload: { sessionId?: string; rating?: string }) => {
        const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
        const rating = payload?.rating === 'good' || payload?.rating === 'bad' ? payload.rating : null;
        if (sessionId && rating) {
          this.io.emit('session:rate', { sessionId, rating });
        }
      });
    });
  }

  /**
   * A client subscribed to a session's room.
   *
   * The host uses this to replay a gate the run is already parked on. Socket.IO
   * does not buffer room emissions, so a prompt broadcast while the renderer was
   * reconnecting is simply gone; without a replay the section waits out its full
   * timeout with the user sitting in front of a screen that never asked.
   */
  onJoinSession(callback: (sessionId: string, socketId: string) => void): void {
    this.io.on('connection', (socket) => {
      socket.on('join:session', (payload: SessionSubscriptionPayload) => {
        const { sessionId } = normalizeSessionSubscriptionPayload(payload);
        if (sessionId) callback(sessionId, socket.id);
      });
    });
  }

  onSessionRate(callback: (sessionId: string, rating: 'good' | 'bad') => void): void {
    this.io.on('connection', (socket) => {
      socket.on('session:rate', (payload: { sessionId?: string; rating?: string }) => {
        const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
        const rating = payload?.rating === 'good' || payload?.rating === 'bad' ? payload.rating as 'good' | 'bad' : null;
        if (sessionId && rating) callback(sessionId, rating);
      });
    });
  }

  onSessionHalt(callback: (sessionId: string) => void): void {
    this.io.on('connection', (socket) => {
      socket.on('session:halt', (payload: { sessionId?: string }) => {
        if (typeof payload?.sessionId === 'string') {
          callback(payload.sessionId);
        }
      });
    });
  }

  /**
   * Boardroom plan decisions from a connected client. The desktop shows a
   * plan-review modal on `plan:approval-required` and answers here; the
   * server routes the decision into the paused run via resolvePlanApproval.
   */
  onPlanDecision(callback: (data: { sessionId: string; approved: boolean; note?: string; editedPlan?: unknown }) => void): void {
    this.io.on('connection', (socket) => {
      socket.on('plan:decision', (payload: { sessionId?: string; approved?: boolean; note?: string; editedPlan?: unknown }) => {
        if (typeof payload?.sessionId === 'string' && typeof payload?.approved === 'boolean') {
          callback({
            sessionId: payload.sessionId,
            approved: payload.approved,
            note: typeof payload.note === 'string' && payload.note.trim() ? payload.note.trim() : undefined,
            editedPlan: payload.editedPlan,
          });
        }
      });
    });
  }

  /**
   * A section escalated and the run is parked waiting for an answer. The
   * desktop shows the escalation modal on `escalation:decision-required` and
   * answers here.
   *
   * Unlike a plan decision, silence is NOT taken as consent — the SDK fails
   * the section on timeout — so this handler only ever forwards a real choice.
   */
  onEscalationDecision(callback: (data: { sessionId: string; requestId?: string; action: 'retry' | 'skip' | 'guidance'; note?: string }) => void): void {
    this.io.on('connection', (socket) => {
      socket.on('escalation:decide', (payload: { sessionId?: string; requestId?: string; action?: string; note?: string }) => {
        const action = payload?.action;
        if (typeof payload?.sessionId !== 'string') return;
        if (action !== 'retry' && action !== 'skip' && action !== 'guidance') return;
        callback({
          sessionId: payload.sessionId,
          // Identifies WHICH parked section this answers — sections in a wave
          // run concurrently, so more than one can be waiting.
          requestId: typeof payload.requestId === 'string' ? payload.requestId : undefined,
          action,
          note: typeof payload.note === 'string' && payload.note.trim() ? payload.note.trim() : undefined,
        });
      });
    });
  }

  /**
   * Something the user says to a run that is going on, or a new course for something they said before.
   * `takenBack`: they take it back, while nobody has started on it.
   */
  onSessionSteer(callback: (said: SaidToRun, socketId: string) => void, takenBack: (said: { sessionId: string; id: string }, socketId: string) => void): void {
    this.io.on('connection', (socket) => {
      socket.on('session:unsteer', (payload: { sessionId?: unknown; id?: unknown }) => {
        if (typeof payload?.sessionId === 'string' && typeof payload.id === 'string') takenBack({ sessionId: payload.sessionId, id: payload.id }, socket.id);
      });
      socket.on('session:steer', (payload: Partial<Record<keyof SaidToRun, unknown>>) => {
        const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
        const message = text(payload?.message);
        if (!message) return;
        const as = payload.as === 'change' || payload.as === 'next' ? payload.as : undefined;
        callback({ message, sessionId: text(payload.sessionId), nodeId: text(payload.nodeId), id: text(payload.id), as }, socket.id);
      });
    });
  }

  /**
   * The handler's result is ACKNOWLEDGED to the caller.
   *
   * A settings save can be partly refused — a key whose host cannot be
   * determined is deliberately not stored — and this path had no way to say so,
   * so the panel cleared the input and reported success over a key the backend
   * had dropped. Socket.IO's own ack channel carries it back, which needs no
   * new event name and cannot be missed by a client that forgot to subscribe.
   */
  onConfigUpdate(callback: (data: ConfigUpdatePayload) => Promise<ConfigUpdateResult>): void {
    this.io.on('connection', (socket) => {
      socket.on('config:update', (payload: unknown, ack?: (result: ConfigUpdateResult) => void) => {
        if (typeof payload !== 'object' || payload === null) return;
        // The save is a transaction and the write is async, so the
        // acknowledgement waits for it. Sending one before the write landed
        // would put this back to meaning "the handler started".
        void callback(payload as ConfigUpdatePayload).then((result) => {
          if (typeof ack === 'function') ack(result);
        });
      });
    });
  }

  /** A client connected: `socketId` is its new connection. */
  onConnect(callback: (socketId: string) => void): void {
    this.io.on('connection', (socket) => callback(socket.id));
  }

  /** A window confirmed it has handled a `run:accounting` report. */
  onAccountingConfirmed(callback: (id: unknown, socketId: string) => void): void {
    this.io.on('connection', (socket) => {
      socket.on('run:accounting:ack', (payload: { id?: unknown }) => callback(payload?.id, socket.id));
    });
  }

  /** The token a live connection presented when it connected, if any. */
  handshakeToken(socketId: string): string | undefined {
    const token = this.io.sockets.sockets.get(socketId)?.handshake.auth?.token;
    return typeof token === 'string' ? token : undefined;
  }

  /** The desktop handles site:look. A dashboard can join the same session without a renderer. */
  canShowSite(socketId: string): boolean {
    return this.io.sockets.sockets.get(socketId)?.handshake.auth?.siteLook === true;
  }

  /** Every live connection's id. */
  socketIds(): string[] {
    return [...this.io.sockets.sockets.keys()];
  }

  emitToSocket(socketId: string, event: string, data: unknown): void {
    this.io.sockets.sockets.get(socketId)?.emit(event, data);
  }

  /** The connection of the window that started a run, for the sandbox in it. */
  transportOf(socketId: string): SandboxTransport | undefined { return this.io.sockets.sockets.get(socketId); }

  /** A reconnect gives the window a new id. Only viewers of this session can take over a look. */
  sessionViewers(sessionId: string): string[] {
    return [...(this.io.sockets.adapter.rooms.get(`session:${sessionId}`) ?? [])];
  }

  /** The files of a website in the open folder: `look` names the look they are read for, if it is a run's. */
  onSite(
    files: (look: unknown, folder: unknown) => Promise<unknown>,
    read: (path: unknown, look: unknown, folder: unknown) => Promise<Uint8Array>,
    offline: (look: unknown) => Promise<boolean>,
  ): void {
    const answer = (work: Promise<unknown>, reply: unknown): void => {
      if (typeof reply !== 'function') { work.catch(() => undefined); return; }
      work.then((value) => reply({ ok: true, value }), (e: unknown) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    };
    this.io.on('connection', (socket) => {
      socket.on('site:files', (msg: { look?: unknown; folder?: unknown } | null, reply: unknown) => answer(files(msg?.look, msg?.folder), reply));
      socket.on('site:offline', (msg: { look?: unknown } | null, reply: unknown) => answer(offline(msg?.look), reply));
      socket.on('site:read', (msg: { path?: unknown; look?: unknown; folder?: unknown } | null, reply: unknown) => {
        // Send MessagePack binary. The browser decoder returns [0, ArrayBuffer] for a
        // plain Uint8Array, so the desktop preview would read two zeros instead of the file.
        const file = read(msg?.path, msg?.look, msg?.folder)
          .then((bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        answer(file, reply);
      });
    });
  }

  onConfigGet(callback: (socketId: string) => void): void {
    this.io.on('connection', (socket) => {
      socket.on('config:get', () => callback(socket.id));
    });
  }

  onCascadeRun(callback: (prompt: string, model: string, socketId: string, sessionId?: string, forceTier?: string, attachmentIds?: string[], thinking?: ThinkingLevel, waited?: string, sandbox?: SandboxRuntime, completeIn?: unknown) => void): void {
    this.io.on('connection', (socket) => {
      socket.on('cascade:run', (payload: { prompt?: string; model?: string; sessionId?: string; forceTier?: string; attachmentIds?: unknown; thinking?: unknown; waited?: unknown; sandbox?: unknown; completeIn?: unknown }) => {
        if (typeof payload?.prompt === 'string' && payload.prompt.trim()) {
          const sessionId = typeof payload.sessionId === 'string' && payload.sessionId.trim()
            ? payload.sessionId.trim()
            : undefined;
          let sandbox: SandboxRuntime | undefined;
          try { sandbox = sandboxFrom(payload.sandbox); } catch (err) { socket.emit('session:error', { sessionId, error: (err as Error).message }); return; }
          const forceTier = ['T1', 'T2', 'T3'].includes(payload.forceTier as string) ? payload.forceTier : undefined;
          // The run's thinking level; anything else (or 'auto') leaves the models at their defaults.
          callback(payload.prompt.trim(), payload.model ?? 'auto', socket.id, sessionId, forceTier, attachmentIdsFrom(payload.attachmentIds), thinkingLevelFrom(payload.thinking),
            typeof payload.waited === 'string' && payload.waited.length <= 100 ? payload.waited : undefined,
            sandbox, payload.completeIn);
        }
      });
    });
  }

  close(): void {
    this.io.close();
  }
}






























