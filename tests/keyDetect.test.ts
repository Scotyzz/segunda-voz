import { describe, expect, it } from 'vitest';
import { detectKey, type WeightedNote } from '../src/dsp/keyDetect';
import { analyze } from '../src/dsp/harmonizer';
import { generateExample } from '../src/dsp/synth';

const notes = (pairs: Array<[number, number]>): WeightedNote[] => pairs.map(([midi, weight]) => ({ midi, weight }));

describe('Detecção de tom (Krumhansl-Schmuckler)', () => {
  it('melodia em Dó maior', () => {
    const r = detectKey(notes([[60, 1], [62, 0.5], [64, 1], [65, 0.5], [67, 2], [69, 0.5], [67, 1], [65, 0.5], [64, 1], [62, 0.5], [60, 2]]));
    expect(r.key).toEqual({ tonic: 0, mode: 'major' });
  });

  it('melodia em Lá menor', () => {
    const r = detectKey(notes([[57, 2], [60, 1], [64, 1.5], [62, 0.5], [60, 0.5], [59, 0.5], [57, 2], [64, 1], [65, 0.5], [64, 1], [57, 1.5]]));
    expect(r.key).toEqual({ tonic: 9, mode: 'minor' });
  });

  it('é invariante à transposição (todas as 12 tônicas, maior e menor)', () => {
    const major: Array<[number, number]> = [[0, 2], [2, 1], [4, 1.5], [5, 0.5], [7, 2], [9, 0.5], [11, 0.5]];
    const minor: Array<[number, number]> = [[0, 2], [2, 0.5], [3, 1.5], [5, 0.5], [7, 2], [8, 0.5], [10, 0.5]];
    for (let t = 0; t < 12; t++) {
      expect(detectKey(notes(major.map(([pc, w]) => [60 + pc + t, w]))).key).toEqual({ tonic: t, mode: 'major' });
      expect(detectKey(notes(minor.map(([pc, w]) => [60 + pc + t, w]))).key).toEqual({ tonic: t, mode: 'minor' });
    }
  });

  it('detecta Dó maior a partir do áudio do exemplo sintético', () => {
    const sr = 22050;
    const song = generateExample(sr);
    const a = analyze(song.voice, sr);
    expect(a.keyGuess?.key).toEqual({ tonic: 0, mode: 'major' });
  });
});
