// The linked iPhone app's voice calls (the hands-free voice contract, section 2). The app starts a call with its key;
// the call itself is the same one live call the web apps make (server.ts startCall: one at a time, and starting one
// ends the other). The PC tells the app when to rest over a server-sent event stream (hello, ping, rest, end, bot), and
// the app tells the PC each change of state it makes. Every call here needs the app's key (appLink.ts admitApp), and the
// key opens nothing else.
//
// Away is the PC's to enforce too, not only the app's: away_s of unbroken Resting ends the call, and so does no event
// stream for a minute (it never connected, or it dropped and never came back), so a call the app can no longer end is
// never left running. A start whose answer can't be delivered (the app gave up waiting) is hung up at once.
//
// On the record (audit_log): app.voice.start (which app, which bot), app.voice.refused (the safety switch), app.voice.state
// (each change, by whom and why), app.voice.end (why), app.voice.failed (the voice service said no). Never the key.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SafetyLevel } from "../hq/contract.js";
import { audit } from "../store/log.js";
import { admitApp } from "./appLink.js";
import { RestClock, type CallView } from "./rest.js";
import type { Activity } from "./voiceCall.js";

export const PING_MS = 15_000;
/** No event stream for this long (never connected, or dropped and not back): the app is gone, and the call ends. */
export const LOST_MS = 60_000;
/** How long an ended call's last messages are kept for a stream that reconnects (Last-Event-ID) to be told why. */
export const REPLAY_MS = 60_000;
/** How many of the PC's messages are kept for a stream that reconnects (Last-Event-ID). */
const KEEP = 16;

export type AppCaller = { id: string; name: string; client: string | null };
export type Started = { status: number; body: Record<string, unknown> };
type Message = { id: number; event: string; data: Record<string, unknown> };
type Stream = { res: ServerResponse; ping: ReturnType<typeof setInterval> };
export type AppState = "awake" | "resting";
type Bot = { id: string; name: string };

/** What the app says aloud and ends on, when a call can't start because of the safety switch. */
export const SAFETY_WORDS: Partial<Record<SafetyLevel, string>> = {
  paused: "Tavi's safety switch has paused the bots, so I can't take a call. Switch it back on in the Tavi app first.",
  killed: "Tavi's safety switch has stopped the bots, so I can't take a call. Switch it back on in the Tavi app first.",
};
export const NO_VOICE = "Voice isn't set up on the PC yet.";
export const NO_TEAM = "The bots aren't running on the PC just now.";
export const VOICE_REFUSED = "The voice service didn't answer. Try again in a minute.";
export const ENDED = "That call has ended.";

/** Why a call ended, in the words the app is sent. */
export function endWords(reason: string | undefined): string {
  if (reason === undefined || reason === "replaced") return "Another call started in Tavi.";
  if (reason === "app") return "You ended the call.";
  if (reason === "removed") return "This app was removed in Tavi on the PC.";
  if (reason === "relinked") return "This app's link was replaced in Tavi. Link it again to call.";
  if (reason === "hung up") return "The call was hung up in Tavi.";
  if (reason === "away") return "The call rested a long while, so Tavi ended it.";
  if (reason === "no stream") return "Tavi lost touch with this app, so it ended the call.";
  if (reason === "lost") return "Tavi lost its link to the voice service. Call again.";
  if (reason === "expired") return "The call reached the voice service's time limit. Call again.";
  return "The voice service ended the call.";
}

