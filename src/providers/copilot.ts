// ─────────────────────────────────────────────
//  Cascade AI — GitHub Copilot provider
// ─────────────────────────────────────────────
//
//  Models on the person's own GitHub Copilot plan, through GitHub's own kit
//  (`@microsoft/copilot-sdk`, fetched when it is first needed: copilot/kit.ts).
//  The kit is an agent of its own. Here it is only a way to a model: it gets
//  Cascade's instructions and Cascade's tools and nothing else, and it never
//  runs a tool. Planning, workers, checks and questions stay Cascade's.
//
//  Requests count against the plan and cost no money per token. Nothing here
//  switches to another way of paying; a failure is reported as it is.

import type { GenerateOptions, GenerateResult, ModelInfo, ProviderConfig, StreamChunk } from '../types.js';
import { BaseProvider } from './base.js';
import { CopilotError, noModelFor } from './copilot/errors.js';
import { copilotHost, type CopilotHost } from './copilot/host.js';
import type { CopilotClient, CopilotModel, CopilotSessionOptions, CopilotToken } from './copilot/kit-types.js';
import { CopilotTurn, handOver, type Answer } from './copilot/turn.js';

/** Ids are registered as `copilot:<id>`: the same model may be there on a key of the person's own. */
export const COPILOT_MODEL_PREFIX = 'copilot:';
export const copilotModelId = (id: string): string => (id.startsWith(COPILOT_MODEL_PREFIX) ? id.slice(COPILOT_MODEL_PREFIX.length) : id);

/** A conversation waits this long for its tools: somebody may have to allow one first. */
const KEEP_MS = 25 * 60_000;

export interface CopilotSignIn {
  /** A token of this person's that is good for more than an hour. Throws a CopilotError where there is none. */
  token(): Promise<CopilotToken>;
  /** Local, and quick: whether somebody is signed in. */
  ready(): boolean;
  /**
   * This sign-in and no later one: renewed it stays the same, and once it is signed out or replaced
   * it gives nothing any more. The same object for as long as it is the same sign-in.
   */
  hold?(): CopilotSignIn;
}
export interface CopilotProviderDeps {
  signIn: CopilotSignIn;
  host?: CopilotHost;
  /** For trying it against a model that isn't Copilot's. */
  session?: Partial<Pick<CopilotSessionOptions, 'github' | 'inference'>>;
}

/** How hard each model can be asked to think, as Copilot listed it. */
const efforts = new Map<string, readonly string[]>();

export class CopilotProvider extends BaseProvider {
  private readonly host: CopilotHost;
  private readonly waiting = new Set<CopilotTurn>();

  constructor(config: ProviderConfig, model: ModelInfo, private readonly deps: CopilotProviderDeps) {
    super(config, model);
    this.host = deps.host ?? copilotHost();
  }

  generate(options: GenerateOptions): Promise<GenerateResult> {
    return this.generateStream(options, () => {});
  }

  async generateStream(options: GenerateOptions, onChunk: (chunk: StreamChunk) => void): Promise<GenerateResult> {
    options.signal?.throwIfAborted();
    return this.host.use((client) => this.ask(client, options, onChunk));
  }

  private async ask(client: CopilotClient, options: GenerateOptions, onChunk: (chunk: StreamChunk) => void): Promise<GenerateResult> {
    let shown = false;
    const onText = (text: string): void => { shown = true; onChunk({ text }); };
    const signIn = this.deps.signIn.hold?.() ?? this.deps.signIn;
    // One that was begun with another account is not gone on with.
    const known = [...this.waiting].find((turn) => turn.signIn === signIn && turn.isAwaiting(options));
    if (known) this.waiting.delete(known);
    // The kit asks for a token now and then, and goes on with the one it has in between. So it is looked at for each request.
    if (!this.deps.session?.github) await signIn.token().catch((e: unknown) => { void known?.close(); throw e; });
    if (known) {
      try {
        return this.finish(known, options, await known.goOn(options, onText), onChunk);
      } catch (e) {
        void known.close();
        // It may have ended while its tools ran. Then it is opened anew, unless something of it was seen, or GitHub itself refused.
        if (options.signal?.aborted || shown || (e instanceof CopilotError && e.kind !== 'unavailable')) throw e;
      }
    }
    const turn = await CopilotTurn.open(client, signIn, this.sessionFor(options, signIn)).catch((e: unknown) => { throw this.opening(e, client); });
    try {
      return this.finish(turn, options, await turn.begin(options, onText), onChunk);
    } catch (e) {
      void turn.close();
      if (e instanceof CopilotError && e.message === 'The Copilot kit stopped answering.') void this.host.restart(client);
      throw e;
    }
  }

  private finish(turn: CopilotTurn, options: GenerateOptions, answer: Answer, onChunk: (chunk: StreamChunk) => void): GenerateResult {
    const { content, toolCalls, finishReason } = answer;
    if (toolCalls.length) {
      this.waiting.add(turn);
      turn.keep(options, KEEP_MS, () => { this.waiting.delete(turn); void turn.close(); });
    } else void turn.close();
    const usage = this.makeUsage(answer.input, answer.output, answer.cached);
    onChunk({ text: '', finishReason, usage });
    const chosen = answer.model && answer.model !== copilotModelId(this.model.id) ? { chosen: answer.model } : {};
    return { content, usage, finishReason, ...chosen, ...(toolCalls.length ? { toolCalls } : {}) };
  }

