// Live voice: OpenAI gpt-live-1 over WebRTC, the session made by the gateway (POST /api/session). Ported from the
// original phone page (web/index.html "live voice") with the same behaviour:
//   - the microphone is asked for first, inside the tap, before any other await (an iPhone rule)
//   - the data channel carries session.input_transcript.delta (what was heard), session.output_transcript.delta
//     (what it says), session.delegation.created (the brain is on it), session.closed, error
//   - speaking is detected from the reply audio level (above 0.03), back to listening 0.7 s after it goes quiet
//   - tapping again mutes and unmutes (session.input_audio.mute / unmute and the mic track)
//   - it hangs up after 120 s with nothing happening (unless the brain is busy), and on a failed or closed connection
//   - hanging up sends session.close, closes the connection, stops the mic, and tells the gateway (/api/session/close)
// New: the session is started with this app's client id, so voice turns are tagged with this device.
// Stage 18.1: while a round table is on, the call's own voice is muted here (muteVoice); the table's lines are played by
// the app. The voice service has no way to switch its voice off from the server, and its guide says required silence is
// for the app's own playback to enforce.
// 20 December 2026: a rising chime when the call can hear him (its data channel open, not just the answer to the
// offer), and again when it comes back from reconnecting; a falling one whenever a call that had come online ends. His
// own microphone has an analyser of its own (never connected to the speakers), handed out as onMicLevel, 0 to 1. The
// chimes (call-sounds.ts) are fetched as a call starts, not with the app.

import type { ClientCallControl } from "../../../../src/shared/protocol.js";

export type VoiceState = "off" | "connecting" | "listening" | "muted" | "thinking" | "speaking" | "reconnecting" | "tap";
type Handlers = {
  onState: (s: VoiceState) => void;
  onHeard: (text: string) => void;
  onSaid: (text: string) => void;
  onLevel?: (level: number) => void;
  /** His voice, 0 to 1, as the call hears it: 0 whenever the call can't (muted, tap to talk closed, reconnecting, none). */
  onMicLevel?: (level: number) => void;
  onEnded: (message?: string) => void;
  onControl?: (message: ClientCallControl) => void;
};

const IDLE_HANGUP_S = 120;
const now = () => performance.now() / 1000;

export function askedTapToTalk(text: string): boolean | null {
  const match = /^(?:(?:hey|ok|okay)\s+\w+[,\s]+)?(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:turn|switch|put)\s+(?:(on|off)\s+(?:the\s+)?tap[ -]to[ -]talk|(?:the\s+)?tap[ -]to[ -]talk\s+(on|off))(?:\s+(?:please|for me|now|thanks))*[.!?]?$/i.exec(text.trim());
  return match ? (match[1] ?? match[2]).toLowerCase() === "on" : null;
}

