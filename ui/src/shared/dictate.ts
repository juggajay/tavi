type State = "idle" | "recording" | "working" | "empty";
type Hooks = { state: (state: State, placeholder?: string) => void; words: (text: string) => void; error: (text: string) => void };

/** The stream was asked for in the tap, before this module was loaded. */
export function dictate(stream: MediaStream, hooks: Hooks, signal: AbortSignal) {
  let recorder: MediaRecorder | undefined, chunks: Blob[] = [], size = 0, discarded = false;
  let timer: ReturnType<typeof setInterval> | undefined, empty: ReturnType<typeof setTimeout> | undefined;
  const release = () => { stream.getTracks().forEach(track => track.stop()); clearInterval(timer); };
  const close = () => { discarded = true; chunks = []; stop(); clearTimeout(empty); document.removeEventListener("visibilitychange", hidden); };
  const fail = (text: string) => { close(); if (!signal.aborted) { hooks.state("idle"); hooks.error(text); } };
  const stop = () => { if (recorder?.state === "recording") recorder.stop(); release(); };
  const hidden = () => { if (document.hidden) stop(); };
  signal.addEventListener("abort", close, { once: true });
  if (signal.aborted) { close(); return { stop }; }
  document.addEventListener("visibilitychange", hidden);
  try {
    const type = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg"].find(type => MediaRecorder.isTypeSupported(type));
    if (!type) throw new Error();
    recorder = new MediaRecorder(stream, { mimeType: type });
    recorder.ondataavailable = event => {
      if (discarded) return;
      size += event.data.size;
      if (size > 8 * 1024 * 1024) { fail("That sound clip is too large. Try a shorter message."); return; }
      if (event.data.size) chunks.push(event.data);
    };
    recorder.onerror = () => fail("The microphone could not record that message. Try again.");
    recorder.onstop = () => {
      release(); document.removeEventListener("visibilitychange", hidden);
      if (discarded || signal.aborted) return;
      const clip = new Blob(chunks, { type }); chunks = [];
      hooks.state("working", "Writing it down…");
      void (async () => {
        try {
          const response = await fetch("/api/hq/dictation", { method: "POST", headers: { "Content-Type": type }, body: clip, signal });
          const value = await response.json();
          if (signal.aborted || discarded) return;
          if (!response.ok) { fail(typeof value.error === "string" ? value.error : "That message could not be written down. Try again."); return; }
          const text = typeof value.text === "string" ? value.text.trim() : "";
          if (text) { hooks.words(text); hooks.state("idle"); }
          else { hooks.state("empty", "I didn't catch that."); empty = setTimeout(() => { if (!signal.aborted) hooks.state("idle"); }, 3000); }
        } catch { if (!signal.aborted) fail("Couldn't reach the PC. Check it is on and try again."); }
      })();
    };
    const started = Date.now();
    const tick = () => {
      const seconds = Math.floor((Date.now() - started) / 1000);
      if (seconds >= 180) { stop(); return; }
      hooks.state("recording", `Listening… ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);
    };
    recorder.start(1000); tick(); timer = setInterval(tick, 250);
    if (document.hidden) stop();
  } catch { fail("The microphone could not record that message. Try again."); }
  return { stop };
}
