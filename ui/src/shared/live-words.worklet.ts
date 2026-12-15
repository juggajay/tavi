// The microphone as 16 kHz mono 16-bit sound for live words (live-words.ts), one message per 100 ms, worked out in the
// page's own sound thread. Each sample sent is the average of the samples it stands for, which also keeps out most of
// what the lower rate cannot carry. Nothing is kept once it is sent.
declare const sampleRate: number;
declare class AudioWorkletProcessor { readonly port: MessagePort; }
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

const RATE = 16000, PIECE = RATE / 10;
class LiveWords extends AudioWorkletProcessor {
  private step = sampleRate / RATE;
  private at = 0;
  private sum = 0;
  private count = 0;
  private last = 0;
  private piece = new Int16Array(PIECE);
  private filled = 0;
  process(inputs: Float32Array[][]) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (let i = 0; i < input.length; i++) {
      this.sum += input[i]; this.count++; this.at++;
      while (this.at >= this.step) {
        this.at -= this.step;
        const value = this.count ? this.sum / this.count : this.last, clipped = Math.max(-1, Math.min(1, value));
        this.last = value; this.sum = 0; this.count = 0;
        this.piece[this.filled++] = clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff;
        if (this.filled === PIECE) { this.port.postMessage(this.piece.buffer, [this.piece.buffer]); this.piece = new Int16Array(PIECE); this.filled = 0; }
      }
    }
    return true;
  }
}
registerProcessor("live-words", LiveWords);
export {};
