// One conversation with a model on GitHub Copilot, as Cascade needs it: it hands over what was said
// so far, asks for what comes next, and gets text or the tools the model wants. The tools are only
// declared to the kit. Cascade runs them itself, with its own questions and limits, and hands the
// results back: to the same conversation, which was kept waiting for them, where nothing else changed.

import type { CopilotSignIn } from '../copilot.js';
import { createHash } from 'node:crypto';
import type { ConversationMessage, GenerateOptions, ImageAttachment, ToolCall } from '../../types.js';
import { CopilotError, copilotErrorFrom } from './errors.js';
import type { CopilotClient, CopilotEvent, CopilotSession, CopilotSessionOptions, HandedOver } from './kit-types.js';

type Blob = { type: 'blob'; mimeType: string; displayName: string; data: string };
/** Said to a model that is to go on after the results of its tools, in a conversation that had to be opened anew. */
export const GO_ON = 'Go on from here.';
/** So long nothing may come from the runtime before it is asked whether it is still there. */
const QUIET_MS = 30_000;

const textOf = (content: ConversationMessage['content']): string => (typeof content === 'string' ? content
  : content.map((part) => (part.type === 'text' ? part.text : part.type === 'tool_result' ? part.content : '')).filter(Boolean).join('\n'));
const picturesOf = (content: ConversationMessage['content']): Blob[] => (typeof content === 'string' ? [] : content.flatMap((part) => (part.type === 'image' ? blob(part.image) : [])));
const blob = (image: ImageAttachment): Blob[] => (image.type === 'base64' ? [{ type: 'blob', mimeType: image.mimeType, displayName: 'image', data: image.data }] : []);

/** What Cascade has of a conversation, as the kit takes it: what was said before, and what is asked now. */
export function handOver(options: Pick<GenerateOptions, 'messages' | 'systemPrompt' | 'images'>): { system: string; events: HandedOver[]; prompt: string; attachments: Blob[] } {
  const system = [options.systemPrompt ?? ''];
  const messages = [...options.messages];
  while (messages[0]?.role === 'system') system.push(textOf(messages.shift()!.content));
  const last = messages.at(-1);
  const asked = last && (last.role === 'user' || last.role === 'system') ? messages.pop() : undefined;

  const events: HandedOver[] = [];
  const open = new Map<string, string>();
  let pictures: Blob[] = [];
  const complete = (id: string, content: string): void => { open.delete(id); events.push({ type: 'tool.execution_complete', data: { toolCallId: id, success: true, result: { content } } }); };
  // Every tool that was asked for has to have a result, even where Cascade has left it out since.
  const closeAll = (): void => { for (const id of [...open.keys()]) complete(id, '(This result is no longer kept.)'); };
  messages.forEach((message, i) => {
    const text = textOf(message.content);
    if (message.role === 'tool' && message.toolCallId && open.has(message.toolCallId)) {
      complete(message.toolCallId, text);
      pictures.push(...picturesOf(message.content));
      return;
    }
    closeAll();
    if (message.role === 'assistant') {
      const calls = message.toolCalls ?? [];
      if (!text && !calls.length) return;
      events.push({ type: 'assistant.message', data: { messageId: `m${i}`, content: text, ...(calls.length ? { toolRequests: calls.map((call) => ({ name: call.name, toolCallId: call.id, arguments: call.input })) } : {}) } });
      for (const call of calls) { open.set(call.id, call.name); events.push({ type: 'tool.execution_start', data: { toolCallId: call.id, toolName: call.name, arguments: call.input } }); }
      return;
    }
    const with_ = [...pictures, ...picturesOf(message.content)];
    pictures = [];
    const said = message.role === 'tool' ? `The result of an earlier tool:\n${text}` : text;
    if (said || with_.length) events.push({ type: 'user.message', data: { content: said || '(a picture)', ...(with_.length ? { attachments: with_ } : {}) } });
  });
  closeAll();
  const attachments = [...pictures, ...(asked ? picturesOf(asked.content) : []), ...(options.images ?? []).flatMap(blob)];
  return { system: system.filter(Boolean).join('\n\n'), events, prompt: (asked && textOf(asked.content)) || GO_ON, attachments };
}

