import { describe, expect, it } from 'vitest';
import { harmonizeMidi, harmonyShift, isInScale, type Key } from '../src/dsp/music';

const C_MAJOR: Key = { tonic: 0, mode: 'major' };
const A_MINOR: Key = { tonic: 9, mode: 'minor' };
// Dó4..Si4
const C4 = 60, D4 = 62, E4 = 64, F4 = 65, G4 = 67, A4 = 69, B4 = 71;

describe('Harmonia diatônica em Dó maior', () => {
  it('terça acima: 3 ou 4 semitons conforme o grau', () => {
    const scale = [C4, D4, E4, F4, G4, A4, B4];
    const expected = [E4, F4, G4, A4, B4, 72, 74]; // Mi Fá Sol Lá Si Dó5 Ré5
    expect(scale.map((m) => harmonizeMidi(m, C_MAJOR, 'third-up'))).toEqual(expected);
    expect(scale.map((m) => harmonyShift(m, C_MAJOR, 'third-up'))).toEqual([4, 3, 3, 4, 4, 3, 3]);
  });

  it('terça abaixo', () => {
    expect([C4, D4, E4, F4, G4, A4, B4].map((m) => harmonizeMidi(m, C_MAJOR, 'third-down')))
      .toEqual([57, 59, C4, D4, E4, F4, G4]); // Lá3 Si3 Dó Ré Mi Fá Sol
  });

  it('sexta abaixo', () => {
    expect([C4, E4, G4, B4].map((m) => harmonizeMidi(m, C_MAJOR, 'sixth-down')))
      .toEqual([52, 55, 59, 62]); // Mi3 Sol3 Si3 Ré4
    expect([C4, E4].map((m) => harmonyShift(m, C_MAJOR, 'sixth-down'))).toEqual([-8, -9]);
  });

  it('quinta acima (Si → Fá é quinta diminuta, diatônica)', () => {
    expect([C4, D4, B4].map((m) => harmonizeMidi(m, C_MAJOR, 'fifth-up'))).toEqual([G4, A4, 77]);
  });

  it('oitava abaixo é sempre −12', () => {
    for (let m = 55; m < 80; m++) expect(harmonyShift(m, C_MAJOR, 'octave-down')).toBe(-12);
  });

  it('funciona em qualquer oitava', () => {
    expect(harmonizeMidi(48, C_MAJOR, 'third-up')).toBe(52);
    expect(harmonizeMidi(83, C_MAJOR, 'third-up')).toBe(86);
  });

  it('nota fora da escala usa o intervalo cromático que cai na escala', () => {
    // Fá♯ + terça: Lá (3) está na escala, Lá♯ (4) não
    expect(harmonyShift(66, C_MAJOR, 'third-up')).toBe(3);
    // Mi♭ + terça: Sol (4) está na escala, Fá♯ (3) não
    expect(harmonyShift(63, C_MAJOR, 'third-up')).toBe(4);
    for (const m of [61, 63, 66, 68, 70]) {
      expect(isInScale(harmonizeMidi(m, C_MAJOR, 'third-up'), C_MAJOR)).toBe(true);
      expect([3, 4]).toContain(harmonyShift(m, C_MAJOR, 'third-up'));
    }
  });
});

describe('Harmonia diatônica em Lá menor', () => {
  const scale = [57, 59, 60, 62, 64, 65, 67]; // Lá3 Si3 Dó4 Ré4 Mi4 Fá4 Sol4

  it('terça acima', () => {
    expect(scale.map((m) => harmonizeMidi(m, A_MINOR, 'third-up'))).toEqual([60, 62, 64, 65, 67, 69, 71]);
    expect(scale.map((m) => harmonyShift(m, A_MINOR, 'third-up'))).toEqual([3, 3, 4, 3, 3, 4, 4]);
  });

  it('terça abaixo', () => {
    expect(scale.map((m) => harmonizeMidi(m, A_MINOR, 'third-down'))).toEqual([53, 55, 57, 59, 60, 62, 64]);
  });

  it('sexta abaixo e quinta acima', () => {
    expect(harmonizeMidi(69, A_MINOR, 'sixth-down')).toBe(60); // Lá4 → Dó4
    expect(harmonizeMidi(64, A_MINOR, 'sixth-down')).toBe(55); // Mi4 → Sol3
    expect(harmonizeMidi(57, A_MINOR, 'fifth-up')).toBe(64); // Lá → Mi
    expect(harmonizeMidi(59, A_MINOR, 'fifth-up')).toBe(65); // Si → Fá (diminuta)
  });

  it('Sol♯ (sensível da menor harmônica) é tratado como cromático', () => {
    const s = harmonyShift(68, A_MINOR, 'third-up'); // Sol♯ → Si (3)
    expect(s).toBe(3);
  });
});
