import { describe, expect, it } from 'vitest';
import { Yin } from '../src/dsp/yin';
import { computePitchTrack } from '../src/dsp/pitchTrack';
import { midiToFreq } from '../src/dsp/music';
import { cents, harmonic, sine } from './helpers';

describe('YIN — senoides sintéticas', () => {
  for (const sr of [44100, 48000]) {
    for (const f of [82.41, 110, 196, 220, 261.63, 440, 659.25, 880]) {
      it(`detecta ${f} Hz em ${sr} Hz com erro < 5 cents`, () => {
        const yin = new Yin({ sampleRate: sr });
        const x = sine(f, sr, 0.2);
        const est = yin.detect(x, 1000);
        expect(est.voiced).toBe(true);
        expect(Math.abs(cents(est.freq, f))).toBeLessThan(5);
      });
    }
  }

  it('detecta a fundamental de um sinal rico em harmônicos (sem erro de oitava)', () => {
    const sr = 44100;
    for (const f of [98, 147, 233, 350]) {
      const est = new Yin({ sampleRate: sr }).detect(harmonic(f, sr, 0.2), 500);
      expect(est.voiced).toBe(true);
      expect(Math.abs(cents(est.freq, f))).toBeLessThan(5);
    }
  });

  it('marca silêncio e ruído como sem voz', () => {
    const sr = 44100;
    const yin = new Yin({ sampleRate: sr });
    expect(yin.detect(new Float32Array(4096)).voiced).toBe(false);
    let s = 1;
    const noise = new Float32Array(4096).map(() => {
      s = (s * 16807) % 2147483647;
      return s / 2147483647 - 0.5;
    });
    expect(yin.detect(noise).voiced).toBe(false);
  });

  it('acompanha uma escala e marca o silêncio entre notas', () => {
    const sr = 44100;
    const notes = [60, 62, 64, 65, 67];
    const parts: Float32Array[] = [];
    for (const m of notes) {
      parts.push(sine(midiToFreq(m), sr, 0.3));
      parts.push(new Float32Array(Math.round(sr * 0.1)));
    }
    const x = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
    let off = 0;
    for (const p of parts) {
      x.set(p, off);
      off += p.length;
    }
    const track = computePitchTrack(x, sr);
    // frame no meio de cada nota
    notes.forEach((m, k) => {
      const center = Math.round((k * 0.4 + 0.15) * sr / track.hop);
      expect(track.voiced[center]).toBe(1);
      expect(Math.abs(track.midi[center] - m)).toBeLessThan(0.05);
    });
    // meio do silêncio entre a 1ª e a 2ª nota
    expect(track.voiced[Math.round(0.35 * sr / track.hop)]).toBe(0);
  });
});