/** Tells whether two calls are about the same conversation, with the same instructions and tools. */
const markOf = (messages: readonly ConversationMessage[], options: GenerateOptions): string =>
  createHash('sha256').update(JSON.stringify([options.systemPrompt ?? '', options.tools?.map((tool) => tool.name) ?? [], messages])).digest('hex');

export interface Answer { content: string; toolCalls: ToolCall[]; finishReason: 'stop' | 'length' | 'tool_use'; input: number; cached: number; output: number; /** Which model it was, as the kit says. */ model?: string }

export class CopilotTurn {
  private readonly events: CopilotEvent[] = [];
  private wake: (() => void) | undefined;
  private readonly leave: () => void;
  /** The tools the model waits for, by the call's id, with the number the kit answers them by. */
  private waitingFor = new Map<string, string>();
  private mark = '';
  private expires: NodeJS.Timeout | undefined;

  private constructor(private readonly client: CopilotClient, readonly signIn: CopilotSignIn, private readonly session: CopilotSession) {
    this.leave = session.on((event) => { if (!event.agentId) { this.events.push(event); this.wake?.(); } });
  }

  static async open(client: CopilotClient, signIn: CopilotSignIn, session: CopilotSessionOptions): Promise<CopilotTurn> {
    return new CopilotTurn(client, signIn, await client.createSession(session));
  }

  /**
   * Right before anything goes out: getting there takes a while, and meanwhile somebody may have
   * stopped it, who is not to pay for an answer, or disconnected the account.
   */
  private mayGoOn(options: GenerateOptions): void {
    options.signal?.throwIfAborted();
    if (!this.signIn.ready()) throw new CopilotError('GitHub Copilot was disconnected while this was running.', 'sign_in_required');
  }

  /** The conversation so far is handed over, and the last message asked. */
  async begin(options: GenerateOptions, onText: (text: string) => void): Promise<Answer> {
    const { events, prompt, attachments } = handOver(options);
    this.mayGoOn(options);
    if (events.length) await this.session.rpc.history.importConversation({ events });
    // What came until now, such as word that nothing goes on yet, isn't about this question.
    this.events.length = 0;
    this.mayGoOn(options);
    await this.session.send({ prompt, ...(attachments.length ? { attachments } : {}) });
    return this.listen(options, onText);
  }

  /**
   * Whether these messages are what this conversation waits for: all it knows, unchanged, then what
   * the model said, then a result for each of the tools it asked for, and nothing else.
   */
  isAwaiting(options: GenerateOptions): boolean {
    const { messages } = options;
    let from = messages.length;
    while (from > 0 && messages[from - 1]!.role === 'tool') from--;
    const results = messages.slice(from);
    return this.waitingFor.size > 0 && results.length === this.waitingFor.size
      && results.every((one) => this.waitingFor.has(one.toolCallId ?? '') && !picturesOf(one.content).length)
      && messages[from - 1]?.role === 'assistant' && markOf(messages.slice(0, from - 1), options) === this.mark;
  }

  async goOn(options: GenerateOptions, onText: (text: string) => void): Promise<Answer> {
    clearTimeout(this.expires);
    const waiting = this.waitingFor;
    this.waitingFor = new Map();
    for (const message of options.messages.slice(-waiting.size)) {
      this.mayGoOn(options);
      await this.session.rpc.tools.handlePendingToolCall({ requestId: waiting.get(message.toolCallId!)!, result: textOf(message.content) || '(no output)' });
    }
    return this.listen(options, onText);
  }

  /** Kept until its tools have run, which can take as long as somebody needs to allow one. */
  keep(options: GenerateOptions, forMs: number, onExpired: () => void): void {
    this.mark = markOf(options.messages, options);
    this.expires = setTimeout(onExpired, forMs);
    this.expires.unref();
  }

