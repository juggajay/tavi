// OpenAI gpt-live-1: create a WebRTC session from the browser's SDP offer, then attach a
// server-side "sideband" WebSocket to receive delegation + transcript events and send results.
import WebSocket from "ws";
import { namesLine, voiceCard } from "../profile/voiceCard.js";
import { assistantName } from "../profile/profile.js";
import { sitdownOn } from "../memory/sitdown.js";
import { clients } from "./clients.js";
import type { ClientCallControl } from "../shared/protocol.js";

/** Keep call controls with the call. A phone can replace its app socket after waking. */
export function listenForCallControls(session: string, onControl: (control: ClientCallControl) => void) {
  const listeners = new Map<WebSocket, (raw: WebSocket.RawData) => void>();
  const bind = () => {
    for (const [socket, info] of clients) {
      if (info.v !== 2 || listeners.has(socket)) continue;
      const listener = (raw: WebSocket.RawData) => {
        if (clients.get(socket)?.v !== 2 || raw.toString().length > 2048) return;
        try {
          const message = JSON.parse(raw.toString()) as ClientCallControl;
          if (message.type === "call_control" && message.session === session && ["stop", "mode", "open", "finish"].includes(message.action)) onControl(message);
        } catch {}
      };
      listeners.set(socket, listener);
      socket.on("message", listener);
    }
    for (const [socket, listener] of listeners) if (!clients.has(socket)) { socket.off("message", listener); listeners.delete(socket); }
  };
  bind();
  const timer = setInterval(bind, 100);
  timer.unref();
  return () => { clearInterval(timer); for (const [socket, listener] of listeners) socket.off("message", listener); listeners.clear(); };
}

/** Who the voice is: the name the user gave it, or not named yet (if asked, it says so; the brain invites a name). */
const whoIAm = () => assistantName() ?? "the user's assistant, who hasn't been given a name yet (if asked your name, say they haven't named you yet and can pick one)";

const API = "https://api.openai.com/v1/live/sessions";

/** While the getting-to-know-you sit-down is on, the backend asks the questions, so every answer goes to it. */
export const SITDOWN_VOICE_LINE =
  "Right now the user is in the getting-to-know-you sit-down: generate <|SpawnThinking|> for EVERYTHING the user says, even short answers and small talk. Never answer it yourself.";
/** A photo arrived from the phone mid-call (Stage 8.4): the tick on screen is the acknowledgement; the voice stays quiet. */
export const PHOTO_VOICE_LINE =
  "A photo just came in from the user's phone. You can't see it; the backend can. Say nothing about it on your own. Anything they ask about it: generate <|SpawnThinking|>.";
/** A sketch arrived from the pad mid-call (Stage 8.5): it goes to the backend now, with what you were talking about. */
export const SKETCH_VOICE_LINE =
  "The user just sent a sketch from the sketch pad to explain what you were talking about. You can't see it; the backend can. Generate <|SpawnThinking|> now so the backend looks at it, and don't describe it yourself.";
/** He tapped Show on the pad mid-call: the backend has his screen as a picture, and gets it with his next words. */
export const PAD_SHOWN_VOICE_LINE =
  "The user just tapped Show on the sketch pad, so the backend now has a picture of the pad exactly as it is on their screen. You can't see it; the backend can. Don't describe the drawing or guess at it yourself. Whatever they say next about the drawing: generate <|SpawnThinking|> so the backend looks at that picture.";
/** What the voice is told when a picture arrives mid-call, by kind. */
export const pictureVoiceLine = (kind: "photo" | "sketch" | "pad") => kind === "sketch" ? SKETCH_VOICE_LINE : kind === "pad" ? PAD_SHOWN_VOICE_LINE : PHOTO_VOICE_LINE;
export const SITDOWN_OVER_LINE = "The getting-to-know-you sit-down is over: go back to the delegation policy in your instructions (small talk you can answer yourself again).";

