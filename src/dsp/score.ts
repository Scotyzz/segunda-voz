import type { PitchTrack } from './pitchTrack';

export interface TargetNote {
  /** Segundos (no tempo da música). */
  startSec: number;
  endSec: number;
  /** Altura alvo em MIDI fracionário (já com a afinação de referência da música). */
  midi: number;
  phrase: number;
}

export interface TakeScore {
  /** 0..1, ou null se não havia nada para cantar. */
  overall: number | null;
  perPhrase: Map<number, { hit: number; total: number }>;
}

/**
 * Compara a afinação cantada com a linha da segunda voz: um frame conta como
 * acerto quando está a até `tolerance` semitons do alvo. Oitavas são
 * equivalentes (uma voz masculina pode fazer a segunda voz de uma cantora uma
 * oitava abaixo). Frames sem voz dentro de uma nota contam como erro.
 */
export function scoreTake(track: PitchTrack, targets: TargetNote[], tolerance = 0.5): TakeScore {
  const hopSec = track.hop / track.sampleRate;
  const perPhrase = new Map<number, { hit: number; total: number }>();
  let hit = 0;
  let total = 0;
  for (const t of targets) {
    const f0 = Math.max(0, Math.ceil(t.startSec / hopSec));
    const f1 = Math.min(track.length, Math.floor(t.endSec / hopSec));
    const acc = perPhrase.get(t.phrase) ?? { hit: 0, total: 0 };
    // ignora as bordas da nota (ataque e transição): 60 ms de cada lado
    const margin = Math.round(0.06 / hopSec);
    for (let f = f0 + margin; f < f1 - margin; f++) {
      acc.total++;
      total++;
      const m = track.midi[f];
      if (!track.voiced[f] || Number.isNaN(m)) continue;
      let d = m - t.midi;
      d -= 12 * Math.round(d / 12);
      if (Math.abs(d) <= tolerance) {
        acc.hit++;
        hit++;
      }
    }
    perPhrase.set(t.phrase, acc);
  }
  return { overall: total ? hit / total : null, perPhrase };
}
