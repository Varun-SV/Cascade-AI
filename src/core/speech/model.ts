// ─────────────────────────────────────────────
//  Cascade AI — the speech-to-text model
// ─────────────────────────────────────────────
//
//  Moondream's Parakeet Ultra, a fine-tune of NVIDIA's Parakeet TDT 0.6B v3
//  (25 European languages, punctuation and capitals included), as the 4-bit ONNX
//  build made for WebGPU. Licence: CC BY 4.0, all the way up the chain.
//
//  Everything here is pinned: the revision, and each file's size and SHA-256. The
//  files come from Hugging Face, so a changed or damaged one must never be run.

export interface SpeechModelFile {
  /** Path in the model repository. */
  path: string;
  bytes: number;
  sha256: string;
}

const REPO = 'ryusei-46/parakeet-ultra-ONNX-WebGPU';
const REVISION = '9c2bb9be4df050e495f0765470fff9335d8a3bd0';

export const SPEECH_MODEL = {
  id: `parakeet-ultra-int4@${REVISION.slice(0, 8)}`,
  name: 'Parakeet Ultra',
  baseUrl: `https://huggingface.co/${REPO}/resolve/${REVISION}/`,
  files: {
    vocab: { path: 'vocab.txt', bytes: 93_939, sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d' },
    encoder: { path: 'int4/encoder.onnx', bytes: 536_722, sha256: '615f30ba21e8538d7e11c79cc50a74d3fd82e0b8f7d0ec6a82b99eac40146f0f' },
    encoderData: { path: 'int4/encoder.onnx.data', bytes: 423_788_544, sha256: '2fe6a35175b089bedfd38ad365151a5adea9c56e66684b07d31eb37b9d6bd075' },
    decoder: { path: 'fp32/decoder_joint.onnx', bytes: 72_525_795, sha256: '5da4fbc9bc283e0a98fe23b2b5129bd723785b215408ee7151de13dfcb7eb4bc' },
  } satisfies Record<string, SpeechModelFile>,
  /** The name the encoder's graph refers to its weights by. */
  encoderDataName: 'encoder.onnx.data',
} as const;

export type SpeechModelFileKey = keyof typeof SPEECH_MODEL.files;

export const SPEECH_MODEL_BYTES = Object.values(SPEECH_MODEL.files).reduce((sum, f) => sum + f.bytes, 0);

/** The languages the model understands. It works out which one is spoken by itself. */
export const SPEECH_LANGUAGES = [
  'Bulgarian', 'Croatian', 'Czech', 'Danish', 'Dutch', 'English', 'Estonian', 'Finnish', 'French', 'German', 'Greek',
  'Hungarian', 'Italian', 'Latvian', 'Lithuanian', 'Maltese', 'Polish', 'Portuguese', 'Romanian', 'Russian', 'Slovak',
  'Slovenian', 'Spanish', 'Swedish', 'Ukrainian',
] as const;