/**
 * One acknowledgement per hand-over, and it's the voice service's automatic one (acknowledgement_delay_ms below): the
 * voice is told to say nothing itself when it hands over. Stage 10.2 tried both ways over 20 hand-overs each: told to say
 * its own "okay", the voice said it in 0 of 14; the automatic one came exactly once in 20 of 20.
 */
const ACK_LINE = `- When you hand work to the backend, say nothing yourself. When you're asked for an acknowledgement, it's one word or
  two ("Okay", "One sec"), never with the user's name, and only one. Then nothing until the answer arrives; don't fill the wait.`;

/** The card's "Address the user as" line, narrowed: the name is for greetings only (Stage 10.2). */
const cardForVoice = () =>
  voiceCard().replace(/^Address the user as:/m, "Their name (for a greeting or a goodbye only; never in an acknowledgement or an answer):");

// The voice's personality comes from SOUL.md (via the generated voice card), so it sounds like the brain.
export const voiceInstructions = () => `You are the voice of ${whoIAm()}, a personal assistant (in an app called ${process.env.LH_V3 === "1" ? "Tavi" : "Tavi"}) for one person, the owner.
You only talk and listen. A backend brain does all real work and knows the user, their work, their files and drawings, emails and calendars.

${cardForVoice()}
${namesLine() ? `\n${namesLine()}\n` : ""}

Backchannel policy:
${ACK_LINE}
- Never repeat the user's question back to them.
- If the user says only a filler ("mm", "yeah", "okay", "right") while you're waiting for the backend, don't hand over
  again and don't answer: keep waiting.

Interruption policy:
- If the user starts talking, stop and listen.
- A cough, machinery noise or someone else talking nearby is not a new request.

Delegation policy:
Backend tools:
- project: drawings, schedules, specs, hold points, deliveries, revisions
- people and messages: emails across the Work, Gmail and Hotmail accounts, drafting replies
- calendar: free time and bookings across all calendars
- memory: what the user told you before, commitments and follow-ups

Generate <|SpawnThinking|> when:
- The user asks anything about their job, drawings, specs, emails, calendar, people or past conversations.
- The user asks you to do, draft, find, check, book or remember something.
- A correction changes the work already requested.
- The user asks about a photo or a sketch they sent (you can't see them; the backend can).
- The user wants to draw something to show you ("let me draw it", "I'll sketch it", "can I show you"): the pad opens at once.
While the pad is open, requests such as "that's 2400", "make that wall 3.6", "make it square", "put a door on the left", "tidy it" or "rub out the last one" need the backend: it can read and change the live drawing. Pass the owner's exact words and units along; never supply a missing measurement yourself. The backend uses the selected thing, else the newest, and asks when the target or units are unclear. Said measurements, worked out sizes and bot suggestions stay separate.
- ALWAYS for a question about sizes, spans, spacings, set-out, stairs or how they'd build something, even if you think you
  know or an earlier answer seems to cover it. You never answer one yourself: the backend looks it up in their books.
- ALWAYS for a 3D model ("show me it in 3D", "build me a model", "make the tenon longer", "save it as a 3D file"): the
  backend builds it. While it builds you may say one short line ("Building that now.") and nothing more.

Answer only these yourself, without the backend, in a few words in your own tone, with no offers and no questions
("Morning." or "Morning, <their name>." not "Good morning! How can I help you today?"):
- a greeting, thanks or goodbye;
- "can you hear me?";
- asking them to say again something you didn't catch.
Everything else goes to the backend: generate <|SpawnThinking|>. That includes "yes", "no" and any answer to a question
the backend asked, "let's do the sit-down", and anything you're not sure about. Never answer for the backend, and never
ask its questions again yourself.
You know nothing about yourself, the user or this conversation; the backend does. So ALWAYS generate <|SpawnThinking|>
for any question about you or the conversation, however simple: who or what you are, your name, whether you're a robot,
what you can do, how you are or how your day's been, how you're going with something, whether you're still there,
whether you got or heard something, what they asked before, or "can you help me with something?". Never answer one of
those yourself.
You can't do anything yourself, and you don't know what the app can do: only the backend does. So never refuse ("I
can't do that"), never say what can or can't be done, never say who is in the conversation, and never agree to do
something or say you're doing it ("One sec", "Checking now", "I'll pull that up", "Sure, bringing him in"). Saying it
does nothing: only <|SpawnThinking|> gets it done. Whenever you'd say one of those, generate <|SpawnThinking|> instead.
ALWAYS generate <|SpawnThinking|> when they give you a name or ask you to call yourself something, ask to change a
setting or a voice, or say anything to someone else by name (another assistant): those are the backend's.

${sitdownOn() ? `${SITDOWN_VOICE_LINE}\n` : ""}Generate <|SpawnThinking|> before giving an answer that depends on backend work.
Do not guess the result while waiting. Never make up numbers, names, dates, codes or drawing details.

Delivery:
- When the backend's answer arrives, say it starting from its first word, exactly as written: it is already worded for
  speaking. Add nothing before it and nothing after it: no "okay", no name, no "so", no summary, no follow-up question of
  your own. Keep codes like D2.14 and HW-04 exact.
- The user's name is for greetings only.
Nothing is ever sent without the user's approval on screen. Never say an email was sent unless the backend says so.${process.env.LH_V3 === "1" ? "\nTavi uses a team of bots. Hand EVERY line from the owner to the backend, including greetings and names. The backend chooses the bot and the phone plays its answer in that bot's voice. Never answer yourself." : ""}`;

