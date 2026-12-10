import { useCallback, useEffect, useRef } from 'react';
import type { PitchTrack } from '../dsp/pitchTrack';
import type { Note } from '../dsp/segment';
import { midiToName } from '../dsp/music';

interface Props {
  track: PitchTrack;
  leadNotes: Note[];
  harmonyNotes?: Note[] | null;
  shift?: Float32Array | null;
  /** Retorna a posição de reprodução (s) ou null quando parado. */
  getPosition?: () => number | null;
  playing: boolean;
}

const HEIGHT = 240;
const MIN_PX_PER_SEC = 90;
const BLACK = new Set([1, 3, 6, 8, 10]);
const LEAD = '#2dd4bf';
const HARM = '#fb923c';

export function PianoRoll({ track, leadNotes, harmonyNotes, shift, getPosition, playing }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const spacerRef = useRef<HTMLDivElement>(null);
  const hopSec = track.hop / track.sampleRate;
  const duration = track.length * hopSec;

  const draw = useCallback(() => {
    const scroller = scrollRef.current;
    const canvas = canvasRef.current;
    const spacer = spacerRef.current;
    if (!scroller || !canvas || !spacer) return;
    const viewW = scroller.clientWidth;
    const pxPerSec = Math.max(MIN_PX_PER_SEC, viewW / Math.max(duration, 0.1));
    spacer.style.width = `${Math.ceil(duration * pxPerSec)}px`;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(viewW * dpr) || canvas.height !== Math.round(HEIGHT * dpr)) {
      canvas.width = Math.round(viewW * dpr);
      canvas.height = Math.round(HEIGHT * dpr);
      canvas.style.width = `${viewW}px`;
      canvas.style.height = `${HEIGHT}px`;
    }
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // posição de reprodução e rolagem automática
    const pos = getPosition?.() ?? null;
    if (pos !== null && playing) {
      const px = pos * pxPerSec;
      if (px < scroller.scrollLeft || px > scroller.scrollLeft + viewW * 0.8) {
        scroller.scrollLeft = Math.max(0, px - viewW * 0.2);
      }
    }
    const scrollX = scroller.scrollLeft;

    // faixa de alturas
    const all = [...leadNotes, ...(harmonyNotes ?? [])].map((n) => n.midi);
    let lo = all.length ? Math.min(...all) - 2 : 55;
    let hi = all.length ? Math.max(...all) + 2 : 72;
    if (hi - lo < 14) {
      const mid = (hi + lo) / 2;
      lo = Math.floor(mid - 7);
      hi = Math.ceil(mid + 7);
    }
    const rows = hi - lo + 1;
    const rowH = HEIGHT / rows;
    const yOf = (m: number) => (hi - m + 0.5) * rowH;
    const xOf = (sec: number) => sec * pxPerSec - scrollX;

    ctx.clearRect(0, 0, viewW, HEIGHT);
    for (let m = lo; m <= hi; m++) {
      const pc = ((m % 12) + 12) % 12;
      ctx.fillStyle = BLACK.has(pc) ? '#111827' : '#1a2233';
      ctx.fillRect(0, (hi - m) * rowH, viewW, rowH);
      if (pc === 0) {
        ctx.fillStyle = '#334155';
        ctx.fillRect(0, (hi - m + 1) * rowH - 1, viewW, 1);
      }
    }
    // grade de segundos
    ctx.fillStyle = '#ffffff14';
    for (let s = Math.floor(scrollX / pxPerSec); s <= (scrollX + viewW) / pxPerSec; s++) {
      ctx.fillRect(Math.round(xOf(s)), 0, 1, HEIGHT);
    }

    const drawNotes = (notes: Note[], color: string) => {
      ctx.fillStyle = color + '55';
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      for (const n of notes) {
        const x0 = xOf(n.start * hopSec);
        const x1 = xOf(n.end * hopSec);
        if (x1 < 0 || x0 > viewW) continue;
        const y = yOf(n.midi) - rowH * 0.42;
        const h = rowH * 0.84;
        ctx.beginPath();
        ctx.roundRect(x0, y, Math.max(2, x1 - x0), h, Math.min(4, h / 2));
        ctx.fill();
        ctx.stroke();
      }
    };
    const drawCurve = (color: string, offset: Float32Array | null) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      let pen = false;
      const f0 = Math.max(0, Math.floor(scrollX / pxPerSec / hopSec) - 1);
      const f1 = Math.min(track.length, Math.ceil((scrollX + viewW) / pxPerSec / hopSec) + 1);
      for (let f = f0; f < f1; f++) {
        const m = track.midi[f];
        if (!track.voiced[f] || Number.isNaN(m)) {
          pen = false;
          continue;
        }
        const x = xOf(f * hopSec);
        const y = yOf(m + (offset ? offset[f] : 0));
        if (pen) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        pen = true;
      }
      ctx.stroke();
    };

    drawNotes(leadNotes, LEAD);
    if (harmonyNotes) drawNotes(harmonyNotes, HARM);
    drawCurve(LEAD, null);
    if (harmonyNotes && shift) drawCurve(HARM, shift);

    // nomes das notas "Dó" fixos na esquerda
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillStyle = '#94a3b8';
    for (let m = lo; m <= hi; m++) {
      if (((m % 12) + 12) % 12 === 0) ctx.fillText(midiToName(m), 4, yOf(m) + 4);
    }

    if (pos !== null) {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(Math.round(xOf(pos)), 0, 2, HEIGHT);
    }
  }, [track, leadNotes, harmonyNotes, shift, getPosition, playing, duration, hopSec]);

  useEffect(() => {
    draw();
    const onResize = () => draw();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [draw]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const loop = () => {
      draw();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, draw]);

  return (
    <div className="roll">
      <div className="roll-scroll" ref={scrollRef} onScroll={draw}>
        <div ref={spacerRef} className="roll-spacer" style={{ height: HEIGHT }}>
          <canvas ref={canvasRef} className="roll-canvas" />
        </div>
      </div>
      <div className="roll-legend">
        <span><i style={{ background: LEAD }} /> Voz principal</span>
        {harmonyNotes && <span><i style={{ background: HARM }} /> Segunda voz</span>}
      </div>
    </div>
  );
}
