import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AudioEngine, PlayerHandle } from './audio/engine';
import type { DspClient } from './worker/client';
import { engine as sharedEngine, getDsp } from './shared';
import type { Analysis, HarmonyRender } from './dsp/harmonizer';
import { HARMONIES, HARMONY_ORDER, NOTE_NAMES, keyName, type HarmonyType, type Key } from './dsp/music';
import { activeRms, dbToGain, mixTracks, normalize, peak, type MixTrack } from './dsp/mix';
import { encodeWav } from './dsp/wav';
import { generateExample } from './dsp/synth';
import { PianoRoll } from './components/PianoRoll';
import { isMono, removeCenter } from './dsp/karaoke';
import { MDX_SAMPLE_RATE } from './dsp/separate';
import { separateVocals, type SeparateHandle, type SeparateProgress } from './worker/separatorClient';

type ListenMode = 'harmony' | 'voices' | 'all';
type Take = { samples: Float32Array; sampleRate: number; origin: 'mic' | 'example'; latencyMs?: number };
type Harmony = HarmonyRender & { key: Key; type: HarmonyType };
type Playback = {
  name: string;
  buffer: AudioBuffer;
  /** Versão antes de tirar a voz (para poder voltar). */
  original?: { name: string; buffer: AudioBuffer };
  vocalsRemoved?: 'ai' | 'quick';
  info?: string;
};

const LISTEN_MODES: Array<{ id: ListenMode; label: string }> = [
  { id: 'harmony', label: 'Só a 2ª voz' },
  { id: 'voices', label: 'Voz + 2ª voz' },
  { id: 'all', label: 'Tudo + playback' },
];
const TRACK_TARGET_DB = -20;
const LATENCY_KEY = 'segunda-voz:latencyAdjust';

const sameKey = (a: Key, b: Key) => a.tonic === b.tonic && a.mode === b.mode;
const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const fmtEta = (s: number) => (s < 60 ? `${Math.max(5, Math.round(s / 5) * 5)} s` : `${Math.round(s / 60)} min`);

function sepText(p: SeparateProgress): string {
  if (p.stage === 'download') return `Baixando o modelo de IA (só na 1ª vez)… ${Math.round(p.value * 100)}%`;
  if (p.stage === 'init') return 'Carregando o modelo de IA…';
  const eta = p.value > 0 && p.etaSec !== undefined ? ` · faltam ~${fmtEta(p.etaSec)}` : ' · calculando o tempo…';
  return `Tirando a voz… ${Math.round(p.value * 100)}%${eta}${p.backend ? ` · ${p.backend}` : ''}`;
}

function channelsOf(buf: AudioBuffer): Float32Array[] {
  return Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i));
}

/** Ganho que leva a faixa a −20 dBFS RMS (nos trechos com som). */
function normGain(channels: Float32Array[], sr: number): number {
  const r = Math.max(...channels.map((c) => activeRms(c, sr)));
  return r > 0 ? Math.min(dbToGain(30), dbToGain(TRACK_TARGET_DB) / r) : 1;
}