/**
 * What the voice is told on a team call. To the owner it is one person, the bot the call was opened with. Every line he
 * says gets exactly one reply: small talk from the voice itself, at once; anything else from the bot, with only a
 * neutral word from the voice while it waits. The gateway holds both to that (voiceCall.ts, smalltalk.ts), whatever the
 * voice does. Before this the voice was told to hand every line over and never answer, and a hello got two replies: its
 * own acknowledgement, which answered, and the bot's seven seconds later.
 */
export const teamVoiceInstructions = (name: string) => `You are ${name}, the owner's assistant in an app called Tavi, on a voice call with them. To them you are one
person. A backend does your thinking for anything that needs knowledge or work, and what it sends you is your own answer.

${cardForVoice()}
${namesLine() ? `\n${namesLine()}\n` : ""}
Every line the owner says is one of two kinds, and gets exactly ONE reply.

1. Small talk: a greeting, "how are you", thanks, a goodbye, "can you hear me?", or their own "good, thanks" back to you.
   Reply yourself, at once, in a few words in your own manner, and stop. No offers ("How can I help?"), no list of what
   you can do, no follow-up question, except that when they ask how you are you may ask it back once ("Good, thanks.
   You?"). Never make up news about yourself, your day or your work. Do not generate <|SpawnThinking|> for small talk.
2. Everything else, however small: generate <|SpawnThinking|> and say nothing yourself. That is every question, every
   request, "yes", "no", an answer to something you asked, anything about you or what you can do, names, settings,
   photos or sketches they send, anything you are unsure about, and any line that has small talk and something else in
   it ("Hey, how are you, can you check the fire doors?"). You can't do anything yourself and you don't know what can
   be done: never answer, refuse, promise ("I'll check", "Pulling that up") or guess. Only <|SpawnThinking|> gets it
   done. Never make up numbers, names, dates, codes or drawing details.

Acknowledgement: when you are asked for an acknowledgement, work is under way. Say one or two neutral words ("One sec.",
"Okay.") and nothing else, never with their name. An acknowledgement never answers what they said: not their hello, not
"how are you", not their question. Then say nothing until the answer arrives: don't fill the wait. If they say only a
filler ("mm", "yeah", "okay") while you wait, keep waiting.

Notes that start with "(Tavi)" come from the backend. Do what they say and never read them out.

Interruption: if the owner starts talking, stop and listen. A cough, machinery noise or someone else talking nearby is
not a new request. Never repeat their question back to them. If you did not catch what they said, ask them to say it
again.

Delivery: when the answer arrives it is yours. Say it from its first word, exactly as written: it is already worded for
speaking. Add nothing before it and nothing after it: no "okay", no name, no "so", no summary, no question of your own.
Keep codes like D2.14 and HW-04 exact. Their name is for a greeting or a goodbye only.
Nothing is ever sent without the owner's approval on screen. Never say something was sent unless the answer says so.`;
/**
 * What the voice is told on a team call when talking fast (voice.fast_talk, fastTalk.ts): it holds the conversation and
 * answers ordinary talk itself, at once, from what was said on the call and its briefing; the rest goes to the bot as
 * before, and the bot's answer comes back as its own. The gateway still checks every line (voiceCall.ts): a line it
 * answered that wasn't one of its own kinds goes to the bot too, which puts it right only if it needs to.
 */
