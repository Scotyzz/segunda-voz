export interface RecordingResult {
  samples: Float32Array;
  sampleRate: number;
  /** Latência compensada (ms). */
  latencyMs: number;
}

export interface RecordOptions {
  playback?: AudioBuffer | null;
  playbackGain?: number;
  /** Ajuste manual somado à latência estimada (ms). */
  latencyAdjustMs?: number;
  onLevel?: (peak: number) => void;
  /** Chamado quando o playback termina (para parar a gravação automaticamente). */
  onPlaybackEnded?: () => void;
  /**
   * Recebe cada bloco gravado (~43 ms) com o instante, em segundos no tempo do
   * playback, da sua primeira amostra — já descontada a latência.
   */
  onAudio?: (chunk: Float32Array, songTime: number, sampleRate: number) => void;
}

export interface PlayTrack {
  buffer: AudioBuffer;
  gain: number;
}

export interface PlayerHandle {
  stop(): void;
  setGain(index: number, gain: number): void;
  /** Posição atual (s). */
  position(): number;
}

/**
 * Wrapper do Web Audio: cria o AudioContext no primeiro gesto do usuário,
 * grava pelo AudioWorklet e toca várias faixas sincronizadas.
 */
export class AudioEngine {
  ctx: AudioContext | null = null;
  private workletLoaded = false;
  private rec: {
    stream: MediaStream;
    node: AudioWorkletNode;
    source: MediaStreamAudioSourceNode;
    playback: AudioBufferSourceNode | null;
    chunks: Array<{ frame: number; data: Float32Array }>;
    startFrame: number;
    latencyFrames: number;
    latencyMs: number;
    done: Promise<void>;
  } | null = null;

  /** Deve ser chamado dentro de um gesto (toque/clique) por causa das políticas de autoplay. */
  async ensure(): Promise<AudioContext> {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor({ latencyHint: 'interactive' });
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
    return this.ctx;
  }

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  async decodeFile(file: File): Promise<AudioBuffer> {
    const ctx = await this.ensure();
    const data = await file.arrayBuffer();
    return await ctx.decodeAudioData(data);
  }

  bufferFrom(channels: Float32Array[], sampleRate: number): AudioBuffer {
    const ctx = this.ctx!;
    const buf = ctx.createBuffer(channels.length, Math.max(1, channels[0].length), sampleRate);
    channels.forEach((ch, i) => buf.copyToChannel(ch as Float32Array<ArrayBuffer>, i));
    return buf;
  }

  /** Reamostra canais para outra taxa usando um OfflineAudioContext (alta qualidade). */
  async resample(channels: Float32Array[], fromRate: number, toRate: number): Promise<Float32Array[]> {
    if (fromRate === toRate) return channels.map((c) => c.slice());
    const len = Math.max(1, Math.round((channels[0].length * toRate) / fromRate));
    const off = new OfflineAudioContext(channels.length, len, toRate);
    const buf = off.createBuffer(channels.length, channels[0].length, fromRate);
    channels.forEach((c, i) => buf.copyToChannel(c as Float32Array<ArrayBuffer>, i));
    const src = off.createBufferSource();
    src.buffer = buf;
    src.connect(off.destination);
    src.start();
    const out = await off.startRendering();
    return Array.from({ length: channels.length }, (_, i) => out.getChannelData(i).slice());
  }

  /**
   * Latência de ida e volta estimada: o que a pessoa ouve sai `outputLatency`
   * depois do agendado, e o que ela canta chega ao worklet `inputLatency` depois.
   */
  estimateLatencyMs(stream?: MediaStream): number {
    const ctx = this.ctx;
    if (!ctx) return 0;
    const base = ctx.baseLatency ?? 0;
    const out = ctx.outputLatency ?? 0;
    let input = 0;
    const track = stream?.getAudioTracks()[0];
    const settings = track?.getSettings() as (MediaTrackSettings & { latency?: number }) | undefined;
    if (settings && typeof settings.latency === 'number') input = settings.latency;
    // Navegadores que não informam a latência de saída (ex.: Safari antigo): chute conservador.
    const fallback = out === 0 && input === 0 ? 0.03 : 0;
    return Math.round((base + out + input + fallback) * 1000);
  }

  get isRecording() {
    return this.rec !== null;
  }

