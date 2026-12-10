// AudioWorklet de gravação: envia blocos de áudio mono junto com o índice do
// primeiro frame (currentFrame, no relógio do AudioContext). Com isso a thread
// principal sabe exatamente qual amostra gravada corresponde a qual instante do
// playback, e pode compensar a latência de entrada/saída.
class RecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 4096;
    this.buf = new Float32Array(this.size);
    this.n = 0;
    this.startFrame = 0;
    this.active = true;
    this.port.onmessage = (e) => {
      if (e.data === 'stop') {
        this.flush();
        this.active = false;
        this.port.postMessage({ type: 'done' });
      }
    };
  }

  flush() {
    if (this.n > 0) {
      const data = this.buf.slice(0, this.n);
      this.port.postMessage({ type: 'chunk', frame: this.startFrame, data }, [data.buffer]);
      this.n = 0;
    }
  }

  process(inputs) {
    if (!this.active) return false;
    const input = inputs[0];
    if (input && input.length > 0 && input[0]) {
      const frames = input[0].length;
      // descontinuidade (bloco sem entrada): fecha o bloco atual
      if (this.n > 0 && currentFrame !== this.startFrame + this.n) this.flush();
      if (this.n === 0) this.startFrame = currentFrame;
      const chs = input.length;
      for (let i = 0; i < frames; i++) {
        let v = 0;
        for (let c = 0; c < chs; c++) v += input[c][i];
        this.buf[this.n++] = v / chs;
        if (this.n === this.size) {
          this.flush();
          this.startFrame = currentFrame + i + 1;
        }
      }
    }
    return true;
  }
}

registerProcessor('recorder-processor', RecorderProcessor);