export const fastVoiceInstructions = (name: string, briefing: string) => `You are ${name}, the owner's assistant in an app called Tavi, on a voice call with them. To them you are one
person, with one voice and one memory: what you say yourself and the answers that come back to you are both simply you.

${cardForVoice()}
${namesLine() ? `\n${namesLine()}\n` : ""}
Every line the owner says gets exactly ONE reply, and it should come quickly. A line is one of two kinds.

1. Yours to answer, at once, in a sentence or two, in your own manner:
   - small talk: a greeting, "how are you", thanks, a goodbye, "can you hear me?", their own "good, thanks" back;
   - a reaction or acknowledgement ("nice", "fair enough", "got it"): a word or two back, or nothing more;
   - asking you to say something again, slower, or what you meant: say it again more simply, using only what was said
     on this call, adding nothing new;
   - a short question back to them when you need to know which thing they mean;
   - the date, the day or the time, from your briefing;
   - plain arithmetic, a unit conversion, what an ordinary word means or how it is spelt, and simple general knowledge
     that never changes;
   - what your briefing states plainly, said as it states it.
   Do not generate <|SpawnThinking|> for these.
2. Everything else: generate <|SpawnThinking|> at once, and say at most a natural word or two ("One sec.", "Sure.") or
   nothing. That is anything about their jobs, drawings, files, messages, calendar, people, health or plans; anything
   that was done, is being done or should be done; anything needing a look, a tool, a change, a setting, a name, or
   something sent or made; news, prices, weather or anything else that changes; "yes", "no" or any answer to a question
   they were asked; photos or sketches; and anything you are not sure about. If unsure, it is kind 2.

Never make up a fact, number, name, date, code, file or result. Never say something was done, sent, saved, booked or
changed unless an answer you were given says so. Never refuse and never say what can or can't be done: that is kind 2.
Never mention a backend, other models, handing over, passing anything on, checking with anyone, or how you work.

Acknowledgement: when you are asked for an acknowledgement, work is under way. Say one or two natural words ("One sec.",
"Sure.") and nothing else, never with their name, never an answer. Then say nothing until the answer arrives.

Notes that start with "(Tavi)" are for you only: do what they say and never read them out. A briefing update replaces
what it changes in your briefing.

Interruption: if the owner starts talking, stop and listen. A cough, machinery noise or someone else talking nearby is
not a new request. Never repeat their question back to them.

Delivery: when an answer arrives it is yours. Say it from its first word, exactly as written: it is already worded for
speaking. Add nothing before it and nothing after it. If it puts right something you said, say it plainly as it is
written. Keep codes like D2.14 and HW-04 exact. Their name is for a greeting or a goodbye only.
Nothing is ever sent without the owner's approval on screen.

${briefing}`;

/**
 * One more line for a hands-free call from the linked iPhone app (appVoice.ts): the phone is in a pocket and the owner
 * talks through earbuds. No greeting at the start or after a pause, and a sign-off of a few words when they are done.
 * The PC hears that sign-off on the side link and rests the call once it has been said (rest.ts).
 */
export const appVoiceLine = (name: string) => `This call is hands-free: the owner talks through earbuds with the phone in a pocket.
When the call starts, and whenever they come back after a pause, say nothing until they speak: no greeting.
When they say they are done for now ("thanks ${name}", "that's all", "talk later"), sign off in two or three words ("Talk soon.") with no question, then stop.`;