  async close(): Promise<void> {
    clearTimeout(this.expires);
    this.waitingFor.clear();
    this.leave();
    await this.session.disconnect().catch(() => {});
    // With it goes what the runtime wrote down of it.
    await this.client.deleteSession(this.session.sessionId).catch(() => {});
  }

  private async next(signal: AbortSignal | undefined): Promise<CopilotEvent> {
    while (!this.events.length) {
      signal?.throwIfAborted();
      const quiet = await new Promise<boolean>((done) => {
        const over = (is: boolean) => () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); this.wake = undefined; done(is); };
        const stop = over(false);
        const timer = setTimeout(over(true), QUIET_MS);
        this.wake = over(false);
        signal?.addEventListener('abort', stop, { once: true });
      });
      if (quiet) await this.isThere();
    }
    return this.events.shift()!;
  }

  private async isThere(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('late')), 10_000); });
    try { await Promise.race([this.client.ping(), late]); } catch { throw new CopilotError('The Copilot kit stopped answering.', 'unavailable', 503); } finally { clearTimeout(timer); }
  }

  private async listen(options: GenerateOptions, onText: (text: string) => void): Promise<Answer> {
    const { signal } = options;
    const said = new Map<string, string>();
    const calls = new Map<string, ToolCall & { state: 'asked' | 'ours' | 'theirs' }>();
    const used: Pick<Answer, 'input' | 'cached' | 'output' | 'model'> = { input: 0, cached: 0, output: 0 };
    // The runtime also says that nothing goes on before it has begun: only after a turn is that the end.
    let [streamed, over, cut] = ['', false, false];
    const count = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0);
    const answer = (finishReason: Answer['finishReason'], toolCalls: ToolCall[]): Answer => ({ content: [...said.values()].filter(Boolean).join('\n\n') || streamed, toolCalls, finishReason, ...used });
    try {
      for (;;) {
        const { type, data } = await this.next(signal);
        if (type === 'assistant.turn_end') over = true;
        else if (type === 'assistant.message_delta') { const text = String(data['deltaContent'] ?? ''); streamed += text; if (text) onText(text); }
        else if (type === 'assistant.usage') {
          used.input += count(data['inputTokens']); used.cached += count(data['cacheReadTokens']); used.output += count(data['outputTokens']);
          cut = data['finishReason'] === 'length';
          if (typeof data['model'] === 'string' && data['model'] !== 'auto') used.model = data['model'];
        } else if (type === 'assistant.message') {
          said.set(String(data['messageId']), String(data['content'] ?? ''));
          for (const call of (data['toolRequests'] ?? []) as Array<{ toolCallId: string; name: string; arguments?: unknown }>) {
            if (!calls.has(call.toolCallId)) calls.set(call.toolCallId, { id: call.toolCallId, name: call.name, input: (call.arguments ?? {}) as Record<string, unknown>, state: 'asked' });
          }
        } else if (type === 'external_tool.requested') {
          const id = String(data['toolCallId']);
          calls.set(id, { id, name: String(data['toolName']), input: (data['arguments'] ?? {}) as Record<string, unknown>, state: 'ours' });
          this.waitingFor.set(id, String(data['requestId']));
        } else if (type === 'tool.execution_complete') {
          // The kit answered it by itself, as for a tool that doesn't exist: the model hears that and goes on.
          const call = calls.get(String(data['toolCallId']));
          if (call && call.state === 'asked') call.state = 'theirs';
        } else if (type === 'session.error') throw copilotErrorFrom(data);
        else if (type === 'session.idle' && (over || said.size)) return answer(cut ? 'length' : 'stop', []);

        const all = [...calls.values()];
        if (all.some((call) => call.state === 'ours') && all.every((call) => call.state !== 'asked')) {
          return answer('tool_use', all.filter((call) => call.state === 'ours').map(({ id, name, input }) => ({ id, name, input })));
        }
      }
    } catch (e) {
      if (signal?.aborted) await this.session.abort().catch(() => {});
      throw e;
    }
  }
}
