import { describe, expect, it } from 'vitest';
import { MEL_BINS, melFeatures } from './features.js';

/**
 * [band, frame, value] from NVIDIA NeMo's own preprocessor (its ONNX export, nemo128.onnx)
 * for the signal below. The model was trained on that, so these must not drift.
 */
const NEMO: Array<[number, number, number]> = [[0,0,7.851],[0,1,4.415],[0,37,-0.245],[0,75,-0.267],[0,120,-0.269],[0,149,4.648],[3,0,6.353],[3,1,4.71],[3,37,-0.296],[3,75,-0.306],[3,120,-0.307],[3,149,3.004],[17,0,1.654],[17,1,0.429],[17,37,-0.109],[17,75,-0.432],[17,120,-0.437],[17,149,0.99],[40,0,0.587],[40,1,-0.304],[40,37,1.188],[40,75,-0.293],[40,120,-0.466],[40,149,0.817],[64,0,0.643],[64,1,-0.321],[64,37,-0.561],[64,75,1.022],[64,120,-0.503],[64,149,0.869],[90,0,12.102],[90,1,0.393],[90,37,-0.094],[90,75,-0.093],[90,120,-0.093],[90,149,1.03],[111,0,10.144],[111,1,3.74],[111,37,-0.132],[111,75,-0.131],[111,120,-0.131],[111,149,5.437],[127,0,10.708],[127,1,3.428],[127,37,-0.127],[127,75,-0.127],[127,120,-0.127],[127,149,4.496]];

/** A rising tone that swells and fades, over a steady high one: 1.5 seconds. */
function signal(): Float32Array {
  const x = new Float32Array(24_000);
  for (let i = 0; i < x.length; i++) {
    const t = i / 16_000;
    x[i] = 0.3 * Math.sin(2 * Math.PI * (150 + 900 * t) * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t))
      + 0.05 * Math.sin(2 * Math.PI * 3100 * t);
  }
  return x;
}

describe('melFeatures', () => {
  it('gives what NeMo gives', () => {
    const mel = melFeatures(signal());
    expect(mel.frames).toBe(150);
    expect(mel.data).toHaveLength(MEL_BINS * 150);
    for (const [band, frame, value] of NEMO) {
      expect(Math.abs(mel.data[band * mel.frames + frame]! - value), `band ${band}, frame ${frame}`).toBeLessThan(0.01);
    }
  });

  it('gives finite numbers for silence and for a scrap of sound', () => {
    for (const samples of [new Float32Array(16_000), new Float32Array(10).fill(0.1)]) {
      expect(melFeatures(samples).data.every(Number.isFinite)).toBe(true);
    }
  });
});
