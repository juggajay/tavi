// Live words while he speaks a message. The microphone, read by a small sound processor (live-words.worklet.ts) as
// 16 kHz mono 16-bit pieces of 100 ms, goes over a WebSocket to the PC, which answers with every word so far
// (src/hq/dictation-live.ts). Only a draft and only an extra: anything that goes wrong stops it without a word, and
// the clip written up when he stops carries on exactly as before.
import worklet from "./live-words.worklet?worker&url";

const END = JSON.stringify({ type: "end" });

export function liveWords(stream: MediaStream, draft: (text: string) => void) {
  let socket: WebSocket | undefined, sound: AudioContext | undefined, waiting: ArrayBuffer[] = [];
  let done = false, finishing = false, letGo: ReturnType<typeof setTimeout> | undefined;
  /** Stops reading the microphone (the clip's recorder has its own hold on it). */
  const quiet = () => { const context = sound; sound = undefined; void context?.close().catch(() => {}); };
  const drop = () => { done = true; quiet(); waiting = []; clearTimeout(letGo); try { socket?.close(); } catch { /* already closed */ } };
  const send = (piece: ArrayBuffer) => {
    if (done || finishing || !socket) return;
    if (socket.readyState === WebSocket.CONNECTING) { if (waiting.length < 50) waiting.push(piece); return; }
    // A link that falls far behind gives up the draft rather than show words long after they were said.
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 256 * 1024) return drop();
    socket.send(piece);
  };
  try {
    const open = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/hq/dictation/live`);
    socket = open;
    open.onopen = () => {
      if (done) return;
      for (const piece of waiting) open.send(piece);
      waiting = [];
      if (finishing) open.send(END);
    };
    open.onmessage = event => {
      if (done) return;
      let message: { type?: unknown; text?: unknown } | undefined;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (message?.type === "draft" && typeof message.text === "string") draft(message.text);
    };
    open.onclose = open.onerror = () => drop();
  } catch { drop(); }
  void (async () => {
    if (done) return;
    const context = new AudioContext(); sound = context;
    // A browser that will not start sound here (no tap it counts) leaves this waiting: give up after a second.
    await Promise.race([context.resume(), new Promise(resolve => setTimeout(resolve, 1000))]);
    if (done || finishing) return;
    if (context.state !== "running") return drop();
    await context.audioWorklet.addModule(worklet);
    if (done || finishing) return;
    const reader = new AudioWorkletNode(context, "live-words", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit", channelInterpretation: "speakers" });
    reader.port.onmessage = event => send(event.data as ArrayBuffer);
    // (it writes nothing out; joined to the output only so every browser keeps it running)
    context.createMediaStreamSource(stream).connect(reader).connect(context.destination);
  })().catch(() => { if (!finishing) drop(); });
  return {
    /** He stopped: the last words come back, then the PC closes the socket (or is let go after three seconds). */
    finish() {
      if (done || finishing) return;
      finishing = true; quiet();
      if (socket?.readyState === WebSocket.OPEN) socket.send(END);
      else if (socket?.readyState !== WebSocket.CONNECTING) return drop();
      letGo = setTimeout(drop, 3000);
    },
    /** No more drafts: cancelled, or the written-up words are in. */
    drop,
  };
}
