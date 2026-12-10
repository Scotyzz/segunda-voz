import { describe, expect, it } from 'vitest';
import { Yin } from '../src/dsp/yin';
import { computePitchTrack } from '../src/dsp/pitchTrack';
import { psola } from '../src/dsp/psola';
import { analyze, renderHarmony } from '../src/dsp/harmonizer';
import { generateExample } from '../src/dsp/synth';
import { limit, normalize, peak } from '../src/dsp/mix';
import { encodeWav } from '../src/dsp/wav';
import { cents, harmonic } from './helpers';

function shiftWithPsola(x: Float32Array, sr: number, semitones: number) {
  const track = computePitchTrack(x, sr);
  const periods = new Float32Array(track.length);
  const ratios = new Float32Array(track.length).fill(Math.pow(2, semitones / 12));
  for (let f = 0; f < track.length; f++) periods[f] = track.voiced[f] ? sr / track.rawFreq[f] : 0;
  return psola({ samples: x, sampleRate: sr, periods, ratios, hop: track.hop });
}

describe('TD-PSOLA', () => {
  const sr = 44100;
  for (const [f, st] of [[200, 4], [200, 3], [220, -3], [180, -9], [150, 7], [300, -12]] as const) {
    it(`desloca ${f} Hz em ${st} semitons`, () => {
      const y = shiftWithPsola(harmonic(f, sr, 0.6), sr, st);
      const est = new Yin({ sampleRate: sr }).detect(y, Math.round(0.25 * sr));
      expect(est.voiced).toBe(true);
      expect(Math.abs(cents(est.freq, f * Math.pow(2, st / 12)))).toBeLessThan(15);
    });
  }

  it('razão 1 reconstrói o sinal quase sem alteração', () => {
    const x = harmonic(210, sr, 0.5);
    const y = shiftWithPsola(x, sr, 0);
    let err = 0;
    let ref = 0;
    for (let i = 4000; i < x.length - 4000; i++) {
      err += (x[i] - y[i]) ** 2;
      ref += x[i] ** 2;
    }
    expect(err / ref).toBeLessThan(0.02);
  });

  it('mantém a duração', () => {
    const x = harmonic(200, sr, 0.4);
    expect(shiftWithPsola(x, sr, 4).length).toBe(x.length);
  });
});

describe('Pipeline completo com o exemplo sintético', () => {
  const sr = 22050;
  const song = generateExample(sr);
  const analysis = analyze(song.voice, sr);

  it('segmenta as 13 notas da melodia', () => {
    expect(analysis.notes.map((n) => n.midi)).toEqual([60, 62, 64, 65, 67, 67, 69, 67, 65, 64, 62, 64, 60]);
  });

  it('gera a terça acima com as alturas certas', () => {
    const h = renderHarmony(song.voice, sr, analysis, { tonic: 0, mode: 'major' }, 'third-up');
    expect(h.notes.map((n) => n.midi)).toEqual([64, 65, 67, 69, 71, 71, 72, 71, 69, 67, 65, 67, 64]);
    // mede o pitch real do áudio gerado no meio de cada nota
    const track = computePitchTrack(h.audio, sr);
    let checked = 0;
    for (const n of h.notes) {
      const mid = Math.round((n.start + n.end) / 2);
      if (!track.voiced[mid]) continue;
      // tolerância de 60 cents: o vibrato do exemplo é preservado (±28 cents)
      expect(Math.abs(track.midi[mid] - n.midi)).toBeLessThan(0.6);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(11);
  });
});

describe('Mixagem e WAV', () => {
  it('limitador mantém picos abaixo de −1 dBFS', () => {
    const x = new Float32Array(10000).map((_, i) => 2 * Math.sin(i / 10));
    limit([x], 44100);
    expect(peak([x])).toBeLessThanOrEqual(Math.pow(10, -1 / 20) + 1e-6);
  });

  it('normalize não gera clipping', () => {
    const a = new Float32Array(20000).map((_, i) => 0.01 * Math.sin(i / 7));
    normalize([a], 44100);
    expect(peak([a])).toBeLessThanOrEqual(Math.pow(10, -1 / 20) + 1e-6);
    expect(peak([a])).toBeGreaterThan(0.1);
  });

  it('WAV tem cabeçalho e tamanho corretos', () => {
    const buf = encodeWav([new Float32Array(100), new Float32Array(100)], 48000);
    expect(buf.byteLength).toBe(44 + 400);
    const v = new DataView(buf);
    expect(String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3))).toBe('RIFF');
    expect(v.getUint32(24, true)).toBe(48000);
    expect(v.getUint16(22, true)).toBe(2);
  });
});

describe('Preservação de formantes', () => {
  /** Centroide espectral (Hz) de um trecho, via DFT direta com janela de Hann. */
  function centroid(x: Float32Array, sr: number, start: number, n = 2048): number {
    let num = 0;
    let den = 0;
    for (let k = 1; k < n / 2; k++) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < n; i++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
        const a = (2 * Math.PI * k * i) / n;
        re += w * x[start + i] * Math.cos(a);
        im -= w * x[start + i] * Math.sin(a);
      }
      const mag = Math.hypot(re, im);
      num += mag * (k * sr) / n;
      den += mag;
    }
    return num / den;
  }

  it('PSOLA mantém o envelope espectral (ao contrário de reamostrar)', () => {
    const sr = 22050;
    const song = generateExample(sr);
    const analysis = analyze(song.voice, sr);
    const h = renderHarmony(song.voice, sr, analysis, { tonic: 0, mode: 'major' }, 'third-up');
    const note = analysis.notes[0]; // Dó → Mi: +4 semitons
    const start = Math.round(((note.start + note.end) / 2) * analysis.track.hop) - 1024;
    const original = centroid(song.voice, sr, start);
    const shifted = centroid(h.audio, sr, start);
    // referência ideal: a mesma vogal sintetizada nativamente em Mi4 (3ª nota do exemplo)
    const e4 = analysis.notes[2];
    const nativeE4 = centroid(song.voice, sr, Math.round(((e4.start + e4.end) / 2) * analysis.track.hop) - 1024);
    const resampled = original * Math.pow(2, 4 / 12); // reamostrar sobe todo o espectro (+26%)
    expect(Math.abs(shifted / nativeE4 - 1)).toBeLessThan(0.08);
    expect(Math.abs(shifted - nativeE4)).toBeLessThan(Math.abs(resampled - nativeE4) / 2);
  });
});

describe('Mixagem — regressão do WAV vazio', () => {
  it('faixa com volume 0 gera silêncio do tamanho certo, não um arquivo vazio', async () => {
    const { mixTracks } = await import('../src/dsp/mix');
    const [L, R] = mixTracks([{ channels: [new Float32Array(1000).fill(0.5)], gain: 0 }]);
    expect(L.length).toBe(1000);
    expect(R.length).toBe(1000);
    expect(L.every((v) => v === 0)).toBe(true);
  });
});
