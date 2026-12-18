// Telling voices apart on a call (a trial; the PC's side is src/voices/voices.ts). Loaded only when the PC asks, after
// the owner has asked a bot to tell voices apart: a second copy of the call's microphone goes to the PC, read through
// the call's own sound (an iPhone starts sound only from a tap, and the call's was started by his) by the live words'
// sound processor, as 16 kHz mono 16-bit pieces of 100 ms. Each piece goes after the phone's time it arrived (8 bytes),
// so the PC can place it even after a pause. The call itself is not touched: anything that goes wrong only stops the copy.
import worklet from "./live-words.worklet?worker&url";

export function sendVoices(mic: MediaStream, context: AudioContext, key: string): () => void {
  let done = false, socket: WebSocket | undefined, node: AudioWorkletNode | undefined, source: MediaStreamAudioSourceNode | undefined;
  const track = mic.getAudioTracks()[0];
  const stop = () => {
    if (done) return;
    done = true;
    track?.removeEventListener("ended", stop);
    if (node) node.port.onmessage = null;
    try { source?.disconnect(); node?.disconnect(); } catch { /* already gone */ }
    try { socket?.close(); } catch { /* already closed */ }
  };
  try {
    socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/hq/voices/live?key=${encodeURIComponent(key)}`);
    socket.onclose = socket.onerror = () => stop();
  } catch { stop(); return stop; }
  track?.addEventListener("ended", stop);
  void (async () => {
    await context.audioWorklet.addModule(worklet);
    if (done) return;
    const reader = new AudioWorkletNode(context, "live-words", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit", channelInterpretation: "speakers" });
    node = reader;
    reader.port.onmessage = (event) => {
      const piece = event.data as ArrayBuffer, at = performance.now();
      if (done || socket?.readyState !== WebSocket.OPEN) return;
      // A link far behind gives up the copy: the call matters more than the names.
      if (socket.bufferedAmount > 512 * 1024) return stop();
      const out = new Uint8Array(8 + piece.byteLength);
      new DataView(out.buffer).setFloat64(0, at, true);
      out.set(new Uint8Array(piece), 8);
      socket.send(out);
    };
    // (it writes nothing out; joined to the output only so every browser keeps it running)
    source = context.createMediaStreamSource(mic);
    source.connect(reader).connect(context.destination);
  })().catch(stop);
  return stop;
}
