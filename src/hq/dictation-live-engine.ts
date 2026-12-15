// The live words' speech engine (dictation-live.ts), run as a child of the gateway: loading the model holds its thread
// for a few seconds, and the engine ends its whole process on a model it cannot read, so neither may happen inside the
// gateway. One stream at a time over the IPC channel. Nothing is printed, written or kept; it ends with the gateway.
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

export type ModelFiles = { encoder: string; decoder: string; third: string; tokens: string };
/** from: a folder to find the engine package from instead of the app's own (the opt-in real trial only). */
export type ToEngine = { type: "load"; files: ModelFiles; from?: string } | { type: "begin" } | { type: "drop" }
  | { type: "feed"; id: number; pcm: Uint8Array } | { type: "finish"; id: number };
/** heard: every word so far (not just the new ones) and how long this piece took; lost: the stream is gone. */
export type FromEngine = { type: "loaded"; ms: number } | { type: "failed" } | { type: "heard"; id: number; text: string; ms: number } | { type: "lost"; id: number };

type Stream = { acceptWaveform(wave: { sampleRate: number; samples: Float32Array }): void; inputFinished(): void };
type Recognizer = { createStream(): Stream; isReady(stream: Stream): boolean; decode(stream: Stream): void; getResult(stream: Stream): { text?: unknown } };
const RATE = 16000;
// The model looks a little ahead: this much quiet after the last piece lets its last words out.
const TAIL = new Float32Array(Math.round(RATE * 0.8));

if (process.send) {
  let recognizer: Recognizer | undefined, stream: Stream | undefined;
  const send = (message: FromEngine) => { process.send?.(message); };
  const hear = (id: number, take: (stream: Stream) => void) => {
    const started = performance.now();
    if (!recognizer || !stream) return send({ type: "lost", id });
    try {
      take(stream);
      while (recognizer.isReady(stream)) recognizer.decode(stream);
      const text = recognizer.getResult(stream).text;
      send({ type: "heard", id, text: typeof text === "string" ? text : "", ms: Math.round(performance.now() - started) });
    } catch { stream = undefined; send({ type: "lost", id }); }
  };
  process.on("disconnect", () => process.exit(0));
  process.on("message", (m: ToEngine) => {
    if (m.type === "load" && !recognizer) {
      const started = performance.now();
      try {
        const load = createRequire(m.from ? path.join(m.from, "package.json") : import.meta.url);
        const { OnlineRecognizer } = load("sherpa-onnx-node") as { OnlineRecognizer: new (config: object) => Recognizer };
        recognizer = new OnlineRecognizer({
          featConfig: { sampleRate: RATE, featureDim: 80 },
          modelConfig: { transducer: { encoder: m.files.encoder, decoder: m.files.decoder, ["join" + "er"]: m.files.third }, tokens: m.files.tokens,
            numThreads: Math.max(1, Math.min(4, os.availableParallelism() - 2)), provider: "cpu", debug: 0 },
          decodingMethod: "greedy_search", enableEndpoint: false,
        });
        send({ type: "loaded", ms: Math.round(performance.now() - started) });
      } catch { send({ type: "failed" }); }
    } else if (m.type === "begin") stream = recognizer?.createStream();
    else if (m.type === "drop") stream = undefined;
    else if (m.type === "feed") hear(m.id, into => {
      const pcm = m.pcm, samples = new Float32Array(pcm.length >> 1), view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
      pcm.fill(0);
      into.acceptWaveform({ sampleRate: RATE, samples }); samples.fill(0);
    });
    else if (m.type === "finish") { hear(m.id, into => { into.acceptWaveform({ sampleRate: RATE, samples: TAIL }); into.inputFinished(); }); stream = undefined; }
  });
}