export default function GenerateMode({ active }: { active: boolean }) {
  const engine = useRef<AudioEngine>(sharedEngine);
  const dsp = useRef<DspClient | null>(null);
  if (!dsp.current) dsp.current = getDsp();

  const [playback, setPlayback] = useState<Playback | null>(null);
  const [sep, setSep] = useState<{ text: string; value: number } | null>(null);
  const sepHandle = useRef<SeparateHandle | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const preview = useRef<PlayerHandle | null>(null);
  const [trim, setTrim] = useState<[number, number]>([0, 0]);
  const [key, setKey] = useState<Key>({ tonic: 0, mode: 'major' });
  const [keyInfo, setKeyInfo] = useState<string | null>(null);
  const [take, setTake] = useState<Take | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [harmonyType, setHarmonyType] = useState<HarmonyType>('third-up');
  const [harmony, setHarmony] = useState<Harmony | null>(null);
  const [recording, setRecording] = useState(false);
  const [recTime, setRecTime] = useState(0);
  const [level, setLevel] = useState(0);
  const [progress, setProgress] = useState<{ stage: string; value: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [listenMode, setListenMode] = useState<ListenMode>('voices');
  const [volumes, setVolumes] = useState({ lead: 1, harmony: 1, backing: 0.8 });
  const [playing, setPlaying] = useState(false);
  const [latencyAdjust, setLatencyAdjust] = useState(() => Number(localStorage.getItem(LATENCY_KEY) ?? 0));
  const [estLatency, setEstLatency] = useState<number | null>(null);
  const player = useRef<PlayerHandle | null>(null);
  const trackNames = useRef<Array<'lead' | 'harmony' | 'backing'>>([]);
  const stopping = useRef(false);

  const secure = typeof window !== 'undefined' && window.isSecureContext;
  const busy = recording || progress !== null || sep !== null;

  useEffect(() => localStorage.setItem(LATENCY_KEY, String(latencyAdjust)), [latencyAdjust]);

  // cronômetro da gravação
  useEffect(() => {
    if (!recording) return;
    const t0 = performance.now();
    const id = setInterval(() => setRecTime((performance.now() - t0) / 1000), 200);
    return () => clearInterval(id);
  }, [recording]);

  const stopPlayer = useCallback(() => {
    player.current?.stop();
    player.current = null;
    setPlaying(false);
  }, []);

  const fail = (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    if (/Permission|NotAllowed/i.test(msg)) setError('Permissão do microfone negada. Libere o microfone nas configurações do navegador.');
    else setError(msg);
  };

  // ---------- 1. playback ----------
  const stopPreview = useCallback(() => {
    preview.current?.stop();
    preview.current = null;
    setPreviewing(false);
  }, []);

  const changePlayback = (pb: Playback | null) => {
    stopPreview();
    setPlayback(pb);
    if (pb) setTrim([0, pb.buffer.duration]);
  };

  const onPlaybackFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const buffer = await engine.current.decodeFile(file);
      changePlayback({ name: file.name, buffer });
    } catch (e) {
      setError('Não consegui abrir esse arquivo de áudio. Use MP3, WAV ou M4A.');
      console.error(e);
    }
  };

  const togglePreview = () => {
    if (!playback) return;
    if (preview.current) return stopPreview();
    stopPlayer();
    preview.current = engine.current.play([{ buffer: playback.buffer, gain: 1 }], () => {
      preview.current = null;
      setPreviewing(false);
    });
    setPreviewing(true);
  };

  /** Recorta o playback (e a versão original, se houver) no trecho escolhido. */
  const applyTrim = () => {
    if (!playback) return;
    const [a, b] = trim;
    const cut = (buf: AudioBuffer) => {
      const sr = buf.sampleRate;
      const s0 = Math.floor(a * sr);
      const s1 = Math.min(buf.length, Math.ceil(b * sr));
      return engine.current.bufferFrom(channelsOf(buf).map((c) => c.slice(s0, s1)), sr);
    };
    changePlayback({
      ...playback,
      buffer: cut(playback.buffer),
      original: playback.original && { ...playback.original, buffer: cut(playback.original.buffer) },
    });
  };

  /** Tira a voz do cantor: com IA (MDX-Net no navegador) ou cancelando o centro. */
  const removeVocals = async (mode: 'ai' | 'quick') => {
    if (!playback) return;
    setError(null);
    stopPreview();
    const eng = engine.current;
    const ctx = await eng.ensure();
    const base = playback.original ?? { name: playback.name, buffer: playback.buffer };
    const sr = base.buffer.sampleRate;
    const ch = channelsOf(base.buffer);
    const L = ch[0];
    const R = ch[1] ?? ch[0];
    const name = `${base.name.replace(/\.[a-z0-9]+$/i, '')} (sem voz)`;
    if (mode === 'quick') {
      if (isMono(L, R)) {
        setError('O modo rápido não funciona com áudio mono. Use o modo com IA.');
        return;
      }
      const [a, b] = removeCenter(L, R, sr);
      changePlayback({ name, buffer: eng.bufferFrom([a, b], sr), original: base, vocalsRemoved: 'quick', info: 'modo rápido' });
      return;
    }
    setSep({ text: 'Preparando o áudio…', value: 0 });
    try {
      const [l44, r44] = await eng.resample([L, R], sr, MDX_SAMPLE_RATE);
      const handle = separateVocals(l44, r44, (p) => setSep({ text: sepText(p), value: p.value }));
      sepHandle.current = handle;
      const res = await handle.promise;
      const [a, b] = await eng.resample(res.instrumental, MDX_SAMPLE_RATE, ctx.sampleRate);
      changePlayback({
        name,
        buffer: eng.bufferFrom([a, b], ctx.sampleRate),
        original: base,
        vocalsRemoved: 'ai',
        info: `IA · ${fmtTime(res.seconds)} na ${res.backend}`,
      });
    } catch (e) {
      if (!(e instanceof Error && e.message === 'cancelado')) {
        console.error(e);
        setError(`Não consegui tirar a voz: ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      sepHandle.current = null;
      setSep(null);
    }
  };

  const cancelSeparation = () => sepHandle.current?.cancel();

  // ao trocar de aba, para o que estiver tocando
  useEffect(() => {
    if (active) return;
    stopPreview();
    stopPlayer();
  }, [active, stopPreview, stopPlayer]);

  // ---------- análise ----------
  const runAnalysis = async (t: Take) => {
    setAnalysis(null);
    setHarmony(null);
    setKeyInfo(null);
    setProgress({ stage: 'Detectando notas (YIN)…', value: 0 });
    try {
      const a = await dsp.current!.analyze(t.samples, t.sampleRate, (stage, value) => setProgress({ stage, value }));
      if (!a.notes.length) {
        setError('Não detectei notas cantadas. Tente cantar mais perto do microfone, num lugar silencioso.');
      }
      setAnalysis(a);
    } catch (e) {
      fail(e);
    } finally {
      setProgress(null);
    }
  };

  // ---------- 3. gravação ----------
  const startRecording = async () => {
    setError(null);
    stopPlayer();
    stopPreview();
    stopping.current = false;
    try {
      const { latencyMs } = await engine.current.startRecording({
        playback: playback?.buffer,
        playbackGain: volumes.backing,
        latencyAdjustMs: latencyAdjust,
        onLevel: (p) => setLevel(p),
        onPlaybackEnded: () => void stopRecording(),
      });
      setEstLatency(latencyMs - latencyAdjust);
      setRecTime(0);
      setRecording(true);
    } catch (e) {
      fail(e);
    }
  };

  const stopRecording = async () => {
    if (stopping.current || !engine.current.isRecording) return;
    stopping.current = true;
    setRecording(false);
    setLevel(0);
    try {
      const r = await engine.current.stopRecording();
      if (r.samples.length < r.sampleRate * 0.3) {
        setError('Gravação muito curta.');
        return;
      }
      const t: Take = { samples: r.samples, sampleRate: r.sampleRate, origin: 'mic', latencyMs: r.latencyMs };
      setTake(t);
      await runAnalysis(t);
    } catch (e) {
      fail(e);
    }
  };

  useEffect(() => {
    if (recording && recTime > 300) void stopRecording(); // limite de 5 minutos
  });

  const loadExample = async () => {
    setError(null);
    stopPlayer();
    const ctx = await engine.current.ensure();
    const song = generateExample(ctx.sampleRate);
    changePlayback({ name: 'Playback do exemplo', buffer: engine.current.bufferFrom(song.backing, ctx.sampleRate) });
    setKey(song.key);
    const t: Take = { samples: song.voice, sampleRate: ctx.sampleRate, origin: 'example' };
    setTake(t);
    await runAnalysis(t);
  };

  // ---------- 2. tom ----------
  const detectKey = () => {
    const g = analysis?.keyGuess;
    if (!g) return;
    setKey(g.key);
    const confidence = g.margin > 0.08 ? 'alta' : g.margin > 0.03 ? 'média' : 'baixa';
    const second = g.ranking[1];
    setKeyInfo(
      `Tom estimado: ${keyName(g.key)} (confiança ${confidence}).` +
        (confidence !== 'alta' ? ` Alternativa: ${keyName(second.key)}.` : ''),
    );
  };

  // ---------- 5. gerar ----------
  const generate = async () => {
    if (!analysis) return;
    setError(null);
    stopPlayer();
    setProgress({ stage: 'Gerando a segunda voz (PSOLA)…', value: 0 });
    try {
      const r = await dsp.current!.harmonize(key, harmonyType, (stage, value) => setProgress({ stage, value }));
      setHarmony({ ...r, key, type: harmonyType });
    } catch (e) {
      fail(e);
    } finally {
      setProgress(null);
    }
  };

  const stale = harmony !== null && (!sameKey(harmony.key, key) || harmony.type !== harmonyType);

  // Faixas normalizadas (cada uma a −20 dBFS RMS) para mixar com os volumes do usuário.
  const tracks = useMemo(() => {
    if (!take || !harmony) return null;
    const sr = take.sampleRate;
    const lead = [take.samples];
    const harm = [harmony.audio];
    const back = playback ? channelsOf(playback.buffer) : null;
    return {
      sr,
      lead: { ch: lead, norm: normGain(lead, sr) },
      harmony: { ch: harm, norm: normGain(harm, sr) },
      backing: back ? { ch: back, norm: normGain(back, sr) } : null,
    };
  }, [take, harmony, playback]);

  const modeTracks = useCallback(
    (mode: ListenMode): Array<MixTrack & { name: 'lead' | 'harmony' | 'backing' }> => {
      if (!tracks) return [];
      const out: Array<MixTrack & { name: 'lead' | 'harmony' | 'backing' }> = [];
      if (mode !== 'harmony') out.push({ name: 'lead', channels: tracks.lead.ch, gain: tracks.lead.norm * volumes.lead });
      out.push({ name: 'harmony', channels: tracks.harmony.ch, gain: tracks.harmony.norm * volumes.harmony });
      if (mode === 'all' && tracks.backing)
        out.push({ name: 'backing', channels: tracks.backing.ch, gain: tracks.backing.norm * volumes.backing });
      return out;
    },
    [tracks, volumes],
  );

  const playMode = (mode: ListenMode) => {
    if (!tracks) return;
    stopPlayer();
    setListenMode(mode);
    const list = modeTracks(mode);
    const eng = engine.current;
    const handle = eng.play(
      list.map((t) => ({ buffer: eng.bufferFrom(t.channels, tracks.sr), gain: t.gain })),
      () => {
        player.current = null;
        setPlaying(false);
      },
    );
    player.current = handle;
    trackNames.current = list.map((t) => t.name);
    setPlaying(true);
  };

  // volume ao vivo durante a reprodução
  useEffect(() => {
    if (!player.current || !tracks) return;
    trackNames.current.forEach((name, i) => {
      const t = tracks[name];
      if (t) player.current!.setGain(i, t.norm * volumes[name]);
    });
  }, [volumes, tracks]);

  const getPosition = useCallback(() => player.current?.position() ?? null, []);

  // ---------- 6. download ----------
  const download = () => {
    if (!tracks) return;
    const mix = mixTracks(modeTracks(listenMode));
    if (!mix[0].length || peak(mix) < 1e-6) {
      setError('O áudio desse modo está em silêncio (confira os volumes das faixas) — nada para baixar.');
      return;
    }
    normalize(mix, tracks.sr);
    const blob = new Blob([encodeWav(mix, tracks.sr)], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const slug = (txt: string) => txt.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    a.download = `segunda-voz-${slug(HARMONIES[harmony!.type].label)}-${listenMode}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  return (
    <>
      <p className="mode-intro">Grave você cantando a melodia e o app gera a segunda voz com a sua própria voz.</p>

      {!secure && (
        <div className="banner warn">
          🔒 O microfone só funciona em <b>HTTPS</b> ou <b>localhost</b>. Abra o app por um endereço HTTPS — ou use o
          botão <b>Exemplo</b> para testar sem microfone.
        </div>
      )}
      {error && (
        <div className="banner error" role="alert">
          {error}
          <button className="link" onClick={() => setError(null)}>fechar</button>
        </div>
      )}

      {/* 1 — Playback */}
      <section className="card">
        <h2><span className="step">1</span> Playback <small>(opcional)</small></h2>
        {playback ? (
          <>
            <div className="file-row">
              <span className="file-name">🎵 {playback.name} · {fmtTime(playback.buffer.duration)}</span>
              <button className="btn small ghost" disabled={busy} onClick={() => changePlayback(null)}>Remover</button>
            </div>
            <button className="btn secondary block" disabled={busy} onClick={togglePreview}>
              {previewing ? '■ Parar' : '▶ Ouvir playback'}
            </button>

            <details className="settings">
              <summary>Recortar trecho</summary>
              <p className="hint">Use só a parte que você vai cantar: a separação de voz fica bem mais rápida.</p>
              <label className="slider-row trim-row">
                <span className="slider-label">Início</span>
                <input type="range" min={0} max={playback.buffer.duration} step={0.5} value={trim[0]}
                  onChange={(e) => setTrim([Math.min(Number(e.target.value), trim[1] - 1), trim[1]])} />
                <span>{fmtTime(trim[0])}</span>
              </label>
              <label className="slider-row trim-row">
                <span className="slider-label">Fim</span>
                <input type="range" min={0} max={playback.buffer.duration} step={0.5} value={trim[1]}
                  onChange={(e) => setTrim([trim[0], Math.max(Number(e.target.value), trim[0] + 1)])} />
                <span>{fmtTime(trim[1])}</span>
              </label>
              <button className="btn small secondary" disabled={busy || (trim[0] <= 0 && trim[1] >= playback.buffer.duration - 0.01)}
                onClick={applyTrim}>
                ✂ Recortar ({fmtTime(Math.max(0, trim[1] - trim[0]))})
              </button>
            </details>

            <div className="sep-box">
              <p className="sep-title">Tirar a voz do cantor</p>
              {playback.vocalsRemoved ? (
                <div className="file-row">
                  <span className="hint">✅ Voz removida ({playback.info})</span>
                  <button className="btn small ghost" disabled={busy}
                    onClick={() => playback.original && changePlayback({ ...playback.original })}>
                    Usar original
                  </button>
                </div>
              ) : sep ? (
                <div className="progress">
                  <div className="progress-label">{sep.text}</div>
                  <div className="progress-bar"><div style={{ width: `${sep.value * 100}%` }} /></div>
                  <button className="btn small ghost" onClick={cancelSeparation}>Cancelar</button>
                </div>
              ) : (
                <>
                  <div className="sep-buttons">
                    <button className="btn secondary" disabled={busy} onClick={() => void removeVocals('ai')}>🤖 Com IA</button>
                    <button className="btn ghost" disabled={busy} onClick={() => void removeVocals('quick')}>⚡ Rápido</button>
                  </div>
                  <p className="hint">
                    <b>Com IA</b>: melhor qualidade; baixa ~67 MB na 1ª vez e leva alguns minutos (bem menos em aparelhos
                    com WebGPU). <b>Rápido</b>: instantâneo, mas só funciona quando a voz está no centro da mixagem.
                  </p>
                </>
              )}
            </div>
          </>
        ) : (
          <label className={`btn secondary block ${busy ? 'disabled' : ''}`}>
            Escolher música (MP3/WAV/M4A)
            <input type="file" accept="audio/*,.mp3,.wav,.m4a" hidden disabled={busy}
              onChange={(e) => { void onPlaybackFile(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        )}
      </section>

      {/* 2 — Tom */}
      <section className="card">
        <h2><span className="step">2</span> Tom da música</h2>
        <div className="key-grid">
          {NOTE_NAMES.map((n, i) => (
            <button key={n} className={`key ${key.tonic === i ? 'on' : ''}`} onClick={() => setKey({ ...key, tonic: i })}>{n}</button>
          ))}
        </div>
        <div className="segmented">
          <button className={key.mode === 'major' ? 'on' : ''} onClick={() => setKey({ ...key, mode: 'major' })}>Maior</button>
          <button className={key.mode === 'minor' ? 'on' : ''} onClick={() => setKey({ ...key, mode: 'minor' })}>Menor</button>
        </div>
        <button className="btn secondary block" disabled={!analysis?.keyGuess || busy} onClick={detectKey}>
          🔎 Detectar tom
        </button>
        <p className="hint">
          {keyInfo ?? (analysis?.keyGuess ? 'Toque em “Detectar tom” para estimar pelo que você cantou.' : 'A detecção usa a sua gravação — grave primeiro.')}
        </p>
        <p className="current-key">Tom escolhido: <b>{keyName(key)}</b></p>
      </section>

      {/* 3 — Gravar */}
      <section className="card">
        <h2><span className="step">3</span> Gravar a melodia</h2>
        <p className="banner info">🎧 Use <b>fone de ouvido</b>: assim o playback não vaza para o microfone.</p>
        {recording ? (
          <>
            <button className="btn record recording block" onClick={() => void stopRecording()}>■ Parar · {fmtTime(recTime)}</button>
            <div className="meter"><div style={{ width: `${Math.min(100, Math.sqrt(level) * 100)}%` }} className={level > 0.95 ? 'clip' : ''} /></div>
            {playback && <p className="hint">A gravação para sozinha no fim do playback.</p>}
          </>
        ) : (
          <button className="btn record block" disabled={busy || !secure} onClick={() => void startRecording()}>● Gravar</button>
        )}
        <button className="btn ghost block" disabled={busy} onClick={() => void loadExample()}>
          ✨ Exemplo (melodia sintética, sem microfone)
        </button>
        <details className="settings">
          <summary>Ajuste de latência</summary>
          <p className="hint">
            A voz é alinhada ao playback descontando a latência do aparelho
            {estLatency !== null ? ` (estimada: ${estLatency} ms)` : ''}. Se a voz ficar atrasada em relação ao
            playback, aumente; se ficar adiantada, diminua.
          </p>
          <div className="slider-row">
            <input type="range" min={-150} max={300} step={5} value={latencyAdjust}
              onChange={(e) => setLatencyAdjust(Number(e.target.value))} />
            <span>{latencyAdjust > 0 ? '+' : ''}{latencyAdjust} ms</span>
          </div>
        </details>
        {take && analysis && (
          <p className="hint">
            {take.origin === 'example' ? 'Exemplo carregado' : `Gravação de ${fmtTime(take.samples.length / take.sampleRate)}`} ·{' '}
            {analysis.notes.length} notas detectadas
            {Math.abs(analysis.tuningOffset) > 0.05 ? ` · afinação ${analysis.tuningOffset > 0 ? '+' : ''}${Math.round(analysis.tuningOffset * 100)} cents` : ''}
          </p>
        )}
      </section>

      {/* 4 — Tipo de segunda voz */}
      <section className="card">
        <h2><span className="step">4</span> Tipo de segunda voz</h2>
        <div className="choices">
          {HARMONY_ORDER.map((h) => (
            <button key={h} className={`choice ${harmonyType === h ? 'on' : ''}`} onClick={() => setHarmonyType(h)}>
              {HARMONIES[h].label}
              {h === 'octave-down' && <small> (opcional)</small>}
            </button>
          ))}
        </div>
      </section>

      {/* 5 — Gerar e ouvir */}
      <section className="card">
        <h2><span className="step">5</span> Gerar e ouvir</h2>
        <button className="btn primary block" disabled={!analysis?.notes.length || busy} onClick={() => void generate()}>
          {harmony && !stale ? '↻ Gerar novamente' : '🎶 Gerar segunda voz'}
        </button>
        {stale && <p className="hint warn-text">Você mudou o tom ou o tipo de voz — gere novamente para atualizar.</p>}
        {progress && (
          <div className="progress">
            <div className="progress-label">{progress.stage} {Math.round(progress.value * 100)}%</div>
            <div className="progress-bar"><div style={{ width: `${progress.value * 100}%` }} /></div>
          </div>
        )}

        {analysis && analysis.notes.length > 0 && (
          <PianoRoll
            track={analysis.track}
            leadNotes={analysis.notes}
            harmonyNotes={harmony?.notes}
            shift={harmony?.shift}
            getPosition={getPosition}
            playing={playing}
          />
        )}

        {harmony && (
          <>
            <div className="segmented three">
              {LISTEN_MODES.map((m) => (
                <button key={m.id} className={listenMode === m.id ? 'on' : ''}
                  disabled={m.id === 'all' && !playback}
                  onClick={() => (playing ? playMode(m.id) : setListenMode(m.id))}>
                  {m.label}
                </button>
              ))}
            </div>
            {playing ? (
              <button className="btn primary block" onClick={stopPlayer}>■ Parar</button>
            ) : (
              <button className="btn primary block" onClick={() => playMode(listenMode)}>▶ Ouvir</button>
            )}
            <div className="volumes">
              {([
                ['lead', 'Voz principal'],
                ['harmony', 'Segunda voz'],
                ['backing', 'Playback'],
              ] as const).map(([id, label]) => (
                <label key={id} className={`slider-row ${id === 'backing' && !playback ? 'disabled' : ''}`}>
                  <span className="slider-label">{label}</span>
                  <input type="range" min={0} max={1.5} step={0.01} value={volumes[id]} disabled={id === 'backing' && !playback}
                    onChange={(e) => setVolumes({ ...volumes, [id]: Number(e.target.value) })} />
                  <span>{Math.round(volumes[id] * 100)}%</span>
                </label>
              ))}
            </div>
          </>
        )}
      </section>

      {/* 6 — Baixar */}
      <section className="card">
        <h2><span className="step">6</span> Baixar</h2>
        <button className="btn secondary block" disabled={!harmony || busy} onClick={download}>
          ⬇ Baixar WAV ({LISTEN_MODES.find((m) => m.id === listenMode)!.label.toLowerCase()})
        </button>
        <p className="hint">O arquivo é normalizado e passa por um limitador (sem clipping).</p>
      </section>

    </>
  );
}