  private sessionFor(options: GenerateOptions, signIn: CopilotSignIn): CopilotSessionOptions {
    const id = copilotModelId(this.model.id);
    const effort = effortFor(options.thinking, efforts.get(id) ?? []);
    return {
      model: id,
      github: { ...(this.deps.session?.github ?? { tokenProvider: () => signIn.token() }), telemetryEnabled: false },
      systemMessage: { mode: 'replace', content: handOver({ ...options, messages: options.messages.filter((message, i) => message.role === 'system' && options.messages.slice(0, i).every((before) => before.role === 'system')) }).system || 'Answer the request.' },
      tools: {
        // Nothing but what is declared here: none of the kit's own, which read and write files. Some of
        // Cascade's have the name of one of those (web_fetch, glob), and stand in its place.
        availableTools: options.tools?.length ? ['custom:*'] : [],
        definitions: (options.tools ?? []).map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema as Record<string, unknown>, skipPermission: true, overridesBuiltInTool: true })),
      },
      state: { infiniteSessions: { enabled: false } },
      ...(effort || this.deps.session?.inference ? { inference: { ...(effort ? { reasoningEffort: effort } : {}), ...this.deps.session?.inference } } : {}),
      streaming: true,
    };
  }

  /** Why a conversation could not be opened: mostly the sign-in, whose own words are kept. */
  private opening(e: unknown, client: CopilotClient): Error {
    if (e instanceof CopilotError) return e;
    const said = e instanceof Error ? e.message : String(e);
    if (/clos|disposed|exited|EPIPE/i.test(said)) { void this.host.restart(client); return new CopilotError('The Copilot kit stopped.', 'unavailable', 503); }
    return noModelFor(said) ?? new CopilotError(`GitHub Copilot could not be asked: ${said.slice(0, 300)}`, /token|auth|credential|sign/i.test(said) ? 'sign_in_required' : 'failed');
  }

  async countTokens(text: string): Promise<number> {
    return Math.ceil(text.length / 4);
  }

  /**
   * What this person's plan offers. There is no list to fall back on: who has to know why there is
   * none asks with `staticFallback: false`, and is told.
   */
  override async listModels(options: { staticFallback?: boolean } = {}): Promise<ModelInfo[]> {
    try {
      const { accessToken } = await this.deps.signIn.token();
      const { models } = await this.host.use((client) => client.rpc.models.list({ gitHubToken: accessToken }));
      for (const model of models) efforts.set(model.id, model.supportedReasoningEfforts ?? []);
      const usable = usableModels(models);
      if (!usable.length) {
        throw new CopilotError(`None of the models that GitHub offers on this Copilot plan can be used here (${models.slice(0, 8).map((model) => model.id).join(', ')}).`, 'not_eligible');
      }
      return usable;
    } catch (e) {
      if (options.staticFallback === false) throw e;
      return [];
    }
  }

  override async isAvailable(): Promise<boolean> {
    if (this.deps.signIn.ready()) return true;
    throw new Error('GitHub Copilot is not connected (run: cascade copilot signin)');
  }
}

/** Cascade's level of thinking as the nearest one the model knows. Undefined leaves the model its own. */
export function effortFor(thinking: GenerateOptions['thinking'], known: readonly string[]): string | undefined {
  const wanted = thinking === 'off' ? ['none', 'minimal', 'low'] : thinking === 'low' ? ['low', 'minimal'] : thinking === 'medium' ? ['medium'] : thinking === 'high' ? ['high'] : [];
  return wanted.find((one) => known.includes(one));
}

/** `auto` and its like stand for a choice of Copilot's own. Where there are models to choose from, Cascade does that. */
const PICKS_ITSELF = /^(?:auto|fusion)\b/;

/**
 * What Cascade offers of a plan's models. Copilot Free and Student have `auto` and nothing else: then
 * it is that. GitHub's list is empty for them, and doesn't name it.
 */
export function usableModels(models: readonly CopilotModel[]): ModelInfo[] {
  const usable = models.flatMap(toModelInfo);
  const auto = models.length ? models.find((model) => model.id === 'auto' && model.policy?.state !== 'disabled') : { id: 'auto' };
  if (usable.length || !auto) return usable;
  // Not known by a name that something else could have.
  const { baseModelId: _, ...info } = infoOf(auto);
  return [{ ...info, name: 'Auto (GitHub chooses)' }];
}

export function toModelInfo(model: CopilotModel): ModelInfo[] {
  return !model.id || PICKS_ITSELF.test(model.id) || model.policy?.state === 'disabled' ? [] : [infoOf(model)];
}

function infoOf(model: CopilotModel): ModelInfo {
  const { supports = {}, limits = {} } = model.capabilities ?? {};
  return {
    id: `${COPILOT_MODEL_PREFIX}${model.id}`,
    name: model.name || model.id,
    provider: 'copilot',
    baseModelId: model.id,
    contextWindow: limits.max_prompt_tokens ?? limits.max_context_window_tokens ?? 128_000,
    isVisionCapable: supports.vision === true,
    // On the plan: no money per token. A real zero, not a missing number.
    inputCostPer1kTokens: 0,
    outputCostPer1kTokens: 0,
    pricingUnknown: false,
    maxOutputTokens: limits.max_output_tokens ?? 16_000,
    supportsStreaming: true,
    supportsToolUse: supports.toolCalls !== false,
    isLocal: false,
  };
}
