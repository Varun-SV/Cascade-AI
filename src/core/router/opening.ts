// ─────────────────────────────────────────────
//  Cascade AI — What a model's reply opens with
// ─────────────────────────────────────────────
//
//  Some chat templates open the thinking inside the prompt. The reply then
//  starts in the middle of it, with no sign of that until the closing
//  `</think>`. Who shows an answer while it is written has to know whether
//  that can be, or thinking stands there as the answer.
//
//  The makers' own services mark thinking, or keep it back. A server of
//  somebody's own does as its template says. Neither the thinking level nor
//  any other setting that the template reads is sent to those, so what one
//  whole reply shows holds for the next. A run's small calls (how big is it,
//  which skills) usually come before anything is on screen, so it is mostly
//  known by then.

import type { GenerateOptions, GenerateResult, ModelInfo, ProviderType, StreamChunk } from '../../types.js';
import { beganThinking } from '../../utils/reasoning.js';

const OWN_TEMPLATE = new Set<ProviderType>(['openai-compatible', 'ollama', 'openrouter']);

/** Models whose replies open with the answer, or mark their thinking themselves. For as long as the process lives. */
const marks = new Set<string>();
const MOST = 1_000;

const keyOf = (model: ModelInfo, baseUrl: string | undefined) => JSON.stringify([model.provider, baseUrl ?? '', model.id]);

export function opensWith(model: ModelInfo, baseUrl: string | undefined): NonNullable<StreamChunk['begins']> {
  return !OWN_TEMPLATE.has(model.provider) || marks.has(keyOf(model, baseUrl)) ? 'marked' : 'unmarked';
}

/** Reads it off a reply. One that was cut short may have been cut while it was thinking, and says nothing. */
export function noteOpening(model: ModelInfo, baseUrl: string | undefined, options: Pick<GenerateOptions, 'maxTokens'>, result: GenerateResult): void {
  if (!OWN_TEMPLATE.has(model.provider) || !result.content?.trim()) return;
  const key = keyOf(model, baseUrl);
  if (beganThinking(result.content)) { marks.delete(key); return; }
  const room = options.maxTokens ?? model.maxOutputTokens;
  // Not every server says that it stopped at the limit.
  if (result.finishReason === 'length' || (room > 0 && result.usage.outputTokens >= room)) return;
  if (marks.size >= MOST) marks.clear();
  marks.add(key);
}