/** The words the app listens for while resting: the bot's name in lower case, and its plain spoken form. */
export function wakeWords(name: string): string[] {
  const lower = name.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  const plain = lower.normalize("NFD").replace(/[̀-ͯ]/g, "");
  const spoken = plain.replace(/[^\p{L}\p{N}']+/gu, " ").replace(/\s+/g, " ").trim();
  return [...new Set([lower, plain, spoken].filter(Boolean))];
}

export type AppVoiceDeps = {
  /** Start the one live call (server.ts startCall), as this app. Throws when the voice service refused. */
  start(o: { sdp: unknown; clientId: string | null; bot: string | undefined; micMs: unknown; iceMs: unknown; generation: number; app: AppCaller }): Promise<Started>;
  /** The live call's generation now (a hang up between reading it and the start makes the start a 409). */
  generation(): number;
  /** End the live call (server.ts endLive), with why. */
  hangUp(reason: string): void;
  voiceReady(): boolean;
  /** The safety switch's level, or null with no team. */
  safety(): SafetyLevel | null;
  /** The bot to talk to: the lead bot without an id; undefined for an id that isn't on the team; null with no team. */
  bot(id: string | undefined): Bot | null | undefined;
  /** The whole team (each bot's wake words go to the app at the start). Without it, just the bot on the call. */
  team?(): Bot[];
  /** quiet_s and away_s, from Settings (so they can be tuned without a new app). */
  timings(): { quiet_s: number; away_s: number };
  /** The app changed state (or the PC rested it): the PC's own locks follow (server.ts: voiceCall.ts rest, and the
   * voice service's microphone input muted at its end too). */
  changed?(state: AppState, by: "app" | "pc"): void;
  /** What the call is doing, for deciding when to rest (rest.ts). Without it the PC never rests a call itself. */
  view?(): CallView;
  pingMs?: number;
  /** How often the clocks are looked at (ms). */
  tickMs?: number;
  /** LOST_MS and REPLAY_MS, for the tests. */
  lostMs?: number;
  replayMs?: number;
};

const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(value));
};
const STREAM_HEADERS = { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Accel-Buffering": "no", Connection: "keep-alive" };
const frame = (m: Message) => `id: ${m.id}\nevent: ${m.event}\ndata: ${JSON.stringify(m.data)}\n\n`;

async function readJson(req: IncomingMessage, max: number): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > max) return null;
      chunks.push(c as Buffer);
    }
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** One call from the app: its session id (the voice service's), the app, the PC's messages and the stream. */
export class AppCall {
  state: AppState = "awake";
  /** The newest state post followed (the app may number them: seq), so an older one arriving late is ignored. */
  seq: number | null = null;
  /** When the call last went to Resting (Away: away_s of it unbroken). */
  restingSince = 0;
  /** Since when no event stream has been up (from the start, until the first one connects); null while one is. */
  unheardSince: number | null = Date.now();
  private next = 1;
  private kept: Message[] = [];
  private stream: Stream | null = null;
  over = false;
  /** When to rest (rest.ts), looked at every tick while the call lasts. */
  clock: RestClock | null = null;
  ticker: ReturnType<typeof setInterval> | null = null;
  /** The bot on the call: "let me talk to Tim" changes it (a bot event tells the app its wake words). */
  constructor(readonly id: string, readonly app: AppCaller, public bot: Bot, private pingMs: number) {}

  /** A message to the app: sent now if its stream is up, and kept (all but pings) for a reconnect. */
  emit(event: "hello" | "ping" | "rest" | "end" | "bot", data: Record<string, unknown>) {
    const m = { id: this.next++, event, data };
    if (event === "rest" || event === "end" || event === "bot") {
      this.kept.push(m);
      if (this.kept.length > KEEP) this.kept.shift();
    }
    if (this.stream) this.stream.res.write(frame(m));
  }
  /** The app's stream (a second replaces the first): what it missed since lastId, then hello. */
  open(req: IncomingMessage, res: ServerResponse) {
    this.drop();
    res.writeHead(200, STREAM_HEADERS);
    res.flushHeaders?.();
    req.socket.setKeepAlive?.(true);
    // every ping says the PC's state, so an app that missed a change (or whose post crossed another) can follow it
    const ping = setInterval(() => this.emit("ping", { state: this.state }), this.pingMs);
    ping.unref?.();
    const s: Stream = { res, ping };
    this.stream = s;
    this.unheardSince = null;
    for (const m of this.missed(req)) res.write(frame(m));
    this.emit("hello", { session: this.id, state: this.state });
    const gone = () => { if (this.stream === s) { clearInterval(ping); this.stream = null; this.unheardSince = Date.now(); } };
    req.on("close", gone);
    res.on("close", gone);
  }
  /** The kept messages after the stream's Last-Event-ID (none without one). */
  private missed(req: IncomingMessage) {
    const last = Number(req.headers["last-event-id"]);
    return Number.isInteger(last) && last > 0 ? this.kept.filter((m) => m.id > last) : [];
  }
  /** The call has ended: a stream reconnecting with Last-Event-ID is sent what it missed (the end, with why) and
   * closed. False when there is nothing it missed (then it gets the 404 an ended call gets). */
  replay(req: IncomingMessage, res: ServerResponse): boolean {
    const missed = this.missed(req);
    if (!missed.length) return false;
    res.writeHead(200, STREAM_HEADERS);
    res.end(missed.map(frame).join(""));
    return true;
  }
  get streaming() {
    return !!this.stream;
  }
  private drop() {
    const s = this.stream;
    this.stream = null;
    if (!s) return;
    clearInterval(s.ping);
    s.res.end();
  }
  /** The call is over: end goes to the app (and is kept for a reconnect), then the stream is closed. */
  finish(why: string) {
    if (this.over) return;
    this.over = true;
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    this.emit("end", { why });
    this.drop();
  }
}

export function createAppVoice(d: AppVoiceDeps) {
  let cur: AppCall | null = null;
  /** Calls that have ended lately, so a late close is still fine and a stream reconnecting soon after is told why. */
  const ended: { call: AppCall; at: number }[] = [];
  const end = (why: string, reason: string | undefined) => {
    const c = cur;
    if (!c) return;
    cur = null;
    ended.push({ call: c, at: Date.now() });
    if (ended.length > 20) ended.shift();
    c.finish(why);
    audit("voice", "app.voice.end", c.id, { app: c.app.id, why: reason ?? "replaced" });
  };
  const mine = (app: { id: string }, session: unknown) => (cur && !cur.over && typeof session === "string" && cur.id === session && cur.app.id === app.id ? cur : null);
  const lately = (app: { id: string }, session: unknown) =>
    ended.find((e) => e.call.id === session && e.call.app.id === app.id && Date.now() - e.at <= (d.replayMs ?? REPLAY_MS))?.call ?? null;

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (!url.pathname.startsWith("/api/app/voice/")) return false;
    const route = url.pathname.slice("/api/app/voice/".length);
    if (!["session", "state", "close", "events"].includes(route)) return json(res, 404, { error: "not found" }), true;
    const app = await admitApp(req, res);
    if (!app) return true;
    if (route === "events") {
      if (req.method !== "GET") return json(res, 405, { error: "Use GET." }), true;
      const session = url.searchParams.get("session");
      const c = mine(app, session);
      if (c) return c.open(req, res), true;
      // a call that ended a moment ago, and its stream reconnecting: it is told why, then closed
      if (lately(app, session)?.replay(req, res)) return true;
      return json(res, 404, { error: ENDED }), true;
    }
    if (req.method !== "POST") return json(res, 405, { error: "Use POST." }), true;
    if (route === "session") {
      // the app gave up waiting (or its network dropped) before the answer: nobody will use what is made for it
      let gone = false;
      res.once("close", () => { if (!res.writableEnded) gone = true; });
      const b = await readJson(req, 1_000_000);
      if (!b) return json(res, 400, { error: "Send the call's offer as JSON." }), true;
      const client = b.client_id === undefined || b.client_id === null ? null : typeof b.client_id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(b.client_id) ? b.client_id : undefined;
      if (client === undefined) return json(res, 400, { error: "client_id: up to 64 letters, numbers, - or _." }), true;
      if (b.bot !== undefined && typeof b.bot !== "string") return json(res, 400, { error: "bot: a bot's id." }), true;
      const level = d.safety();
      const stopped = level ? SAFETY_WORDS[level] : undefined;
      if (stopped) {
        audit("voice", "app.voice.refused", null, { app: app.id, safety: level });
        return json(res, 423, { error: stopped }), true;
      }
      if (!d.voiceReady()) return json(res, 503, { error: NO_VOICE }), true;
      const bot = d.bot(b.bot as string | undefined);
      if (bot === null) return json(res, 503, { error: NO_TEAM }), true;
      if (bot === undefined) return json(res, 400, { error: "That bot isn't on the team." }), true;
      // The generation once the offer has arrived, not before: the app closing its own older call while this offer was
      // on its way must not make this start a 409 (a start still arriving has no id, so nothing can name it to close).
      const generation = d.generation();
      let started: Started;
      try {
        started = await d.start({ sdp: b.sdp, clientId: client, bot: bot.id, micMs: b.mic_ms, iceMs: b.ice_ms, generation, app: { ...app, client } });
      } catch (e) {
        // the service's status only: its words can quote part of the PC's own voice key
        const status = /\((\d{3})\)/.exec(e instanceof Error ? e.message : "")?.[1] ?? null;
        audit("voice", "app.voice.failed", null, { app: app.id, status });
        return json(res, 503, { error: VOICE_REFUSED }), true;
      }
      if (started.status !== 201) return json(res, started.status, started.status === 409 ? { error: ENDED } : started.body), true;
      const id = String((started.body.session as { id?: unknown } | undefined)?.id ?? "");
      if (gone || res.destroyed) {
        audit("voice", "app.voice.end", id, { app: app.id, why: "abandoned" });
        d.hangUp("abandoned");
        return true;
      }
      const c = new AppCall(id, { ...app, client }, bot, d.pingMs ?? PING_MS);
      cur = c;
      const t = d.timings();
      if (d.view) c.clock = new RestClock({ quietMs: t.quiet_s * 1000, names: () => [c.bot.name] }, d.view, Date.now());
      const awayMs = t.away_s * 1000, lostMs = d.lostMs ?? LOST_MS;
      c.ticker = setInterval(() => {
        if (c.over || cur !== c) return;
        const now = Date.now();
        // Away, on the PC as well as on the app (the app ends it itself; this is for an app that no longer can)
        if (c.state === "resting" && now - c.restingSince >= awayMs) return d.hangUp("away");
        if (c.unheardSince !== null && now - c.unheardSince >= lostMs) return d.hangUp("no stream");
        const why = c.clock?.check(now);
        if (why) rest(why);
      }, d.tickMs ?? 250);
      c.ticker.unref?.();
      audit("voice", "app.voice.start", id, { app: app.id, bot: bot.id, ...(client ? { client } : {}) });
      const team = d.team?.() ?? [];
      return json(res, 201, {
        ...started.body, bot, wake: wakeWords(bot.name), quiet_s: t.quiet_s, away_s: t.away_s, events: `/api/app/voice/events?session=${encodeURIComponent(id)}`,
        // every bot's wake words: after "let me talk to Tim" the app wakes on Tim's name too (and a bot event says so)
        team: (team.length ? team : [bot]).map((m) => ({ id: m.id, name: m.name, wake: wakeWords(m.name) })),
      }), true;
    }
    const b = await readJson(req, 4096);
    if (!b || typeof b.session !== "string") return json(res, 400, { error: "Send { session }." }), true;
    if (route === "close") {
      // safe to send twice: a call already over is simply over
      if (mine(app, b.session)) d.hangUp("app");
      return json(res, 200, { ok: true }), true;
    }
    if (b.state !== "awake" && b.state !== "resting") return json(res, 400, { error: "state: awake or resting." }), true;
    if (b.seq !== undefined && !(typeof b.seq === "number" && Number.isSafeInteger(b.seq) && b.seq >= 0)) return json(res, 400, { error: "seq: a whole number, rising with each change." }), true;
    const c = mine(app, b.session);
    // an ended or unknown call (the contract, as the reviewer settled it): 409; a stream for one is 404, close is 200
    if (!c) return json(res, 409, { error: ENDED }), true;
    // two posts can cross on the way ("resting" then "awake" from one squeeze and a wake): one older than the newest
    // followed is ignored, when the app numbers them
    if (typeof b.seq === "number") {
      if (c.seq !== null && b.seq <= c.seq) return json(res, 200, { ok: true }), true;
      c.seq = b.seq;
    }
    set(c, b.state, "app");
    return json(res, 200, { ok: true }), true;
  }

  function set(c: AppCall, state: AppState, by: "app" | "pc", why?: string) {
    const was = c.state;
    c.state = state;
    if (state === "resting" && was !== "resting") c.restingSince = Date.now();
    if (was !== state || by === "pc") audit("voice", "app.voice.state", c.id, { state, by, ...(why ? { why } : {}) });
    // awake (again, too: a wake by the stem while the PC already thought it awake) starts the quiet clock again
    if (state === "awake") c.clock?.wake(Date.now());
    else c.clock?.rested();
    if (was !== state) d.changed?.(state, by);
  }
  /** The PC rests the call (rest.ts decided): the app is told, and the PC's own locks go on at once. */
  function rest(why: "asked" | "quiet") {
    const c = cur;
    if (!c || c.over || c.state === "resting") return;
    c.emit("rest", { why });
    set(c, "resting", "pc", why);
  }

  return {
    handle,
    /** An app call is the live call. */
    live: () => !!cur && !cur.over,
    current: () => (cur && !cur.over ? cur : null),
    /** The live call ended (server.ts endLive), for whatever reason. */
    ended: (reason?: string) => end(endWords(reason), reason),
    /** That app was removed on the PC (or its key replaced by linking the same name again: "relinked"): its call ends. */
    removed(appId: string, reason = "removed") {
      if (cur && cur.app.id === appId) d.hangUp(reason);
    },
    /** The side link to the voice service failed: on an app call nothing could be heard or answered, so it ends. */
    lost(sessionId: string) {
      if (cur && cur.id === sessionId) d.hangUp("lost");
    },
    /** The call was switched to another bot ("let me talk to Tim"): the app is told, with that bot's wake words. */
    switched(next: Bot) {
      const c = cur;
      if (!c || c.over || c.bot.id === next.id) return;
      c.bot = { id: next.id, name: next.name };
      c.emit("bot", { bot: c.bot, wake: wakeWords(next.name) });
    },
    rest,
    /** His words and the voice's speech on the live call (voiceCall.ts), for the rest clock. */
    activity(a: Activity) {
      const c = cur;
      if (!c?.clock || c.over) return;
      if (a.kind === "heard") c.clock.heard(a.text, Date.now());
      else c.clock.said(a.until, Date.now());
    },
    /** A piece of work he handed over has finished (its notice came): the quiet clock starts again. */
    workDone() {
      cur?.clock?.workDone(Date.now());
    },
    wasEnded: (id: string) => ended.some((e) => e.call.id === id),
  };
}
export type AppVoice = ReturnType<typeof createAppVoice>;
