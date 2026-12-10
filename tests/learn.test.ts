import { describe, expect, it } from 'vitest';
import { chroma, combineHistograms } from '../src/dsp/chroma';
import { detectKeyFromHistogram } from '../src/dsp/keyDetect';
import { findPhrases } from '../src/dsp/phrases';
import { scoreTake } from '../src/dsp/score';
import { computePitchTrack } from '../src/dsp/pitchTrack';
import { phraseMask, toneGuide } from '../src/dsp/guide';
import { generateExample } from '../src/dsp/synth';
import { midiToFreq } from '../src/dsp/music';
import type { Note } from '../src/dsp/segment';

describe('Cromagrama', () => {
  it('acordes do playback do exemplo → Dó maior', () => {
    const sr = 22050;
    const song = generateExample(sr);
    const mono = song.backing[0].map((v, i) => v + song.backing[1][i]);
    const h = chroma(mono, sr);
    expect(detectKeyFromHistogram(h).key).toEqual({ tonic: 0, mode: 'major' });
  });

  it('acordes de Lá menor (Am–Dm–E–Am) → Lá menor', () => {
    const sr = 22050;
    const chords = [[45, 57, 60, 64], [50, 57, 62, 65], [40, 56, 59, 64], [45, 57, 60, 64]];
    const x = new Float32Array(sr * 8);
    chords.forEach((c, k) => {
      for (let i = 0; i < sr * 2; i++) {
        let v = 0;
        for (const m of c) v += Math.sin((2 * Math.PI * midiToFreq(m) * i) / sr) * Math.exp(-(i % (sr / 2)) / sr);
        x[k * sr * 2 + i] = 0.1 * v;
      }
    });
    const h = chroma(x, sr);
    // reforça com uma melodia na tônica, como faz o app
    const melody = new Array(12).fill(0);
    melody[9] = 3; melody[0] = 1; melody[4] = 2;
    expect(detectKeyFromHistogram(combineHistograms([{ hist: h, weight: 0.6 }, { hist: melody, weight: 0.4 }])).key).toEqual({ tonic: 9, mode: 'minor' });
  });
});

describe('Frases', () => {
  const hop = 0.01; // 10 ms por frame
  const n = (midi: number, s: number, e: number): Note => ({ midi, start: Math.round(s / hop), end: Math.round(e / hop), sungMidi: midi });

  it('separa frases por respiração e sugere as de notas longas que se repetem', () => {
    const notes: Note[] = [
      // frase rápida (verso)
      n(60, 0, 0.15), n(62, 0.15, 0.3), n(64, 0.3, 0.45), n(62, 0.45, 0.6), n(60, 0.6, 0.75), n(62, 0.75, 0.9), n(64, 0.9, 1.3),
      // refrão (notas longas) — 2 vezes
      n(67, 2.0, 2.8), n(65, 2.8, 3.6), n(64, 3.6, 4.6),
      n(67, 5.5, 6.3), n(65, 6.3, 7.1), n(64, 7.1, 8.2),
    ];
    const ph = findPhrases(notes, hop);
    expect(ph.length).toBe(3);
    expect(ph[0].suggested).toBe(false);
    expect(ph[1].suggested).toBe(true);
    expect(ph[2].suggested).toBe(true);
    expect(ph[1].repeats).toBe(1);
    expect(ph[1].reasons).toContain('notas longas');
  });
});

describe('Pontuação da afinação', () => {
  it('acerta na nota, aceita oitava abaixo e erra um semitom acima', () => {
    const sr = 22050;
    const sing = (midi: number) => {
      const x = new Float32Array(sr * 1);
      for (let i = 0; i < x.length; i++) x[i] = 0.4 * Math.sin((2 * Math.PI * midiToFreq(midi) * i) / sr);
      return computePitchTrack(x, sr);
    };
    const target = [{ startSec: 0.1, endSec: 0.9, midi: 64, phrase: 0 }];
    expect(scoreTake(sing(64), target).overall).toBeGreaterThan(0.9);
    expect(scoreTake(sing(52), target).overall).toBeGreaterThan(0.9); // oitava abaixo
    expect(scoreTake(sing(65), target).overall).toBeLessThan(0.1);
  });

  it('silêncio onde devia cantar conta como erro', () => {
    const sr = 22050;
    const track = computePitchTrack(new Float32Array(sr), sr);
    expect(scoreTake(track, [{ startSec: 0.1, endSec: 0.9, midi: 64, phrase: 0 }]).overall).toBe(0);
  });
});

describe('Guia', () => {
  it('tom puro segue a curva deslocada e só toca nas frases ligadas', () => {
    const sr = 22050;
    const song = generateExample(sr);
    const track = computePitchTrack(song.voice, sr);
    const shift = new Float32Array(track.length).fill(4);
    const hopSec = track.hop / sr;
    // liga só o 1º segundo de voz (0,6 s a 1,6 s)
    const mask = phraseMask(track.length, [[Math.round(0.6 / hopSec), Math.round(1.6 / hopSec)]], hopSec);
    const g = toneGuide(track, shift, mask, sr, song.voice.length);
    const t = computePitchTrack(g, sr);
    const f = Math.round(0.9 / hopSec);
    expect(Math.abs(t.midi[f] - (track.midi[f] + 4))).toBeLessThan(0.15);
    // depois da frase ligada: silêncio
    let e = 0;
    for (let i = Math.round(3 * sr); i < Math.round(4 * sr); i++) e += g[i] ** 2;
    expect(e).toBe(0);
  });
});

describe('frases longas', () => {
  it('quebra uma frase longa no maior respiro curto', () => {
    // 12 notas de 1 s, respiro de 0,15 s depois da 6ª e de 0,02 s nas demais
    const hop = 0.01;
    const notes: Note[] = [];
    let t = 0;
    for (let i = 0; i < 12; i++) {
      notes.push({ start: Math.round(t / hop), end: Math.round((t + 1) / hop), midi: 60 + (i % 5), sungMidi: 60 + (i % 5) });
      t += 1 + (i === 5 ? 0.15 : 0.02);
    }
    const ph = findPhrases(notes, hop);
    expect(ph.map((p) => [p.first, p.last])).toEqual([[0, 6], [6, 12]]);
  });
});
