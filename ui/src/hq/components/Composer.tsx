import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TeamBot } from "../types";
import { request } from "../lib/api";
import { useStore, set, socketId, reportError, sendSocket } from "../store";
import { fixtureMode } from "../dev/fixtures";
import { createVoice, type Voice } from "../lib/voice";
import { callWord } from "../../shared/callbar";
import { Icon } from "./Icon";
import { presence } from "../lib/presence";
import { Phone } from "lucide-react";
import { drafts } from "../lib/drafts";
import { BotAvatar } from "../avatar/BotAvatar";
import { micHost, showMic } from "../../shared/mic-meter";
import { botColour, micState } from "../lib/mic";
/** chip: what is picked in the project space, shown in the box with a way to let it go (it goes with the next message). */
export function Composer({ bot, running, chip }: { bot: TeamBot; running: boolean; chip?: { text: string; clear: () => void } | null }) {
  const [text, edit] = useState(drafts.get(bot.id) ?? ""), [sending, busy] = useState(false);
  const [dictationReady, readyDictation] = useState(false), [dictationLive, liveDictation] = useState(false), [dictationState, dictationStateSet] = useState("idle"), [dictationPlaceholder, placeholderSet] = useState<string>();
  const dictation = useRef<ReturnType<typeof import("../../shared/dictate").dictate>>(), dictationAbort = useRef<AbortController>(), focusWords = useRef(false), caretAt = useRef<number | null>(null);
  useEffect(() => { let active = true; void fetch("/api/hq/dictation").then(r => r.ok ? r.json() : null).then(value => { if (active) { readyDictation(value?.ready === true); liveDictation(value?.live === true); } }).catch(() => {}); return () => { active = false; }; }, []);
  useEffect(() => { dictationStateSet("idle"); placeholderSet(undefined); return () => { dictationAbort.current?.abort(); }; }, [bot.id]);
  const draft = useStore(s => s.composeDraft);
  useEffect(() => { if (draft?.bot === bot.id) { edit(draft.text); set({ composeDraft: null }); input.current?.focus(); } }, [draft, bot.id]);
  const input = useRef<HTMLTextAreaElement>(null), voice = useRef<Voice | null>(null), meter = useRef<HTMLSpanElement>(null);
  const safety = useStore(s => s.safety.level), call = useStore(s => s.call);
  useEffect(() => { if (call) { dictationAbort.current?.abort(); dictationStateSet("idle"); placeholderSet(undefined); } }, [call]);
  // his voice, beside her face in the call bar (shared/mic-meter.ts)
  useEffect(() => (call && meter.current ? micHost(meter.current) : undefined), [!!call]);
  const chatBusy = useStore(s => presence(s.live[bot.id] ? { ...s.live[bot.id], work: [] } : undefined).busy);
  useEffect(() => () => { voice.current?.destroy(); set({ call: null }); }, [bot.id]);
  useEffect(() => { if (safety !== "open") { voice.current?.end(); set({ call: null }); } }, [safety]);
  useEffect(() => { const closed = (e: Event) => { if (voice.current?.on) voice.current.end((e as CustomEvent<string>).detail || undefined); }; addEventListener("tavi:call-closed", closed); return () => removeEventListener("tavi:call-closed", closed); }, []);
  // Telling voices apart on this call (src/voices/voices.ts): a copy of the call's microphone goes to the PC, once asked.
  useEffect(() => {
    let off: (() => void) | undefined, turn = 0;
    const changed = (e: Event) => {
      const { on, key } = (e as CustomEvent<{ on: boolean; key: string }>).detail, mine = ++turn, mic = voice.current?.mic, context = voice.current?.audioContext;
      off?.(); off = undefined;
      if (on && key && mic && context && voice.current?.on) void import("../../shared/voices").then(v => { if (mine === turn) off = v.sendVoices(mic, context, key); }).catch(() => {});
    };
    addEventListener("tavi:voices", changed);
    return () => { removeEventListener("tavi:voices", changed); turn++; off?.(); };
  }, []);
  useEffect(() => { if (!chatBusy) voice.current?.brainDone(); }, [chatBusy]);
  useEffect(() => { drafts.set(bot.id, text); }, [bot.id, text]);
  useLayoutEffect(() => { if (input.current) { input.current.style.height = "0px"; input.current.style.height = `${Math.min(200, input.current.scrollHeight)}px`; } }, [text]);
  useLayoutEffect(() => {
    const at = caretAt.current ?? text.length; caretAt.current = null;
    if (focusWords.current && input.current) { focusWords.current = false; input.current.focus(); input.current.setSelectionRange(at, at); }
    // (a live draft moves his caret only while he is in the box, and never brings the keyboard up)
    else if (at !== text.length && input.current && document.activeElement === input.current) input.current.setSelectionRange(at, at);
  }, [text]);
  const speak = () => {
    if (call || !dictationReady) return;
    if (dictationState === "recording") { dictation.current?.stop(); return; }
    dictationAbort.current?.abort(); const controller = new AbortController(); dictationAbort.current = controller;
    dictationStateSet("starting");
    let stream: Promise<MediaStream>, acquired: MediaStream | undefined;
    try { stream = navigator.mediaDevices.getUserMedia({ audio: true }); } catch { stream = Promise.reject(new Error()); }
    controller.signal.addEventListener("abort", () => acquired?.getTracks().forEach(track => track.stop()), { once: true });
    void stream.then(value => { acquired = value; if (controller.signal.aborted) value.getTracks().forEach(track => track.stop()); }, () => {});
    void Promise.all([import("../../shared/dictate"), stream]).then(([module, value]) => {
      if (controller.signal.aborted) { value.getTracks().forEach(track => track.stop()); return; }
      // Live words go in as he speaks (words-box.ts says where); the written-up words then take their place. The box
      // is read from the page, which always shows the latest words by the time a draft or the written-up words arrive.
      const box = module.wordsBox(), now = () => input.current?.value ?? text;
      const put = (next: { value: string; caret: number | null }, focus: boolean) => {
        // (the same words again would not draw the box again, so the caret is placed here)
        if (next.value === now()) { if (focus) input.current?.focus(); if (next.caret !== null && document.activeElement === input.current) input.current?.setSelectionRange(next.caret, next.caret); return; }
        focusWords.current = focus; caretAt.current = next.caret; edit(next.value);
      };
      dictation.current = module.dictate(value, {
        state: (state, placeholder) => { if (!controller.signal.aborted) { dictationStateSet(state); placeholderSet(placeholder); } },
        ...(dictationLive ? { draft: (words: string) => {
          const focused = !!input.current && document.activeElement === input.current;
          const next = box.draft(now(), words, focused ? input.current!.selectionEnd : null);
          if (next) put(next, false);
        } } : {}),
        words: words => put(box.final(now(), words), true),
        error: words => reportError(new Error(words)),
      }, controller.signal);
    }).catch(() => {
      void stream.then(value => value.getTracks().forEach(track => track.stop()), () => {});
      if (!controller.signal.aborted) { dictationStateSet("idle"); reportError(new Error("The microphone is switched off for this page.")); }
    });
  };
  const send = async () => {
    if (!text.trim() || sending || safety === "paused" || safety === "killed") return;
    const submitted = text;
    busy(true);
    try {
      await request(`/bots/${encodeURIComponent(bot.id)}/messages`, "POST", { text: submitted.trim(), client_id: socketId() });
      if (drafts.get(bot.id) === submitted) drafts.delete(bot.id);
      edit(current => current === submitted ? "" : current);
      set({ setupBot: null });
    }
    catch (error) { reportError(error); }
    finally { busy(false); input.current?.focus(); }
  };
  const startCall = () => {
    if (fixtureMode) { set({ call: { bot: bot.id, state: "Listening" } }); return; }
    if (!voice.current) voice.current = createVoice(socketId(), { onState: state => set({ call: state === "off" ? null : { bot: bot.id, state } }), onHeard: () => {}, onSaid: () => {}, onMicLevel: showMic, onControl: sendSocket, onEnded: message => { set({ call: null }); if (message) reportError(new Error(message)); } }, bot.id);
    void voice.current.start();
  };
  return <>{call && <div className="voice-call-bar" role="status" data-mic={micState(call.state)} style={{ "--mic-colour": botColour(bot) } as React.CSSProperties}><span className="voice-call-bar__face" aria-hidden="true"><BotAvatar {...bot.look} size={24} /></span><span className="mic-meter" ref={meter} aria-hidden="true">{[0, 1, 2, 3, 4].map(i => <i key={i}><b /></i>)}</span>On a call with {bot.name}<span className="quiet">{callWord(call.state)}</span><button className="btn btn--secondary btn--sm" aria-label="Stop" onClick={() => { voice.current?.stop(); if (fixtureMode) set({ call: { bot: bot.id, state: "listening" } }); }}>Stop</button><button className="btn btn--secondary btn--sm" onClick={() => { voice.current?.end(); set({ call: null }); }}><Icon name="hangup" />Hang up</button></div>}<div className="composer-area"><div className={`composer${text.includes("\n") ? " is-multiline" : ""}${chip ? " has-chip" : ""}`}>{chip && <div className="composer__chip"><span className="composer__about"><span title={`About: ${chip.text}`}>About: {chip.text}</span><button aria-label="Let go of what is picked" onClick={chip.clear}><Icon name="close" size={12} /></button></span></div>}<div className="composer__left"><button className="composer__btn" aria-label="New conversation" onClick={() => void request(`/bots/${encodeURIComponent(bot.id)}/fresh`, "POST").catch(reportError)}><Icon name="fresh" /></button><textarea ref={input} className="composer__input" rows={1} value={text} onChange={e => edit(e.target.value)} placeholder={dictationPlaceholder ?? `Message ${bot.name}`} aria-label={`Message ${bot.name}`} disabled={!dictationReady && (safety === "paused" || safety === "killed")} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} /></div><div className="composer__right"><button className="composer__btn" aria-label={`Call ${bot.name}`} disabled={safety !== "open" || !!call || ["starting", "recording", "working"].includes(dictationState)} onClick={startCall}><Phone size={16} strokeWidth={1.6} aria-hidden="true" /></button>{dictationReady && !call && <button className="composer__btn composer__dictate" data-state={dictationState} aria-label={dictationState === "recording" ? "Stop recording" : "Speak a message"} disabled={dictationState === "starting" || dictationState === "working"} onClick={speak}><Icon name={dictationState === "recording" ? "stop" : "mic"} /></button>}{running && !text.trim() ? <button className="composer__cta" aria-label="Stop work" onClick={() => void request(`/bots/${encodeURIComponent(bot.id)}/stop`, "POST").catch(reportError)}><Icon name="stop" /></button> : <button className="composer__cta" aria-label="Send message" disabled={sending || !text.trim() || safety === "paused" || safety === "killed"} onClick={() => void send()}><Icon name="arrow_up" /></button>}</div></div></div></>;
}

