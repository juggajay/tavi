// The speaker model for telling voices apart (voices.ts), run as a child of the gateway as the live words' engine is
// (hq/dictation-live-engine.ts): loading the model holds its thread, and the engine ends its whole process on a model it
// cannot read, so neither may happen inside the gateway. It makes a print of each stretch of speech it is sent and
// sends the print back; the sound is cleared as soon as it is read. Nothing is printed, written or kept.
import { createRequire } from "node:module";
import path from "node:path";

/** from: a folder to find the engine package from instead of the app's own (the opt-in real-model test only). */
export type ToPrinter = { type: "load"; model: string; from?: string } | { type: "print"; id: number; pcm: Uint8Array };
export type FromPrinter = { type: "loaded"; ms: number; dim: number } | { type: "failed" } | { type: "print"; id: number; print: Float32Array; ms: number } | { type: "lost"; id: number };

type Stream = { acceptWaveform(wave: { sampleRate: number; samples: Float32Array }): void; inputFinished(): void };
type Extractor = { dim: number; createStream(): Stream; compute(stream: Stream): Float32Array | number[] };
const RATE = 16000;

if (process.send) {
  let extractor: Extractor | undefined;
  const send = (message: FromPrinter) => { process.send?.(message); };
  process.on("disconnect", () => process.exit(0));
  process.on("message", (m: ToPrinter) => {
    if (m.type === "load" && !extractor) {
      const started = performance.now();
      try {
        const load = createRequire(m.from ? path.join(m.from, "package.json") : import.meta.url);
        const { SpeakerEmbeddingExtractor } = load("sherpa-onnx-node") as { SpeakerEmbeddingExtractor: new (config: object) => Extractor };
        extractor = new SpeakerEmbeddingExtractor({ model: m.model, numThreads: 1, debug: false });
        send({ type: "loaded", ms: Math.round(performance.now() - started), dim: extractor.dim });
      } catch { send({ type: "failed" }); }
    } else if (m.type === "print") {
      const started = performance.now(), pcm = m.pcm;
      if (!extractor) { pcm.fill(0); return send({ type: "lost", id: m.id }); }
      const samples = new Float32Array(pcm.length >> 1), view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
      pcm.fill(0);
      try {
        const stream = extractor.createStream();
        stream.acceptWaveform({ sampleRate: RATE, samples });
        stream.inputFinished();
        const print = Float32Array.from(extractor.compute(stream));
        send({ type: "print", id: m.id, print, ms: Math.round(performance.now() - started) });
      } catch { send({ type: "lost", id: m.id }); }
      finally { samples.fill(0); }
    }
  });
}
