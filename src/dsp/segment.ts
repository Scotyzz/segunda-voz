import { runs, type PitchTrack } from './pitchTrack';

export interface Note {
  /** Frame inicial (inclusivo) e final (exclusivo) no PitchTrack. */
  start: number;
  end: number;
  /** Nota quantizada (semitom inteiro, MIDI). */
  midi: number;
  /** Mediana da altura real cantada (MIDI fracionário). */
  sungMidi: number;
}

export interface SegmentOptions {
  /** Desvio (semitons) em relação à nota atual que sugere troca de nota. */
  changeThreshold?: number;
  /** Tempo mínimo (s) que o desvio precisa durar para virar nova nota. */
  changeTime?: number;
  /** Duração mínima de uma nota (s); notas menores são unidas à vizinha. */
  minNote?: number;
  /** Trechos de transição (deslizes) mais curtos que isto (s) são unidos à nota vizinha. */
  maxTransition?: number;
}

export interface Segmentation {
  notes: Note[];
  /** Desvio global de afinação estimado (em semitons, −0.5..0.5) em relação ao Lá 440. */
  tuningOffset: number;
}

function median(values: ArrayLike<number>, from: number, to: number): number {
  const s: number[] = [];
  for (let i = from; i < to; i++) if (!Number.isNaN(values[i])) s.push(values[i]);
  if (!s.length) return NaN;
  s.sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

/** Média circular do desvio fracionário (afinação de referência do cantor). */
export function estimateTuningOffset(midi: Float32Array): number {
  let c = 0;
  let s = 0;
  for (let i = 0; i < midi.length; i++) {
    const v = midi[i];
    if (Number.isNaN(v)) continue;
    const a = 2 * Math.PI * (v - Math.round(v));
    c += Math.cos(a);
    s += Math.sin(a);
  }
  if (c === 0 && s === 0) return 0;
  return Math.atan2(s, c) / (2 * Math.PI);
}

/**
 * Segmenta a curva de pitch em notas, com histerese: a nota só muda quando o
 * pitch (levemente suavizado, ~80 ms) se afasta mais que `changeThreshold`
 * semitons da nota atual por pelo menos `changeTime`. Assim o vibrato não é
 * confundido com troca de nota.
 */
export function segmentNotes(track: PitchTrack, opts: SegmentOptions = {}): Segmentation {
  const hopSec = track.hop / track.sampleRate;
  const thr = opts.changeThreshold ?? 0.6;
  const changeFrames = Math.max(1, Math.round((opts.changeTime ?? 0.035) / hopSec));
  const minFrames = Math.max(1, Math.round((opts.minNote ?? 0.06) / hopSec));
  const transitionFrames = Math.max(minFrames, Math.round((opts.maxTransition ?? 0.13) / hopSec));
  const smoothHalf = Math.max(1, Math.round(0.04 / hopSec));
  const tuningOffset = estimateTuningOffset(track.midi);
  const notes: Note[] = [];

  for (const [s, e] of runs(track.voiced)) {
    // curva levemente suavizada e corrigida pela afinação global
    const sm = new Float32Array(e - s);
    for (let i = s; i < e; i++) {
      sm[i - s] = median(track.midi, Math.max(s, i - smoothHalf), Math.min(e, i + smoothHalf + 1)) - tuningOffset;
    }

    const segs: Array<{ start: number; end: number }> = [];
    let segStart = s;
    let current = Math.round(median(sm, 0, Math.min(sm.length, changeFrames * 2)));
    let pending = 0;
    for (let i = s; i < e; i++) {
      if (Math.abs(sm[i - s] - current) > thr) {
        pending++;
        if (pending >= changeFrames) {
          const boundary = i - pending + 1;
          if (boundary > segStart) segs.push({ start: segStart, end: boundary });
          segStart = boundary;
          current = Math.round(median(sm, boundary - s, i - s + 1));
          pending = 0;
        }
      } else {
        pending = 0;
      }
    }
    segs.push({ start: segStart, end: e });

    // une segmentos curtos ao vizinho de altura mais próxima
    const pitchOf = (seg: { start: number; end: number }) => median(sm, seg.start - s, seg.end - s);
    let changed = true;
    while (changed && segs.length > 1) {
      changed = false;
      for (let k = 0; k < segs.length; k++) {
        const len = segs[k].end - segs[k].start;
        if (len >= transitionFrames) continue;
        const p = pitchOf(segs[k]);
        const pp = k > 0 ? pitchOf(segs[k - 1]) : NaN;
        const pn = k + 1 < segs.length ? pitchOf(segs[k + 1]) : NaN;
        // Trecho curto de transição: deslize no início/fim da frase ou passagem
        // entre duas notas (altura intermediária). Não é uma nota de verdade.
        const isTransition =
          (k === 0 && Math.abs(p - pn) <= 2.5) ||
          (k === segs.length - 1 && Math.abs(p - pp) <= 2.5) ||
          (p - pp) * (pn - p) > 0;
        if (len >= minFrames && !isTransition) continue;
        const prev = k > 0 ? Math.abs(pp - p) : Infinity;
        const next = k + 1 < segs.length ? Math.abs(pn - p) : Infinity;
        if (prev <= next) segs[k - 1].end = segs[k].end;
        else segs[k + 1].start = segs[k].start;
        segs.splice(k, 1);
        changed = true;
        break;
      }
    }

    for (const seg of segs) {
      const sung = median(track.midi, seg.start, seg.end);
      const q = Math.round(sung - tuningOffset);
      const last = notes[notes.length - 1];
      if (last && last.end === seg.start && last.midi === q) {
        last.end = seg.end;
        last.sungMidi = median(track.midi, last.start, last.end);
      } else {
        notes.push({ start: seg.start, end: seg.end, midi: q, sungMidi: sung });
      }
    }
  }
  return { notes, tuningOffset };
}