export function createVoice(clientId: string, h: Handlers, bot?: string) {
  const remoteAudio = new Audio();
  remoteAudio.autoplay = true;
  let pc: RTCPeerConnection | null = null,
    dc: RTCDataChannel | null = null,
    mic: MediaStream | null = null;
  let live: "off" | "connecting" | "on" = "off";
  let session = "", generation = 0, tapMode = false, inputOpen = false, firstTurn = false;
  let stopped = false, playback = false, progress = "";
  let inputHadWords = false;
  let emptyTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let muted = false,
    brainBusy = false,
    soundOn = true,
    /** The call's own voice is silenced (Stage 18.1): a round table is on and its lines are played by the app, so the
     * call's voice is never heard there, its words aren't shown and its sound doesn't move Pebble's mouth. */
    voiceOff = false;
  const applySound = () => {
    remoteAudio.muted = !soundOn || voiceOff || stopped;
  };
  let audioCtx: AudioContext | null = null,
    analyser: AnalyserNode | null = null,
    buf: Float32Array<ArrayBuffer> | null = null;
  let micSource: MediaStreamAudioSourceNode | null = null,
    micAnalyser: AnalyserNode | null = null,
    micBuf: Float32Array<ArrayBuffer> | null = null;
  /** This call came online (the online chime's moment), so its end has a chime too; and when the last chime is done. */
  let online = false,
    chimeUntil = 0,
    chimed: Promise<void> = Promise.resolve();
  let sounds: Promise<{ chime: (ctx: BaseAudioContext, kind: "online" | "ended") => number } | null> | null = null;
  let lastVoice = 0,
    lastActivity = 0,
    state: VoiceState = "off";
  let userLine = "",
    userAt = 0,
    botLine = "",
    botAt = 0;
  let wake: { release: () => Promise<void> } | null = null;

  const set = (s: VoiceState) => {
    if (state === s) return;
    state = s;
    h.onState(s);
  };
  const resting = (): VoiceState => tapMode ? inputOpen ? "listening" : "tap" : muted ? "muted" : "listening";
  const control = (action: ClientCallControl["action"], more: Partial<ClientCallControl> = {}) => {
    if (session) h.onControl?.({ type: "call_control", session, action, ...more });
  };
  function clearEmpty() { clearTimeout(emptyTimer); emptyTimer = undefined; }
  function applyMic() {
    mic?.getAudioTracks().forEach(track => { track.enabled = tapMode ? inputOpen : !muted; });
  }
  function openInput() {
    if (live !== "on") return;
    inputOpen = true;
    inputHadWords = false;
    userLine = "";
    userAt = 0;
    firstTurn = false;
    muted = false;
    applyMic();
    sendLive({ type: "session.input_audio.unmute" });
    control("open");
    lastActivity = now();
    set("listening");
    clearEmpty();
    emptyTimer = setTimeout(() => closeInput(), 8000);
  }
  function closeInput() {
    clearEmpty();
    if (!inputOpen) return;
    inputOpen = false;
    firstTurn = false;
    applyMic();
    sendLive({ type: "session.input_audio.mute" });
    control("finish");
    if (inputHadWords) brainBusy = true;
    set(brainBusy && !stopped ? "thinking" : resting());
  }

  function hookAnalyser(stream: MediaStream) {
    try {
      audioCtx = audioCtx || new AudioContext();
      const src = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      buf = new Float32Array(analyser.fftSize);
      src.connect(analyser);
    } catch (e) {
      console.warn("analyser unavailable", e);
    }
  }
  function readLevel(a = analyser, b = buf) {
    if (!a || !b) return 0;
    a.getFloatTimeDomainData(b);
    let sum = 0;
    for (let i = 0; i < b.length; i++) sum += b[i] * b[i];
    return Math.sqrt(sum / b.length);
  }
  /** His microphone, measured on its own: never connected to the speakers. */
  function hookMic(stream: MediaStream) {
    try {
      micSource?.disconnect();
      micSource = audioCtx!.createMediaStreamSource(stream);
      micAnalyser = audioCtx!.createAnalyser();
      micAnalyser.fftSize = 1024;
      micBuf = new Float32Array(micAnalyser.fftSize);
      micSource.connect(micAnalyser);
    } catch {
      micSource = micAnalyser = null;
    }
  }
  /** His voice as 0 to 1: -50 dB (a quiet room) is nothing, -20 dB (speaking to the phone) is all. */
  function micLevel() {
    const hearing = live === "on" && state !== "reconnecting" && (tapMode ? inputOpen : !muted);
    const rms = hearing ? readLevel(micAnalyser, micBuf) : 0;
    return rms > 0 ? Math.min(1, Math.max(0, (20 * Math.log10(rms) + 50) / 30)) : 0;
  }
  function sound(kind: "online" | "ended") {
    const ctx = audioCtx;
    if (!soundOn || !ctx || !sounds) return;
    chimed = sounds.then(m => { if (m) chimeUntil = Math.max(chimeUntil, m.chime(ctx, kind)); });
  }
  function waitIce(conn: RTCPeerConnection) {
    if (conn.iceGatheringState === "complete") return Promise.resolve();
    return new Promise<void>((res) => {
      const t = setTimeout(res, 2500);
      conn.addEventListener("icegatheringstatechange", () => {
        if (conn.iceGatheringState === "complete") {
          clearTimeout(t);
          res();
        }
      });
    });
  }
  function sendLive(evt: Record<string, unknown>) {
    if (dc?.readyState === "open") dc.send(JSON.stringify({ event_id: `c_${Date.now().toString(36)}`, ...evt }));
  }
  /** The call can hear once its link is really up. The answer from the server comes a second or two before that, and
   * words said in between were lost while the screen already showed it listening. Waits only while the link says it
   * is still connecting, and never more than four seconds. */
  function linkUp(conn: RTCPeerConnection, channel: RTCDataChannel) {
    if (channel.readyState !== "connecting") return Promise.resolve();
    return new Promise<void>((res) => {
      const t = setTimeout(res, 4000);
      const done = () => {
        clearTimeout(t);
        res();
      };
      channel.addEventListener("open", done);
      conn.addEventListener("connectionstatechange", () => {
        if (["failed", "closed"].includes(conn.connectionState)) done();
      });
    });
  }

  async function start(options: { firstTurn?: boolean } = {}) {
    if (live !== "off") return;
    const attempt = ++generation;
    session = "";
    stopped = playback = brainBusy = muted = false;
    inputHadWords = false;
    progress = "";
    userLine = botLine = "";
    userAt = botAt = 0;
    firstTurn = tapMode && options.firstTurn === true;
    inputOpen = !tapMode || firstTurn;
    applySound();
    live = "connecting";
    set("connecting");
    try {
      const began = performance.now();
      // iPhone: ask for the mic first, inside the tap, before any other await.
      const micRequest = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      audioCtx = audioCtx || new AudioContext();
      audioCtx.resume().catch(() => {});
      sounds ??= import("../../shared/call-sounds.js").catch(() => null);
      const stream = await micRequest;
      if (attempt !== generation) { stream.getTracks().forEach(track => track.stop()); return; }
      mic = stream;
      applyMic();
      hookMic(stream);
      const micMs = Math.round(performance.now() - began);
      pc = new RTCPeerConnection();
      pc.addEventListener("track", (e) => {
        const stream = e.streams[0] || new MediaStream([e.track]);
        remoteAudio.srcObject = stream;
        applySound();
        remoteAudio.play().catch(() => {});
        hookAnalyser(stream);
      });
      for (const t of mic.getAudioTracks()) pc.addTrack(t, mic);
      dc = pc.createDataChannel("oai-events");
      dc.addEventListener("message", (ev) => {
        try {
          onLive(JSON.parse(ev.data));
        } catch {}
      });
      pc.addEventListener("connectionstatechange", () => {
        if (attempt !== generation || !pc) return;
        if (["failed", "closed"].includes(pc.connectionState)) return hangUp("Lost the voice connection. Tap me to reconnect.");
        if (pc.connectionState === "disconnected") {
          set("reconnecting");
          clearTimeout(reconnectTimer);
          reconnectTimer = setTimeout(() => hangUp("Lost the voice connection. Tap me to reconnect."), 15000);
        } else if (pc.connectionState === "connected" && state === "reconnecting") {
          clearTimeout(reconnectTimer);
          set(playback ? "speaking" : brainBusy && !stopped ? "thinking" : resting());
          // back: it can hear him again (not over a round table's lines, which play through this same sound)
          if (online && !voiceOff) sound("online");
        }
      });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitIce(pc);
      if (attempt !== generation || !pc) return;
      const iceMs = Math.round(performance.now() - began) - micMs;
      const r = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sdp: pc.localDescription!.sdp, client_id: clientId, bot, mic_ms: micMs, ice_ms: iceMs }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || `Voice session failed (${r.status})`);
      if (attempt !== generation || !pc) return;
      session = typeof data.session?.id === "string" ? data.session.id : "";
      await pc.setRemoteDescription({ type: "answer", sdp: data.transport.sdp });
      const channel = dc;
      await linkUp(pc, channel);
      if (attempt !== generation || !pc) return;
      live = "on";
      muted = false;
      lastActivity = now();
      applyMic();
      control("mode", { enabled: tapMode, firstTurn });
      if (tapMode && !inputOpen) sendLive({ type: "session.input_audio.mute" });
      if (tapMode && inputOpen) { clearEmpty(); emptyTimer = setTimeout(() => closeInput(), 8000); }
      document.dispatchEvent(new Event("call-input"));
      set(resting());
      // The chime says "I can hear you now": the call's data channel is open, so the link that carries his voice is up
      // (it opens over the same secure link as the sound). Not when the server's answer came back, which is a second or
      // two earlier; and if the four-second wait above ran out first, the chime waits for the channel to open.
      const hearing = () => { if (attempt !== generation || online) return; online = true; sound("online"); };
      if (channel.readyState === "open") hearing();
      else channel.addEventListener("open", hearing);
      try {
        wake = await (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release: () => Promise<void> }> } }).wakeLock?.request("screen") ?? null;
      } catch {}
    } catch (err) {
      if (attempt !== generation) return;
      console.warn(err);
      const e = err as Error;
      hangUp(e.name === "NotAllowedError" ? "I can't hear you. Check the microphone is allowed: Settings, then your browser, then Microphone." : e.message || "Could not start the voice.");
    }
  }

  function hangUp(message?: string) {
    ++generation;
    clearEmpty();
    clearTimeout(reconnectTimer);
    try {
      if (dc?.readyState === "open") dc.send(JSON.stringify({ type: "session.close", event_id: "close" }));
    } catch {}
    try {
      const connection = pc;
      pc = null;
      connection?.close();
    } catch {}
    mic?.getTracks().forEach((t) => t.stop());
    remoteAudio.srcObject = null;
    pc = dc = mic = null;
    analyser = null;
    try { micSource?.disconnect(); } catch {}
    micSource = micAnalyser = null;
    h.onLevel?.(0);
    h.onMicLevel?.(0);
    // a call that had come online ends, whatever ended it: the falling chime (a round table, if one was on, is hushed
    // as the call ends just below, so the two never play over each other)
    if (online) sound("ended");
    online = false;
    // (naming its own call: if another start has already replaced it, the call now live is left alone)
    if (live !== "off") fetch("/api/session/close", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(session ? { session } : {}) }).catch(() => {});
    live = "off";
    session = "";
    playback = false;
    wake?.release().catch(() => {});
    wake = null;
    set("off");
    h.onEnded(message);
  }

  function setMuted(m: boolean) {
    if (tapMode) return;
    muted = m;
    sendLive({ type: m ? "session.input_audio.mute" : "session.input_audio.unmute" });
    applyMic();
    if (state !== "thinking" && state !== "speaking") set(m ? "muted" : "listening");
  }

  function onLive(e: { type: string; delta?: string; reason?: string }) {
    const t = now();
    if (e.type === "session.input_transcript.delta") {
      if (tapMode && (!inputOpen || (!inputHadWords && !e.delta?.trim()))) return;
      lastActivity = t;
      clearEmpty();
      inputHadWords = true;
      if (stopped) { botLine = ""; botAt = 0; }
      stopped = false;
      applySound();
      document.dispatchEvent(new Event("call-input"));
      if (t - userAt > 1.5) userLine = "";
      userLine += e.delta || "";
      userAt = t;
      h.onHeard(userLine.trim());
    } else if (e.type === "session.output_transcript.delta") {
      lastActivity = t;
      if (t - botAt > 1.5) botLine = "";
      botLine += e.delta || "";
      botAt = t;
      if (!voiceOff && !stopped) h.onSaid(botLine.trim());
    } else if (e.type === "session.delegation.created") {
      if (tapMode && inputOpen && !firstTurn) return;
      brainBusy = true;
      if (tapMode && firstTurn) {
        inputOpen = firstTurn = false;
        clearEmpty();
        applyMic();
        sendLive({ type: "session.input_audio.mute" });
      }
      if (!stopped && state !== "reconnecting") set("thinking");
    } else if (e.type === "session.closed") {
      hangUp(e.reason === "expired" ? "Session timed out. Tap me to start again." : undefined);
    } else if (e.type === "error") {
      console.warn("live error", e);
    }
  }

  // Speaking detection, mouth level and idle hang-up
  const levelTimer = setInterval(() => {
    if (live !== "on") return;
    h.onMicLevel?.(micLevel());
    if (state === "reconnecting") { h.onLevel?.(0); return; }
    const lvl = voiceOff || stopped ? 0 : readLevel();
    h.onLevel?.(lvl);
    const t = now();
    if (lvl > 0.03) {
      lastVoice = t;
      lastActivity = t;
      if (state !== "speaking") set("speaking");
    } else if (!playback && state === "speaking" && t - lastVoice > 0.7) {
      set(brainBusy && !stopped ? "thinking" : resting());
    }
    if (!brainBusy && t - lastActivity > IDLE_HANGUP_S) hangUp("Hung up to save credit. Tap me to start again.");
  }, 80);

  // A locked phone or a hidden tab: the wake lock is dropped by the browser; take it again when back.
  const visibleAgain = async () => {
    if (!document.hidden && live === "on" && !wake) {
      try {
        wake = (await (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release: () => Promise<void> }> } }).wakeLock?.request("screen")) ?? null;
      } catch {}
    }
  };
  document.addEventListener("visibilitychange", visibleAgain);
  const externalPlayback = (event: Event) => {
    if (live !== "on" || stopped) return;
    playback = (event as CustomEvent<boolean>).detail;
    set(playback ? "speaking" : brainBusy ? "thinking" : resting());
  };
  document.addEventListener("call-playback", externalPlayback);

  return {
    get state() {
      return state;
    },
    get on() {
      return live !== "off";
    },
    get muted() {
      return muted;
    },
    get tapToTalk() { return tapMode; },
    get inputOpen() { return inputOpen; },
    get outputStopped() { return stopped; },
    get progress() { return progress; },
    setTapToTalk(on: boolean) {
      if (tapMode === on) return;
      tapMode = on;
      inputOpen = !on;
      firstTurn = false;
      clearEmpty();
      applyMic();
      if (live === "on") {
        sendLive({ type: on ? "session.input_audio.mute" : "session.input_audio.unmute" });
        control("mode", { enabled: on });
        if (state !== "speaking" && state !== "thinking") set(resting());
        else h.onState(state);
      }
    },
    stop() {
      if (live !== "on") return;
      stopped = true;
      brainBusy = false;
      playback = false;
      applySound();
      control("stop");
      document.dispatchEvent(new Event("call-stop"));
      set(resting());
    },
    working(busy: boolean, words = "") {
      brainBusy = busy;
      const changed = progress !== words;
      progress = words;
      if (live !== "on" || stopped || state === "speaking" || state === "reconnecting" || (tapMode && inputOpen)) return;
      const next = busy ? "thinking" : resting();
      if (state === next && changed) h.onState(state);
      else set(next);
    },
    /** The call's sound, started from the tap (Stage 17.3: the round table's lines are played through it). */
    get audioContext() {
      return audioCtx;
    },
    /** The call's microphone (telling voices apart sends a copy of it: shared/voices.ts). */
    get mic() { return mic; },
    /** Tap: start the call, or mute/unmute during one. */
    tap() {
      if (live === "off") return void start();
      if (live === "on" && state !== "reconnecting") {
        if (tapMode) { if (inputOpen) closeInput(); else openInput(); }
        else setMuted(!muted);
      }
    },
    start,
    end: (message?: string) => hangUp(message),
    destroy() {
      hangUp();
      clearInterval(levelTimer);
      document.removeEventListener("visibilitychange", visibleAgain);
      document.removeEventListener("call-playback", externalPlayback);
      // (the sound is kept until the ending chime has played)
      const ctx = audioCtx;
      void chimed.then(() => {
        const left = ctx ? chimeUntil - ctx.currentTime : 0;
        if (left > 0) setTimeout(() => void ctx?.close(), left * 1000 + 50);
        else void ctx?.close();
      });
    },
    /** The brain finished (or failed) a turn the voice handed it. */
    brainDone() {
      brainBusy = false;
      progress = "";
      if (state === "thinking") set(resting());
    },
    setSound(on: boolean) {
      soundOn = on;
      applySound();
    },
    /** A round table is on (true) or over (false): the call's own voice is muted on this device meanwhile (Stage 18.1). */
    muteVoice(off: boolean) {
      voiceOff = off;
      applySound();
    },
    /** For the checks: is the call's own sound muted on this device (a round table, or the sound off)? */
    get voiceMuted() {
      return remoteAudio.muted;
    },
  };
}
export type Voice = ReturnType<typeof createVoice>;