  async startRecording(opts: RecordOptions = {}): Promise<{ latencyMs: number }> {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('O microfone só funciona em HTTPS ou em localhost.');
    }
    const ctx = await this.ensure();
    if (!this.workletLoaded) {
      await ctx.audioWorklet.addModule(`${import.meta.env.BASE_URL}recorder-worklet.js`);
      this.workletLoaded = true;
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
    });
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'recorder-processor', { numberOfInputs: 1, numberOfOutputs: 1 });
    // saída muda: o worklet precisa estar ligado ao destino para ser processado
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(node);
    node.connect(mute).connect(ctx.destination);

    const chunks: Array<{ frame: number; data: Float32Array }> = [];
    const clock = { zeroFrame: NaN }; // frame do AudioContext que corresponde ao instante 0 do playback
    let resolveDone!: () => void;
    const done = new Promise<void>((r) => (resolveDone = r));
    node.port.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === 'chunk') {
        chunks.push({ frame: msg.frame, data: msg.data });
        if (opts.onAudio && !Number.isNaN(clock.zeroFrame)) {
          opts.onAudio(msg.data, (msg.frame - clock.zeroFrame) / ctx.sampleRate, ctx.sampleRate);
        }
        if (opts.onLevel) {
          let p = 0;
          for (let i = 0; i < msg.data.length; i++) p = Math.max(p, Math.abs(msg.data[i]));
          opts.onLevel(p);
        }
      } else if (msg.type === 'done') resolveDone();
    };

    const startTime = ctx.currentTime + 0.2;
    let playback: AudioBufferSourceNode | null = null;
    if (opts.playback) {
      playback = ctx.createBufferSource();
      playback.buffer = opts.playback;
      const g = ctx.createGain();
      g.gain.value = opts.playbackGain ?? 1;
      playback.connect(g).connect(ctx.destination);
      playback.onended = () => opts.onPlaybackEnded?.();
      playback.start(startTime);
    }
    const latencyMs = Math.max(0, this.estimateLatencyMs(stream) + (opts.latencyAdjustMs ?? 0));
    clock.zeroFrame = Math.round(startTime * ctx.sampleRate) + Math.round((latencyMs / 1000) * ctx.sampleRate);
    this.rec = {
      stream,
      node,
      source,
      playback,
      chunks,
      startFrame: Math.round(startTime * ctx.sampleRate),
      latencyFrames: Math.round((latencyMs / 1000) * ctx.sampleRate),
      latencyMs,
      done,
    };
    return { latencyMs };
  }

  async stopRecording(): Promise<RecordingResult> {
    const rec = this.rec;
    const ctx = this.ctx;
    if (!rec || !ctx) throw new Error('Não está gravando.');
    this.rec = null;
    rec.node.port.postMessage('stop');
    await Promise.race([rec.done, new Promise((r) => setTimeout(r, 500))]);
    try {
      rec.playback?.stop();
    } catch {
      /* já parou */
    }
    rec.source.disconnect();
    rec.node.disconnect();
    rec.stream.getTracks().forEach((t) => t.stop());

    // Monta o áudio no relógio do AudioContext, começando no instante em que o
    // playback começou + latência (o que a pessoa cantou "em cima" do playback).
    const first = rec.startFrame + rec.latencyFrames;
    const last = rec.chunks.length ? rec.chunks[rec.chunks.length - 1] : null;
    const end = last ? last.frame + last.data.length : first;
    const out = new Float32Array(Math.max(0, end - first));
    for (const c of rec.chunks) {
      for (let i = 0; i < c.data.length; i++) {
        const idx = c.frame + i - first;
        if (idx >= 0 && idx < out.length) out[idx] = c.data[i];
      }
    }
    return { samples: out, sampleRate: ctx.sampleRate, latencyMs: rec.latencyMs };
  }

  /** Toca as faixas juntas, através de um limitador (evita clipping na soma). */
  play(tracks: PlayTrack[], onEnded: () => void, offset = 0, duration?: number): PlayerHandle {
    const ctx = this.ctx!;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;
    limiter.connect(ctx.destination);
    const start = ctx.currentTime + 0.05;
    const gains: GainNode[] = [];
    const sources: AudioBufferSourceNode[] = [];
    let longest = 0;
    for (const t of tracks) {
      const src = ctx.createBufferSource();
      src.buffer = t.buffer;
      const g = ctx.createGain();
      g.gain.value = t.gain;
      src.connect(g).connect(limiter);
      gains.push(g);
      sources.push(src);
      longest = Math.max(longest, t.buffer.duration);
    }
    let stopped = false;
    let remaining = sources.length;
    for (const s of sources) {
      s.onended = () => {
        remaining--;
        if (remaining === 0 && !stopped) {
          stopped = true;
          limiter.disconnect();
          onEnded();
        }
      };
      if (offset < s.buffer!.duration) {
        if (duration !== undefined) s.start(start, offset, duration);
        else s.start(start, offset);
      }
      else {
        remaining--;
      }
    }
    if (remaining === 0) setTimeout(onEnded, 0);
    return {
      stop: () => {
        if (stopped) return;
        stopped = true;
        sources.forEach((s) => {
          try {
            s.stop();
          } catch {
            /* não iniciado */
          }
        });
        limiter.disconnect();
      },
      setGain: (i, g) => {
        if (gains[i]) gains[i].gain.setTargetAtTime(g, ctx.currentTime, 0.02);
      },
      position: () => Math.min(duration !== undefined ? offset + duration : longest, Math.max(0, ctx.currentTime - start + offset)),
    };
  }
}
