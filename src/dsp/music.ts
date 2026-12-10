export type Mode = 'major' | 'minor';

export interface Key {
  /** Classe de altura da tônica: 0 = Dó, 1 = Dó♯ … 11 = Si. */
  tonic: number;
  mode: Mode;
}

export const NOTE_NAMES = ['Dó', 'Dó♯', 'Ré', 'Mi♭', 'Mi', 'Fá', 'Fá♯', 'Sol', 'Lá♭', 'Lá', 'Si♭', 'Si'];

/** Intervalos (semitons a partir da tônica) das escalas maior e menor natural. */
export const SCALES: Record<Mode, readonly number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
};

export type HarmonyType = 'third-up' | 'third-down' | 'sixth-down' | 'fifth-up' | 'octave-down';

export interface HarmonyDef {
  label: string;
  /** Deslocamento em graus da escala (terça = 2 graus, quinta = 4 graus…). */
  degrees: number;
  /** Tamanhos cromáticos possíveis (semitons), usados para notas fora da escala. */
  chromatic: readonly number[];
}

export const HARMONIES: Record<HarmonyType, HarmonyDef> = {
  'third-up': { label: 'Terça acima', degrees: 2, chromatic: [3, 4] },
  'third-down': { label: 'Terça abaixo', degrees: -2, chromatic: [-3, -4] },
  'sixth-down': { label: 'Sexta abaixo', degrees: -5, chromatic: [-8, -9] },
  'fifth-up': { label: 'Quinta acima', degrees: 4, chromatic: [7, 6, 8] },
  'octave-down': { label: 'Oitava abaixo', degrees: -7, chromatic: [-12] },
};

export const HARMONY_ORDER: HarmonyType[] = ['third-up', 'third-down', 'sixth-down', 'fifth-up', 'octave-down'];

const mod = (a: number, n: number) => ((a % n) + n) % n;

export function keyName(key: Key): string {
  return `${NOTE_NAMES[key.tonic]} ${key.mode === 'major' ? 'maior' : 'menor'}`;
}

export function midiToName(midi: number): string {
  const m = Math.round(midi);
  return `${NOTE_NAMES[mod(m, 12)]}${Math.floor(m / 12) - 1}`;
}

export const freqToMidi = (f: number) => 69 + 12 * Math.log2(f / 440);
export const midiToFreq = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

/** Índice do grau (0..6) da nota na escala, ou -1 se a nota está fora da escala. */
export function scaleDegree(midi: number, key: Key): number {
  return SCALES[key.mode].indexOf(mod(Math.round(midi) - key.tonic, 12));
}

export function isInScale(midi: number, key: Key): boolean {
  return scaleDegree(midi, key) >= 0;
}

/** Deslocamento diatônico (semitons) de uma nota que pertence à escala. */
function diatonicShift(midi: number, key: Key, degrees: number): number {
  const scale = SCALES[key.mode];
  const rel = mod(midi - key.tonic, 12);
  const idx = scale.indexOf(rel);
  const base = midi - rel; // tônica na mesma oitava
  const target = idx + degrees;
  const octave = Math.floor(target / 7);
  return base + scale[mod(target, 7)] + 12 * octave - midi;
}

/**
 * Quantos semitons a segunda voz deve ser deslocada em relação à nota `midi`.
 *
 * - Nota da escala: anda `degrees` graus dentro da escala (numa terça o resultado
 *   é 3 ou 4 semitons, dependendo do grau).
 * - Nota fora da escala: escolhe, entre os tamanhos cromáticos do intervalo, o que
 *   cai numa nota da escala; empate é decidido pelo mais próximo do deslocamento
 *   usado pelas notas vizinhas (o "intervalo cromático mais próximo").
 */
export function harmonyShift(midi: number, key: Key, type: HarmonyType): number {
  const m = Math.round(midi);
  const def = HARMONIES[type];
  if (isInScale(m, key)) return diatonicShift(m, key, def.degrees);

  const neighbors: number[] = [];
  for (const n of [m - 1, m + 1]) if (isInScale(n, key)) neighbors.push(diatonicShift(n, key, def.degrees));
  const ref = neighbors.length ? neighbors.reduce((a, b) => a + b, 0) / neighbors.length : def.chromatic[0];

  let best = def.chromatic[0];
  let bestScore = Infinity;
  for (const c of def.chromatic) {
    const score = (isInScale(m + c, key) ? 0 : 100) + Math.abs(c - ref);
    if (score < bestScore - 1e-9) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

export function harmonizeMidi(midi: number, key: Key, type: HarmonyType): number {
  return Math.round(midi) + harmonyShift(midi, key, type);
}
