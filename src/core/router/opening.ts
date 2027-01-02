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
//  somebody's own does as its template says, and a gateway as the one it has
//  picked for this request. An earlier reply is no promise for the next one,
//  and what was sent cannot be taken back: each has to show it by itself.

import type { ModelInfo, ProviderType, StreamChunk } from '../../types.js';

const NO_PROMISE = new Set<ProviderType>(['openai-compatible', 'ollama', 'openrouter', 'huggingface']);

export function opensWith(model: Pick<ModelInfo, 'provider'>): NonNullable<StreamChunk['begins']> {
  return NO_PROMISE.has(model.provider) ? 'unmarked' : 'marked';
}
