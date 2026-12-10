import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PlayerHandle } from './audio/engine';
import { engine, getDsp, channelsOf, fmtTime, sepText, readLatencyAdjust, LATENCY_KEY } from './shared';
import type { Analysis } from './dsp/harmonizer';
import { buildShiftCurve, harmonyNotes } from './dsp/harmonizer';
import { HARMONIES, HARMONY_ORDER, NOTE_NAMES, freqToMidi, keyName, type HarmonyType, type Key } from './dsp/music';
import { detectKeyFromHistogram, pitchClassHistogram } from './dsp/keyDetect';
import { combineHistograms } from './dsp/chroma';
import { findPhrases, type Phrase } from './dsp/phrases';
import { applyMask, phraseMask, toneGuide } from './dsp/guide';
import { scoreTake, type TakeScore, type TargetNote } from './dsp/score';
import { mixTracks, normalize, peak } from './dsp/mix';
import { encodeWav } from './dsp/wav';
import { generateExample } from './dsp/synth';
import { Yin } from './dsp/yin';
import { MDX_SAMPLE_RATE } from './dsp/separate';
import type { PitchTrack } from './dsp/pitchTrack';
import type { Note } from './dsp/segment';
import { separateVocals, type SeparateHandle } from './worker/separatorClient';
import { PianoRoll } from './components/PianoRoll';

const SR = MDX_SAMPLE_RATE; // todo o modo trabalha a 44,1 kHz (taxa do modelo)

type Stems = {
  inst: Float32Array[];
  voc: Float32Array[];
  length: number;
  origin: 'ia' | 'exemplo';
};
type Take = { samples: Float32Array; track: PitchTrack; score: TakeScore; points: Array<{ t: number; midi: number }> };
type Vol = { inst: number; lead: number; guide: number; me: number };

const mono = (ch: Float32Array[]) => {
  if (ch.length < 2) return ch[0].slice();
  const out = new Float32Array(ch[0].length);
  for (let i = 0; i < out.length; i++) out[i] = 0.5 * (ch[0][i] + ch[1][i]);
  return out;
};

/** Nomes das notas de uma frase, sem repetir notas iguais seguidas. */
function noteNames(notes: Note[]): string {
  const out: string[] = [];
  let prev = NaN;
  for (const n of notes) {
    if (n.midi === prev) continue;
    out.push(NOTE_NAMES[((n.midi % 12) + 12) % 12]);
    prev = n.midi;
  }
  return out.join(' – ');
}