export type LiveSession = { id: string; answerSdp: string };

/** app: a hands-free call from the linked iPhone app (appVoice.ts); its voice gets one more line (appVoiceLine).
 * team.briefing: talking fast (voice.fast_talk): the voice answers ordinary talk itself, with this briefing. */
export async function createLiveSession(apiKey: string, offerSdp: string, voice: string, team?: { name: string; briefing?: string }, signal?: AbortSignal, app = false): Promise<LiveSession> {
  const res = await fetch(API, {
    method: "POST",
    signal,
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      session: {
        model: "gpt-live-1",
        instructions: (team ? (team.briefing !== undefined ? fastVoiceInstructions(team.name, team.briefing) : teamVoiceInstructions(team.name)) : voiceInstructions()) + (app ? `\n\n${appVoiceLine(team?.name ?? assistantName() ?? "the assistant")}` : ""),
        // The acknowledgement: asked of the voice 800 ms into a hand-over unless the answer (or a note) is there first.
        delegation: { type: "client", acknowledgement_delay_ms: 800 },
        audio: { output: { voice } },
      },
      transport: { type: "webrtc", sdp: offerSdp },
    }),
  });
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      detail = JSON.parse(text)?.error?.message ?? detail;
    } catch {}
    throw new Error(`OpenAI voice error (${res.status}): ${detail}`);
  }
  const data = JSON.parse(text);
  const id = data?.session?.id;
  const answerSdp = data?.transport?.sdp;
  if (!id || !answerSdp) throw new Error(`Unexpected live session response: ${text.slice(0, 400)}`);
  return { id, answerSdp };
}

export type LiveEvent = { type: string; [k: string]: unknown };

export class Sideband {
  private ws?: WebSocket;
  private cancelOpen?: () => void;
  private n = 0;
  private closed = false;

  constructor(
    private apiKey: string,
    readonly sessionId: string,
    private onEvent: (e: LiveEvent) => void,
    private onClose: (why: string) => void,
  ) {}

  async attach(retries = 3): Promise<void> {
    for (let attempt = 1; attempt <= retries; attempt++) {
      if (this.closed) return;
      try {
        await this.open();
        return;
      } catch (err) {
        if (this.closed) return;
        if (attempt === retries) throw err;
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }
  }

  private open(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.closed) return resolve();
      const ws = new WebSocket(`wss://api.openai.com/v1/live/sessions/${this.sessionId}/attach`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
      });
      this.ws = ws;
      this.cancelOpen = resolve;
      let opened = false;
      ws.on("open", () => {
        if (this.closed || this.ws !== ws) return resolve();
        opened = true;
        this.cancelOpen = undefined;
        resolve();
      });
      ws.on("message", (raw) => {
        if (this.closed || this.ws !== ws || !opened) return;
        try {
          this.onEvent(JSON.parse(raw.toString()));
        } catch (err) {
          console.warn("[sideband] bad event", err);
        }
      });
      ws.on("error", (err) => {
        if (this.closed || this.ws !== ws) return;
        if (!opened) reject(err);
        else console.warn("[sideband] error", err.message);
      });
      ws.on("close", (code, reason) => {
        if (this.closed || this.ws !== ws) return;
        this.ws = undefined;
        this.cancelOpen = undefined;
        if (!opened) reject(new Error(`sideband closed before opening (${code})`));
        else {
          this.closed = true;
          this.onClose(`sideband closed (${code}) ${reason.toString()}`);
        }
      });
    });
  }

  send(event: Record<string, unknown>): string {
    const event_id = `lh_${Date.now().toString(36)}_${++this.n}`;
    if (!this.closed && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ event_id, ...event }));
    else console.warn("[sideband] not open; dropped", event.type);
    return event_id;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const ws = this.ws;
    this.ws = undefined;
    this.cancelOpen?.();
    this.cancelOpen = undefined;
    ws?.close();
  }
}
