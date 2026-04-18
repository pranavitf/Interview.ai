/** Convert float32 mono samples to little-endian PCM16 ArrayBuffer. */
export function floatToPcm16(f32: Float32Array): ArrayBuffer {
  const buf = new ArrayBuffer(f32.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]!));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}

export function pcm16BlobFromFloat32(f32: Float32Array, sampleRate = 16000): Blob {
  return new Blob([floatToPcm16(f32)], { type: `audio/pcm;rate=${sampleRate}` });
}

/** Schedule playback of base64-encoded little-endian PCM16 mono. */
export class PcmPlaybackQueue {
  private ctx: AudioContext;
  private nextTime = 0;

  constructor(sampleRate = 24000) {
    this.ctx = new AudioContext({ sampleRate });
  }

  async ensureRunning() {
    if (this.ctx.state === "suspended") await this.ctx.resume();
  }

  enqueueBase64Pcm(base64: string) {
    const binary = atob(base64);
    const len = binary.length / 2;
    const i16 = new Int16Array(len);
    for (let i = 0; i < len; i++) {
      i16[i] = binary.charCodeAt(i * 2) | (binary.charCodeAt(i * 2 + 1) << 8);
    }
    const f32 = new Float32Array(len);
    for (let i = 0; i < len; i++) f32[i] = i16[i]! / 32768;

    const buffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    buffer.copyToChannel(f32, 0);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.ctx.destination);

    const now = this.ctx.currentTime;
    if (this.nextTime < now) this.nextTime = now;
    src.start(this.nextTime);
    this.nextTime += buffer.duration;
  }

  close() {
    void this.ctx.close();
  }
}

export type MicStreamerOpts = {
  stream: MediaStream;
  onChunk: (blob: Blob) => void;
  bufferSize?: number;
};

/**
 * Stream microphone as PCM16 16kHz blobs via ScriptProcessorNode (widely supported).
 */
export function startMicPcmStreamer(opts: MicStreamerOpts): () => void {
  const bufferSize = opts.bufferSize ?? 4096;
  const audioCtx = new AudioContext({ sampleRate: 16000 });
  const source = audioCtx.createMediaStreamSource(opts.stream);
  const processor = audioCtx.createScriptProcessor(bufferSize, 1, 1);
  const gain = audioCtx.createGain();
  gain.gain.value = 0;

  processor.onaudioprocess = (e) => {
    const input = e.inputBuffer.getChannelData(0);
    const copy = new Float32Array(input.length);
    copy.set(input);
    opts.onChunk(pcm16BlobFromFloat32(copy, 16000));
  };

  source.connect(processor);
  processor.connect(gain);
  gain.connect(audioCtx.destination);

  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    processor.disconnect();
    source.disconnect();
    gain.disconnect();
    void audioCtx.close();
  };
}