export default function LearnMode({ active }: { active: boolean }) {
  const dsp = getDsp();
  const [song, setSong] = useState<{ name: string; buffer: AudioBuffer } | null>(null);
  const [trim, setTrim] = useState<[number, number]>([0, 0]);
  const [stems, setStems] = useState<Stems | null>(null);
  const [lead, setLead] = useState<Analysis | null>(null);
  const [key, setKey] = useState<Key>({ tonic: 0, mode: 'major' });
  const [keyInfo, setKeyInfo] = useState<string | null>(null);
  const [harmonyType, setHarmonyType] = useState<HarmonyType>('third-up');
  const [phrases, setPhrases] = useState<Phrase[]>([]);
  const [enabled, setEnabled] = useState<boolean[]>([]);
  const [progress, setProgress] = useState<{ text: string; value: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [guideKind, setGuideKind] = useState<'voz' | 'tom'>('voz');
  const [voiceGuide, setVoiceGuide] = useState<{ audio: Float32Array; sig: string } | null>(null);
  const [vol, setVol] = useState<Vol>({ inst: 1, lead: 0.7, guide: 0.9, me: 1 });
  const [playing, setPlaying] = useState<null | 'all' | number>(null);
  const [recording, setRecording] = useState(false);
  const [take, setTake] = useState<Take | null>(null);
  const [latencyAdjust, setLatencyAdjust] = useState(readLatencyAdjust);
  const player = useRef<PlayerHandle | null>(null);
  const playerTracks = useRef<Array<keyof Vol>>([]);
  const sepHandle = useRef<SeparateHandle | null>(null);
  const live = useRef<Array<{ t: number; midi: number }>>([]);
  const recPos = useRef(0);
  const stopping = useRef(false);

  const busy = progress !== null || recording;
  const secure = typeof window !== 'undefined' && window.isSecureContext;

  useEffect(() => {
    try {
      localStorage.setItem(LATENCY_KEY, String(latencyAdjust));
    } catch {
      /* sem armazenamento */
    }
  }, [latencyAdjust]);

  const stopPlayer = useCallback(() => {
    player.current?.stop();
    player.current = null;
    setPlaying(null);
  }, []);

  useEffect(() => {
    if (!active) stopPlayer();
  }, [active, stopPlayer]);

  const fail = (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === 'cancelado') return;
    if (/Permission|NotAllowed/i.test(msg)) setError('Permissão do microfone negada. Libere o microfone nas configurações do navegador.');
    else setError(msg);
  };

  // ---------------- 1. música ----------------
  const resetAnalysis = () => {
    setStems(null);
    setLead(null);
    setPhrases([]);
    setEnabled([]);
    setVoiceGuide(null);
    setTake(null);
    setKeyInfo(null);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    stopPlayer();
    try {
      const buffer = await engine.decodeFile(file);
      setSong({ name: file.name.replace(/\.[a-z0-9]+$/i, ''), buffer });
      setTrim([0, buffer.duration]);
      resetAnalysis();
    } catch (e) {
      console.error(e);
      setError('Não consegui abrir esse arquivo de áudio. Use MP3, WAV ou M4A.');
    }
  };

  const applyTrim = () => {
    if (!song) return;
    const sr = song.buffer.sampleRate;
    const s0 = Math.floor(trim[0] * sr);
    const s1 = Math.min(song.buffer.length, Math.ceil(trim[1] * sr));
    const buffer = engine.bufferFrom(channelsOf(song.buffer).map((c) => c.slice(s0, s1)), sr);
    setSong({ ...song, buffer });
    setTrim([0, buffer.duration]);
    resetAnalysis();
  };

  // ---------------- 2. análise ----------------
  /** Depois de ter voz e instrumental separados: melodia, tom e frases. */
  const analyzeStems = async (st: Stems) => {
    setProgress({ text: 'Descobrindo a melodia do cantor…', value: 0 });
    const a = await dsp.analyze(mono(st.voc), SR, (_s, v) => setProgress({ text: 'Descobrindo a melodia do cantor…', value: v }), 'lead');
    if (!a.notes.length) throw new Error('Não encontrei a melodia do cantor nesse trecho. Tente outro trecho da música.');
    setProgress({ text: 'Analisando os acordes…', value: 0 });
    const chromaHist = await dsp.chroma(mono(st.inst), SR, (_s, v) => setProgress({ text: 'Analisando os acordes…', value: v }));
    const hopSec = a.track.hop / SR;
    const melodyHist = pitchClassHistogram(a.notes.map((n) => ({ midi: n.midi, weight: (n.end - n.start) * hopSec })));
    const kd = detectKeyFromHistogram(combineHistograms([{ hist: chromaHist, weight: 0.6 }, { hist: melodyHist, weight: 0.4 }]));
    const confidence = kd.margin > 0.08 ? 'alta' : kd.margin > 0.03 ? 'média' : 'baixa';
    setKey(kd.key);
    setKeyInfo(`Tom detectado: ${keyName(kd.key)} (confiança ${confidence})${confidence !== 'alta' ? ` · alternativa: ${keyName(kd.ranking[1].key)}` : ''}`);
    const ph = findPhrases(a.notes, hopSec);
    setPhrases(ph);
    setEnabled(ph.map((p) => p.suggested));
    setLead(a);
    setStems(st);
    setTake(null);
    setVoiceGuide(null);
  };

  const analyzeSong = async () => {
    if (!song) return;
    setError(null);
    stopPlayer();
    resetAnalysis();
    try {
      setProgress({ text: 'Preparando o áudio…', value: 0 });
      const ch = channelsOf(song.buffer);
      const [L, R] = await engine.resample([ch[0], ch[1] ?? ch[0]], song.buffer.sampleRate, SR);
      const handle = separateVocals(L, R, (p) => setProgress({ text: sepText(p), value: p.value }));
      sepHandle.current = handle;
      const res = await handle.promise;
      sepHandle.current = null;
      await analyzeStems({ inst: res.instrumental, voc: res.vocals, length: res.vocals[0].length, origin: 'ia' });
    } catch (e) {
      fail(e);
    } finally {
      sepHandle.current = null;
      setProgress(null);
    }
  };

  /** Exemplo sem IA: a voz sintética e o playback já vêm separados. */
  const loadExample = async () => {
    setError(null);
    stopPlayer();
    resetAnalysis();
    try {
      await engine.ensure();
      const ex = generateExample(SR);
      setSong({ name: 'Exemplo (Dó maior)', buffer: engine.bufferFrom(ex.backing, SR) });
      setTrim([0, ex.voice.length / SR]);
      await analyzeStems({ inst: ex.backing, voc: [ex.voice], length: ex.voice.length, origin: 'exemplo' });
    } catch (e) {
      fail(e);
    } finally {
      setProgress(null);
    }
  };

  // ---------------- 3. segunda voz ----------------
  const hopSec = lead ? lead.track.hop / SR : 0.01;
  const harmony = useMemo(() => {
    if (!lead) return null;
    const notes = harmonyNotes(lead.notes, key, harmonyType);
    const shift = buildShiftCurve(lead.track, lead.notes, key, harmonyType);
    const ranges: Array<[number, number]> = phrases.filter((_, i) => enabled[i]).map((p) => [p.start, p.end]);
    const inRange = new Uint8Array(lead.track.length);
    for (const [s, e] of ranges) inRange.fill(1, Math.max(0, s - 2), Math.min(inRange.length, e + 2));
    const shiftShown = shift.map((v, f) => (inRange[f] ? v : NaN));
    const noteIdxPhrase = new Int32Array(lead.notes.length).fill(-1);
    phrases.forEach((p, i) => {
      for (let n = p.first; n < p.last; n++) noteIdxPhrase[n] = i;
    });
    const shown = notes.filter((_, n) => noteIdxPhrase[n] >= 0 && enabled[noteIdxPhrase[n]]);
    const targets: TargetNote[] = notes
      .map((n, idx) => ({ n, phrase: noteIdxPhrase[idx] }))
      .filter(({ phrase }) => phrase >= 0 && enabled[phrase])
      .map(({ n, phrase }) => ({ startSec: n.start * hopSec, endSec: n.end * hopSec, midi: n.midi + lead.tuningOffset, phrase }));
    const mask = phraseMask(lead.track.length, ranges, hopSec);
    return { notes, shown, shift, shiftShown, mask, targets };
  }, [lead, key, harmonyType, phrases, enabled, hopSec]);

  // guia com a voz do cantor (PSOLA na voz separada), recalculado quando o tom/tipo mudam
  const guideSig = `${key.tonic}-${key.mode}-${harmonyType}`;
  const guideJob = useRef<string | null>(null);
  const idle = progress === null && !recording;
  useEffect(() => {
    if (!lead || guideKind !== 'voz' || voiceGuide?.sig === guideSig || !idle || guideJob.current) return;
    const sig = guideSig;
    guideJob.current = sig;
    const text = 'Preparando o guia da segunda voz…';
    setProgress({ text, value: 0 });
    dsp
      .harmonize(key, harmonyType, (_s, v) => setProgress({ text, value: v }), 'lead')
      .then((r) => setVoiceGuide({ audio: r.audio, sig }))
      .catch(fail)
      .finally(() => {
        guideJob.current = null;
        setProgress(null);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead, guideKind, guideSig, idle, voiceGuide]);

  const guideAudio = useMemo(() => {
    if (!lead || !harmony || !stems) return null;
    if (guideKind === 'tom') return toneGuide(lead.track, harmony.shiftShown, harmony.mask, SR, stems.length);
    if (!voiceGuide || voiceGuide.sig !== guideSig) return null;
    return applyMask(voiceGuide.audio, harmony.mask, lead.track.hop);
  }, [lead, harmony, stems, guideKind, voiceGuide, guideSig]);

  // ---------------- 4. ouvir / estudar ----------------
  const buffers = useMemo(() => {
    if (!stems || !engine.ctx) return null;
    return {
      inst: engine.bufferFrom(stems.inst, SR),
      lead: engine.bufferFrom(stems.voc, SR),
      guide: guideAudio ? engine.bufferFrom([guideAudio], SR) : null,
      me: take ? engine.bufferFrom([take.samples], SR) : null,
    };
  }, [stems, guideAudio, take]);

  const play = (what: 'all' | number) => {
    if (!buffers || !lead) return;
    stopPlayer();
    const list: Array<{ name: keyof Vol; buffer: AudioBuffer }> = [
      { name: 'inst', buffer: buffers.inst },
      { name: 'lead', buffer: buffers.lead },
    ];
    if (buffers.guide) list.push({ name: 'guide', buffer: buffers.guide });
    if (buffers.me) list.push({ name: 'me', buffer: buffers.me });
    let offset = 0;
    let duration: number | undefined;
    if (typeof what === 'number') {
      const p = phrases[what];
      offset = Math.max(0, p.start * hopSec - 1);
      duration = p.end * hopSec + 0.5 - offset;
    }
    playerTracks.current = list.map((t) => t.name);
    player.current = engine.play(
      list.map((t) => ({ buffer: t.buffer, gain: vol[t.name] })),
      () => {
        player.current = null;
        setPlaying(null);
      },
      offset,
      duration,
    );
    setPlaying(what);
  };

  useEffect(() => {
    playerTracks.current.forEach((name, i) => player.current?.setGain(i, vol[name]));
  }, [vol]);

  // ---------------- 5. cantar por cima ----------------
  /** Altura alvo (segunda voz) num instante, para "dobrar" sua voz na oitava certa ao desenhar. */
  const targetAt = useCallback(
    (t: number): number | null => {
      if (!harmony) return null;
      for (const n of harmony.targets) if (t >= n.startSec - 0.15 && t <= n.endSec + 0.15) return n.midi;
      return null;
    },
    [harmony],
  );
  const fold = useCallback(
    (t: number, midi: number) => {
      const target = targetAt(t);
      return target === null ? midi : midi - 12 * Math.round((midi - target) / 12);
    },
    [targetAt],
  );

  const startRecording = async () => {
    if (!buffers || !harmony) return;
    setError(null);
    stopPlayer();
    stopping.current = false;
    live.current = [];
    try {
      const ctx = await engine.ensure();
      // o que você ouve enquanto grava: instrumental + cantor + guia, com os volumes atuais
      const monitor = mixTracks([
        { channels: stems!.inst, gain: vol.inst },
        { channels: stems!.voc, gain: vol.lead },
        ...(guideAudio ? [{ channels: [guideAudio], gain: vol.guide }] : []),
      ]);
      const yin = new Yin({ sampleRate: ctx.sampleRate, frameSize: 2048 });
      const ring = new Float32Array(2048);
      await engine.startRecording({
        playback: engine.bufferFrom(monitor, SR),
        latencyAdjustMs: latencyAdjust,
        onPlaybackEnded: () => void stopRecording(),
        onAudio: (chunk, songTime, sr) => {
          // janela deslizante com as últimas 2048 amostras
          if (chunk.length >= ring.length) ring.set(chunk.subarray(chunk.length - ring.length));
          else {
            ring.copyWithin(0, chunk.length);
            ring.set(chunk, ring.length - chunk.length);
          }
          const t = songTime + chunk.length / sr - ring.length / (2 * sr);
          recPos.current = Math.max(0, t);
          let e = 0;
          for (let i = 0; i < ring.length; i++) e += ring[i] * ring[i];
          if (Math.sqrt(e / ring.length) < 0.008 || t < 0) return;
          const est = yin.detect(ring);
          if (!est.voiced || est.freq < 70 || est.freq > 1100) return;
          live.current.push({ t, midi: fold(t, freqToMidi(est.freq)) });
        },
      });
      recPos.current = 0;
      setTake(null);
      setRecording(true);
    } catch (e) {
      fail(e);
    }
  };

  const stopRecording = async () => {
    if (stopping.current || !engine.isRecording) return;
    stopping.current = true;
    setRecording(false);
    try {
      const r = await engine.stopRecording();
      if (r.samples.length < r.sampleRate * 0.5) throw new Error('Gravação muito curta.');
      const [samples] = await engine.resample([r.samples], r.sampleRate, SR);
      setProgress({ text: 'Conferindo a sua afinação…', value: 0 });
      const a = await dsp.analyze(samples, SR, (_s, v) => setProgress({ text: 'Conferindo a sua afinação…', value: v }), 'take');
      const score = scoreTake(a.track, harmony!.targets);
      const th = a.track.hop / SR;
      const points: Array<{ t: number; midi: number }> = [];
      for (let f = 0; f < a.track.length; f++) {
        if (a.track.voiced[f] && !Number.isNaN(a.track.midi[f])) points.push({ t: f * th, midi: fold(f * th, a.track.midi[f]) });
      }
      setTake({ samples, track: a.track, score, points });
    } catch (e) {
      fail(e);
    } finally {
      setProgress(null);
    }
  };

  const getExtra = useCallback(() => (recording ? live.current : take?.points ?? []), [recording, take]);
  const getPosition = useCallback(() => (recording ? recPos.current : player.current?.position() ?? null), [recording]);

  const download = () => {
    if (!stems) return;
    const parts = [
      { channels: stems.inst, gain: vol.inst },
      { channels: stems.voc, gain: vol.lead },
      ...(guideAudio ? [{ channels: [guideAudio], gain: vol.guide }] : []),
      ...(take ? [{ channels: [take.samples], gain: vol.me }] : []),
    ];
    const mix = mixTracks(parts);
    if (!mix[0].length || peak(mix) < 1e-6) {
      setError('Está tudo em silêncio (confira os volumes) — nada para baixar.');
      return;
    }
    normalize(mix, SR);
    const blob = new Blob([encodeWav(mix, SR)], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const slug = (song?.name ?? 'musica').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    a.href = url;
    a.download = `segunda-voz-${slug}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const enabledCount = enabled.filter(Boolean).length;

  return (
    <>
      <p className="mode-intro">
        Mande uma música: o app separa a voz do cantor, mostra <b>onde a segunda voz encaixa</b> e <b>quais notas cantar</b>,
        toca um guia e confere a sua afinação enquanto você canta por cima.
      </p>

      {error && (
        <div className="banner error" role="alert">
          {error}
          <button className="link" onClick={() => setError(null)}>fechar</button>
        </div>
      )}

      {/* 1 — Música */}
      <section className="card">
        <h2><span className="step">1</span> Música</h2>
        {song ? (
          <>
            <div className="file-row">
              <span className="file-name">🎵 {song.name} · {fmtTime(song.buffer.duration)}</span>
              <button className="btn small ghost" disabled={busy} onClick={() => { stopPlayer(); setSong(null); resetAnalysis(); }}>Trocar</button>
            </div>
            {!stems && (
              <details className="settings" open={song.buffer.duration > 90}>
                <summary>Recortar trecho</summary>
                <p className="hint">Escolha só o trecho que você quer aprender (ex.: o refrão): a análise fica bem mais rápida.</p>
                <label className="slider-row trim-row">
                  <span className="slider-label">Início</span>
                  <input type="range" min={0} max={song.buffer.duration} step={0.5} value={trim[0]}
                    onChange={(e) => setTrim([Math.min(Number(e.target.value), trim[1] - 1), trim[1]])} />
                  <span>{fmtTime(trim[0])}</span>
                </label>
                <label className="slider-row trim-row">
                  <span className="slider-label">Fim</span>
                  <input type="range" min={0} max={song.buffer.duration} step={0.5} value={trim[1]}
                    onChange={(e) => setTrim([trim[0], Math.max(Number(e.target.value), trim[0] + 1)])} />
                  <span>{fmtTime(trim[1])}</span>
                </label>
                <button className="btn small secondary" disabled={busy || (trim[0] <= 0 && trim[1] >= song.buffer.duration - 0.01)} onClick={applyTrim}>
                  ✂ Recortar ({fmtTime(Math.max(0, trim[1] - trim[0]))})
                </button>
              </details>
            )}
          </>
        ) : (
          <label className={`btn secondary block ${busy ? 'disabled' : ''}`}>
            Escolher música (MP3/WAV/M4A)
            <input type="file" accept="audio/*,.mp3,.wav,.m4a" hidden disabled={busy}
              onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        )}
        {song && !stems && (
          <button className="btn primary block" disabled={busy} onClick={() => void analyzeSong()}>🔎 Analisar a música (IA)</button>
        )}
        {!song && (
          <button className="btn ghost block" disabled={busy} onClick={() => void loadExample()}>✨ Exemplo (sem IA, para testar)</button>
        )}
        {progress && (
          <div className="progress">
            <div className="progress-label">{progress.text}</div>
            <div className="progress-bar"><div style={{ width: `${progress.value * 100}%` }} /></div>
            {sepHandle.current && <button className="btn small ghost" onClick={() => sepHandle.current?.cancel()}>Cancelar</button>}
          </div>
        )}
        {!stems && !progress && song && (
          <p className="hint">A IA baixa ~67 MB na 1ª vez e leva de segundos a alguns minutos, conforme o aparelho e o tamanho do trecho.</p>
        )}
      </section>

      {lead && harmony && stems && (
        <>
          {/* 2 — Tom e tipo */}
          <section className="card">
            <h2><span className="step">2</span> Tom e tipo de segunda voz</h2>
            {keyInfo && <p className="hint">{keyInfo}</p>}
            <div className="key-grid">
              {NOTE_NAMES.map((n, i) => (
                <button key={n} className={`key ${key.tonic === i ? 'on' : ''}`} onClick={() => setKey({ ...key, tonic: i })}>{n}</button>
              ))}
            </div>
            <div className="segmented">
              <button className={key.mode === 'major' ? 'on' : ''} onClick={() => setKey({ ...key, mode: 'major' })}>Maior</button>
              <button className={key.mode === 'minor' ? 'on' : ''} onClick={() => setKey({ ...key, mode: 'minor' })}>Menor</button>
            </div>
            <div className="choices two">
              {HARMONY_ORDER.map((h) => (
                <button key={h} className={`choice ${harmonyType === h ? 'on' : ''}`} onClick={() => setHarmonyType(h)}>{HARMONIES[h].label}</button>
              ))}
            </div>
          </section>

          {/* 3 — Onde encaixa e quais notas */}
          <section className="card">
            <h2><span className="step">3</span> Sua segunda voz</h2>
            <p className="hint">
              ★ = trechos onde a segunda voz encaixa bem (notas longas, refrão). Ligue ou desligue as frases que quiser cantar.
            </p>
            <PianoRoll
              track={lead.track}
              leadNotes={lead.notes}
              harmonyNotes={harmony.shown}
              shift={harmony.shiftShown}
              getPosition={getPosition}
              playing={playing !== null || recording}
              leadDim
              phrases={phrases.map((p, i) => ({ start: p.start, end: p.end, enabled: enabled[i], suggested: p.suggested }))}
              getExtra={getExtra}
              extraLabel={recording || take ? 'Você' : undefined}
            />
            <ol className="phrases">
              {phrases.map((p, i) => {
                const sc = take?.score.perPhrase.get(i);
                return (
                  <li key={i} className={enabled[i] ? 'on' : ''}>
                    <label className="phrase-head">
                      <input type="checkbox" checked={enabled[i] ?? false}
                        onChange={(e) => setEnabled(enabled.map((v, j) => (j === i ? e.target.checked : v)))} />
                      <span className="phrase-title">
                        {p.suggested ? '★ ' : ''}Frase {i + 1} <small>{fmtTime(p.start * hopSec)}–{fmtTime(p.end * hopSec)}</small>
                      </span>
                      {sc && sc.total > 0 && <span className={`score ${sc.hit / sc.total >= 0.7 ? 'good' : ''}`}>{pct(sc.hit / sc.total)}</span>}
                    </label>
                    {enabled[i] && (
                      <div className="phrase-notes">
                        <div><span className="who lead">Cantor</span> {noteNames(lead.notes.slice(p.first, p.last))}</div>
                        <div><span className="who harm">Você</span> <b>{noteNames(harmony.notes.slice(p.first, p.last))}</b></div>
                      </div>
                    )}
                    {p.reasons.length > 0 && <div className="hint">{p.reasons.join(' · ')}</div>}
                    <button className="btn small ghost" disabled={busy || !buffers} onClick={() => (playing === i ? stopPlayer() : play(i))}>
                      {playing === i ? '■ Parar' : '▶ Ouvir frase'}
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>

          {/* 4 — Estudar e cantar */}
          <section className="card">
            <h2><span className="step">4</span> Estudar e cantar por cima</h2>
            <div className="segmented">
              <button className={guideKind === 'voz' ? 'on' : ''} onClick={() => setGuideKind('voz')}>Guia: voz do cantor</button>
              <button className={guideKind === 'tom' ? 'on' : ''} onClick={() => setGuideKind('tom')}>Guia: tom puro</button>
            </div>
            <div className="volumes">
              {([
                ['inst', 'Instrumental'],
                ['lead', 'Voz do cantor'],
                ['guide', 'Guia (2ª voz)'],
                ['me', 'Sua voz'],
              ] as const).map(([id, label]) => (
                <label key={id} className={`slider-row ${id === 'me' && !take ? 'disabled' : ''}`}>
                  <span className="slider-label">{label}</span>
                  <input type="range" min={0} max={1.5} step={0.01} value={vol[id]} disabled={id === 'me' && !take}
                    onChange={(e) => setVol({ ...vol, [id]: Number(e.target.value) })} />
                  <span>{Math.round(vol[id] * 100)}%</span>
                </label>
              ))}
            </div>
            {playing === 'all' ? (
              <button className="btn primary block" onClick={stopPlayer}>■ Parar</button>
            ) : (
              <button className="btn primary block" disabled={busy || !buffers} onClick={() => play('all')}>▶ Ouvir {take ? 'com a sua voz' : 'tudo'}</button>
            )}

            <p className="banner info">🎧 Use <b>fone de ouvido</b>. Dica: abaixe o guia aos poucos, conforme for pegando a linha.</p>
            {recording ? (
              <button className="btn record recording block" onClick={() => void stopRecording()}>■ Parar gravação</button>
            ) : (
              <button className="btn record block" disabled={busy || !secure || !buffers || enabledCount === 0} onClick={() => void startRecording()}>
                🎤 Cantar por cima
              </button>
            )}
            {!secure && <p className="hint">O microfone só funciona em HTTPS ou localhost.</p>}
            {take && take.score.overall !== null && (
              <div className={`result ${take.score.overall >= 0.7 ? 'good' : ''}`}>
                Afinação na segunda voz: <b>{pct(take.score.overall)}</b>
                <span className="hint"> {take.score.overall >= 0.8 ? 'Mandou bem! 🎉' : take.score.overall >= 0.6 ? 'Quase lá — repita as frases com menos %.' : 'Ouça as frases com o guia alto e tente de novo.'}</span>
              </div>
            )}
            <details className="settings">
              <summary>Ajuste de latência</summary>
              <p className="hint">Se a sua linha (branca) aparecer atrasada em relação às notas, aumente; se adiantada, diminua.</p>
              <div className="slider-row">
                <input type="range" min={-150} max={300} step={5} value={latencyAdjust} onChange={(e) => setLatencyAdjust(Number(e.target.value))} />
                <span>{latencyAdjust > 0 ? '+' : ''}{latencyAdjust} ms</span>
              </div>
            </details>
            <button className="btn secondary block" disabled={busy} onClick={download}>⬇ Baixar WAV (com os volumes atuais)</button>
          </section>
        </>
      )}
    </>
  );
}