/* ---------- the phone's own voice, for typed replies when no call is on (as the original page did) ---------- */
let ttsVoice: SpeechSynthesisVoice | null = null;
const synth = typeof speechSynthesis !== "undefined" ? speechSynthesis : null;
function pickVoice() {
  if (!synth) return;
  const vs = synth.getVoices().filter((v) => v.lang && v.lang.toLowerCase().startsWith("en"));
  const score = (v: SpeechSynthesisVoice) => (v.lang === "en-AU" ? 40 : v.lang.startsWith("en-GB") ? 25 : 10) + (/natural|online|neural/i.test(v.name) ? 20 : 0);
  ttsVoice = vs.sort((a, b) => score(b) - score(a))[0] || null;
}
if (synth) {
  pickVoice();
  synth.addEventListener?.("voiceschanged", pickVoice);
}
/** Say it with the device's voice; resolves when done (or after a time limit). */
export function speakLocal(text: string, soundOn: boolean): Promise<void> {
  return new Promise((resolve) => {
    const est = Math.max(1300, text.split(/\s+/).length * 340);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    if (soundOn && synth) {
      try {
        const u = new SpeechSynthesisUtterance(text);
        if (ttsVoice) u.voice = ttsVoice;
        u.rate = 1.03;
        u.onend = finish;
        u.onerror = finish;
        synth.cancel();
        synth.speak(u);
        setTimeout(finish, est + 4000);
      } catch {
        setTimeout(finish, est);
      }
    } else setTimeout(finish, est);
  });
}
export const stopLocal = () => synth?.cancel();
