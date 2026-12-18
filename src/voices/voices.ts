// Telling voices apart on a call (a trial, 18 December 2026). The owner is on a call with a bot and other people are in
// the room; each says a quick hello with their name, and from then on each line the bot is given says who said it, or
// that Tavi is not sure. Asked for by talking (the voices tool, hq/toolbox/voices.ts); off, and costing nothing, until
// then: no socket, no model, no work on any line.
//
// How it works:
//   - The call's sound goes from the phone (or the PC app) straight to the voice service, so the PC never hears it. Once
//     asked, the PC tells the app on the call to send a second copy of its microphone here (ui/src/shared/voices.ts):
//     16 kHz pieces of 100 ms over /api/hq/voices/live with this call's key, each with the phone's time. The last 30
//     seconds are kept in memory to be matched against, and cleared when it stops.
//   - The heard words come from the voice service with its own times (word()). There is no shared clock, so the speech
//     in the copy is lined up against the words (apart.ts lineUp), and each run of a line's words is cut from the copy,
//     its quiet left out, and given to the speaker model (engine.ts, in a child process) for a print. The sound is
//     cleared once the print is made.
//   - While listening for hellos (two minutes from being asked), a line with a name in it ("Hi, I'm Sam") teaches that
//     voice (line()). Too little of it, and the person is asked to say a bit more.
//   - Lines handed to a bot are named (label()): "[Sam] Two points to me.", or "[not sure who] ..." below the bar.
//
// Kept on the PC only: the prints and names, one file per voice in <data>/voices/people (a folder no bot's tools can
// reach, and one Files refuses as a folder: the whole data folder is refused). Forgetting a voice deletes its file. The
// audit log gets counts, scores and seconds, never a print, sound or name.
import { fork } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import { DATA_DIR } from "../store/db.js";
import { audit } from "../store/log.js";
import { ADD_AT, ADD_MARGIN, FRAME, FRAME_MS, frameLevels, helloName, judge, labelled, LEARN_SECONDS, lineUp, NAME_SECONDS, newKnown, RATE, runsOf, speechLevel, strengthen, type Known, type Span, type Verdict } from "./apart.js";
import type { FromPrinter, ToPrinter } from "./engine.js";

export const MODEL_NAME = "3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx";
/** Where the model is kept (scripts/get-voices.mjs puts it there). */
export const modelPath = () => path.join(DATA_DIR, "voices", "model", MODEL_NAME);
export const peopleFolder = () => path.join(DATA_DIR, "voices", "people");
export const MISSING = "The voice model isn't on this PC yet. On the PC, in the Tavi folder, run: node scripts/get-voices.mjs (a 28 MB download, once).";
/** How long after being asked it listens for hellos. */
export const LISTEN_MS = 120_000;
/** How much of the call's sound is kept to match against. */
const KEEP_MS = 30_000;
/** A run's sound is cut this much wider than its words, then its quiet is left out. */
const PAD_MS = 150;

export type HeardWord = { text: string; start: number; end: number };
export type Printer = { loaded: Promise<number>; print(pcm: Int16Array): Promise<Float32Array>; close(): void };
export type Hooks = {
  /** The app on this call that can send its sound (the phone or PC app), or null: no call, or the linked iPhone app. */
  device(): string | null;
  send(client: string, message: Record<string, unknown>): void;
  /** Say one short line on the call at the next quiet moment. */
  say(text: string): void;
  /** Names that are never a person's here (the bots'). */
  avoid(): string[];
};
type Deps = {
  model?: () => string; installed?: () => boolean; printer?: (model: string, gone: () => void) => Printer; folder?: () => string;
  now?: () => number; log?: (event: string, detail: Record<string, unknown>) => void; waitMs?: number; listenMs?: number;
};
type Piece = { start: number; end: number; arrival: number; samples: Int16Array; levels: Float32Array };
type Session = {
  key: string; client: string; listenUntil: number; printer: Printer;
  /** The call's clock: PC time at its zero, as near as the words' arrival tells (they can't arrive early). */
  t0: number | null; spans: Span[];
  /** How far the words' times are from their speech in the copy (ms), once lined up. */
  shift: number; lined: number | null;
  pieces: Piece[]; socket?: WebSocket; lastEnd: number | null;
};
type Stored = { file: string; voice: Known; made: string };
export type Started = { on: true; listening_seconds: number; known: string[] } | { error: string };

const app = createRequire(import.meta.url);
const platform = `sherpa-onnx-${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
/** The engine package and its program for this PC (shared with the live words: hq/dictation-live.ts). */
function installed() { try { app.resolve("sherpa-onnx-node"); app.resolve(platform); return true; } catch { return false; } }
// The engine needs no keys or sign-ins: only what Windows and Node need to start a program.
const engineEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS)$/i.test(k)));

/** The real speaker model in its child process. gone: it stopped (a failed load, a crash, too long to load, or closed). */
export function childPrinter(model: string, gone: () => void, from?: string, loadMs = 30_000): Printer {
  const child = fork(fileURLToPath(new URL("./engine.ts", import.meta.url)), [],
    { stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced", windowsHide: true, env: engineEnv() });
  child.unref(); child.channel?.unref(); // an idle model never keeps the gateway (or a test) running
  const waiting = new Map<number, { resolve(print: Float32Array): void; reject(error: Error): void }>();
  let next = 1, dead = false, settle!: { resolve(ms: number): void; reject(error: Error): void };
  const loaded = new Promise<number>((resolve, reject) => { settle = { resolve, reject }; });
  void loaded.catch(() => {});
  const stop = () => {
    if (dead) return; dead = true; clearTimeout(timer); child.kill();
    settle.reject(new Error("stopped")); for (const w of waiting.values()) w.reject(new Error("stopped")); waiting.clear(); gone();
  };
  const timer = setTimeout(stop, loadMs); timer.unref();
  child.on("exit", stop); child.on("error", stop);
  child.on("message", (m: FromPrinter) => {
    if (m.type === "loaded") { clearTimeout(timer); settle.resolve(m.ms); return; }
    if (m.type === "failed") return stop();
    const w = waiting.get(m.id); if (!w) return;
    waiting.delete(m.id);
    if (m.type === "print") w.resolve(m.print); else w.reject(new Error("lost"));
  });
  const message: ToPrinter = { type: "load", model, ...(from ? { from } : {}) };
  child.send(message);
  return {
    loaded,
    // (the message is copied as it is sent, so the sound is cleared at once)
    print: (pcm) => new Promise<Float32Array>((resolve, reject) => {
      if (dead) return reject(new Error("stopped"));
      const id = next++, bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      waiting.set(id, { resolve, reject }); child.send({ type: "print", id, pcm: bytes } satisfies ToPrinter); pcm.fill(0);
    }),
    close: stop,
  };
}

const toBase64 = (f: Float32Array) => Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString("base64");
const fromBase64 = (s: unknown) => {
  if (typeof s !== "string") return null;
  const bytes = Buffer.from(s, "base64");
  if (!bytes.length || bytes.length % 4) return null;
  const out = new Float32Array(bytes.length / 4);
  new Uint8Array(out.buffer).set(bytes);
  return out.every(Number.isFinite) ? out : null;
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const sameKey = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class Voices {
  private hooks?: Hooks;
  private call: Session | null = null;
  private starting?: Promise<Started>;
  private known: Stored[] | null = null;
  private sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  constructor(private deps: Deps = {}) {}

  /** The gateway's side of a call (server.ts), connected once at start. */
  connect(hooks: Hooks) { this.hooks = hooks; }
  /** Telling voices apart on this call. Everything else here does nothing while this is false. */
  on() { return !!this.call; }
  private now() { return (this.deps.now ?? Date.now)(); }
  private log(event: string, detail: Record<string, unknown> = {}) { (this.deps.log ?? ((e, d) => audit("system", e, null, d)))(event, detail); }

  /** Start on the call that is on now (the voices tool): the model loads, the app is asked for its sound, and hellos are
   * listened for. Asked again on the same call: listens for hellos again (someone new to add). */
  async start(): Promise<Started> {
    if (this.starting) return this.starting;
    this.starting = this.begin().finally(() => { this.starting = undefined; });
    return this.starting;
  }
  private async begin(): Promise<Started> {
    const hooks = this.hooks, listen = this.deps.listenMs ?? LISTEN_MS;
    if (!hooks) return { error: "Telling voices apart isn't ready on this PC yet." };
    const client = hooks.device();
    if (!client) return { error: "That works on a call from the Tavi phone or PC app, and there isn't one on now." };
    if (this.call?.client === client) {
      this.call.listenUntil = this.now() + listen;
      // (its sound stopped coming, the app reloaded say: asked for again)
      if (!this.call.socket) hooks.send(client, { type: "voices", on: true, key: this.call.key });
      this.log("voices.listen", { known: this.names().length, asked_again: !this.call.socket });
      return { on: true, listening_seconds: Math.round(listen / 1000), known: this.names() };
    }
    if (!(this.deps.installed ?? installed)()) return { error: "The speech engine isn't installed on this PC. In the Tavi folder, run: npm install" };
    const model = (this.deps.model ?? modelPath)();
    if (!existsSync(model)) return { error: MISSING };
    this.stop(true, "replaced");
    const session: Session = { key: randomBytes(16).toString("hex"), client, listenUntil: 0, printer: undefined!, t0: null, spans: [], shift: 0, lined: null, pieces: [], lastEnd: null };
    session.printer = (this.deps.printer ?? childPrinter)(model, () => { if (this.call === session) this.stop(true, "engine"); });
    try { await session.printer.loaded; }
    catch {
      session.printer.close();
      return { error: "The voice model is on this PC but would not load. Fetch it again: node scripts/get-voices.mjs" };
    }
    // (the call may have ended, or another started, while the model loaded)
    if (hooks.device() !== client) { session.printer.close(); return { error: "That works on a call from the Tavi phone or PC app, and there isn't one on now." }; }
    session.listenUntil = this.now() + listen;
    this.call = session;
    hooks.send(client, { type: "voices", on: true, key: session.key });
    this.log("voices.on", { known: this.names().length });
    return { on: true, listening_seconds: Math.round(listen / 1000), known: this.names() };
  }

  /** Stop for this call: the app stops sending, the kept sound is cleared, the model is closed. */
  stop(tell = true, why = "asked") {
    const s = this.call;
    if (!s) return false;
    this.call = null;
    try { s.socket?.close(1000); } catch { /* already closed */ }
    for (const p of s.pieces) p.samples.fill(0);
    s.pieces = []; s.spans = [];
    s.printer.close();
    if (tell) this.hooks?.send(s.client, { type: "voices", on: false });
    this.log("voices.off", { why });
    return true;
  }
  /** The call ended (server.ts endLive): its app has stopped by itself. */
  callEnded() { this.stop(false, "call ended"); }

  /** Each piece of heard words as it comes (server.ts onLiveEvent): its place on the call's clock. */
  word(start: number, end: number) {
    const s = this.call;
    if (!s || !Number.isFinite(start) || !Number.isFinite(end) || end <= 0 || end < start) return;
    const t = this.now() - end;
    if (s.t0 === null || t < s.t0) s.t0 = t;
    s.spans.push({ start, end });
    const latest = s.spans.reduce((m, x) => Math.max(m, x.end), 0);
    s.spans = s.spans.filter((x) => latest - x.end <= KEEP_MS * 2);
  }

  /* ---------- the copy of the call's sound ---------- */

  /** After the access checks (hq/api.ts handleVoicesUpgrade). */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const key = new URL(req.url ?? "/", "http://local").searchParams.get("key") ?? "";
    this.sockets.handleUpgrade(req, socket, head, (ws) => this.accept(ws, key));
  }
  accept(ws: WebSocket, key: string) {
    const s = this.call;
    if (!s || !key || !sameKey(key, s.key)) return void ws.close(1008);
    // (one at a time: an app that connects again replaces its earlier socket)
    const old = s.socket;
    s.socket = ws; s.lastEnd = null;
    try { old?.close(1000); } catch { /* already closed */ }
    ws.on("message", (data: RawData, binary: boolean) => {
      if (this.call !== s || s.socket !== ws) return;
      if (!binary || !Buffer.isBuffer(data) || !this.take(s, data)) { if (Buffer.isBuffer(data)) data.fill(0); ws.close(1003); }
    });
    ws.on("close", () => { if (s.socket === ws) s.socket = undefined; });
    ws.on("error", () => { if (s.socket === ws) s.socket = undefined; });
    this.log("voices.hearing", {});
  }
  /** One piece: the phone's time at its end (8 bytes, little-endian), then 16 kHz mono 16-bit sound in whole frames. */
  private take(s: Session, data: Buffer) {
    const bytes = data.length - 8;
    if (bytes < FRAME * 2 || bytes % (FRAME * 2) || bytes > RATE * 2) return false;
    const stamp = data.readDoubleLE(0);
    if (!Number.isFinite(stamp)) return false;
    const copy = new Uint8Array(bytes);
    copy.set(data.subarray(8)); data.fill(0);
    this.add(s, stamp, new Int16Array(copy.buffer), this.now());
    return true;
  }
  /** Keep a piece with its place on the phone's clock. Pieces come every 100 ms: small wobbles in when the phone stamped
   * them are smoothed out, a real gap (the phone paused) is kept. */
  add(s: Session, stamp: number, samples: Int16Array, arrival: number) {
    const ms = (samples.length / RATE) * 1000;
    let start = stamp - ms;
    if (s.lastEnd !== null && Math.abs(start - s.lastEnd) < 250) start = s.lastEnd + 0.1 * (start - s.lastEnd);
    const piece: Piece = { start, end: start + ms, arrival, samples, levels: frameLevels(samples) };
    s.lastEnd = piece.end;
    s.pieces.push(piece);
    while (s.pieces.length && piece.end - s.pieces[0].end > KEEP_MS) s.pieces.shift()!.samples.fill(0);
  }
  /** The session on now, for the tests. */
  get session() { return this.call; }

  /** Phone's clock to PC's: as near as the pieces' arrival tells (they can't arrive before they were sent). */
  private phoneToPc(s: Session) {
    let off = Infinity;
    for (const p of s.pieces) off = Math.min(off, p.arrival - p.end);
    return Number.isFinite(off) ? off : null;
  }
  private frames(s: Session, off: number) {
    const out: { at: number; level: number; piece: Piece; i: number }[] = [];
    for (const p of s.pieces) for (let i = 0; i < p.levels.length; i++) out.push({ at: p.start + i * FRAME_MS + off, level: p.levels[i], piece: p, i });
    return out;
  }
  /** Line the words up with the speech in the copy again, with all there is now. Kept from before when it isn't clear. */
  private lineUp(s: Session, frames: { at: number; level: number }[], level: number) {
    if (s.t0 === null) return;
    const t0 = s.t0, from = frames[0]?.at ?? 0;
    const spans = s.spans.map((x) => ({ start: t0 + x.start, end: t0 + x.end })).filter((x) => x.end >= from - 3000);
    const found = lineUp(frames.map((f) => ({ at: f.at, speech: f.level >= level })), spans);
    if (found) { s.shift = found.shift; s.lined = found.strength; }
  }

  /** The speech of one run of words, and how many seconds of it, waiting a moment for its sound to arrive. need: below
   * this much speech no print is made (it could not be used). */
  private async listen(s: Session, run: { start: number; end: number }, need: number): Promise<{ print: Float32Array | null; seconds: number }> {
    if (s.t0 === null) return { print: null, seconds: 0 };
    const until = this.now() + (this.deps.waitMs ?? 700);
    for (;;) {
      if (this.call !== s) return { print: null, seconds: 0 };
      const off = this.phoneToPc(s), last = s.pieces.at(-1);
      if (off !== null && last && last.end + off >= s.t0 + run.end + s.shift + PAD_MS) break;
      if (this.now() >= until) break;
      await sleep(50);
    }
    const off = this.phoneToPc(s);
    if (off === null) return { print: null, seconds: 0 };
    const frames = this.frames(s, off), level = speechLevel(frames.map((f) => f.level));
    this.lineUp(s, frames, level);
    const from = s.t0 + run.start + s.shift - PAD_MS, to = s.t0 + run.end + s.shift + PAD_MS;
    const inside = frames.filter((f) => f.at >= from && f.at + FRAME_MS <= to);
    // its speech, with one frame either side of it, and none of the quiet between
    const speech = inside.map((f) => f.level >= level);
    const kept = inside.filter((_, i) => speech[i] || speech[i - 1] || speech[i + 1]);
    const seconds = Math.round(speech.filter(Boolean).length * FRAME_MS) / 1000;
    if (seconds < need || !kept.length) return { print: null, seconds };
    const pcm = new Int16Array(kept.length * FRAME);
    kept.forEach((f, k) => pcm.set(f.piece.samples.subarray(f.i * FRAME, (f.i + 1) * FRAME), k * FRAME));
    const print = await s.printer.print(pcm).catch(() => null);
    pcm.fill(0);
    return { print, seconds };
  }

  /* ---------- naming and learning ---------- */

  /**
   * Who said a line that is going to a bot (server.ts answerHandOver): the line as the bot gets it, each run after a
   * name in brackets or [not sure who], and one note for the request saying what that means. null when off.
   */
  async label(words: HeardWord[]): Promise<{ said: string; note: string } | null> {
    const s = this.call;
    if (!s) return null;
    const runs = runsOf(words);
    if (!runs.length) return null;
    const known = this.load(), named: { text: string; name: string | null }[] = [], verdicts: Verdict[] = [];
    for (const run of runs) {
      const heard = await this.listen(s, run, NAME_SECONDS);
      const v = judge(heard.print, heard.seconds, known.map((k) => k.voice));
      if (v.who && heard.print && strengthen(v.who, heard.print, v)) {
        const stored = known.find((k) => k.voice === v.who);
        if (stored) this.save(stored);
      }
      heard.print?.fill(0);
      named.push({ text: run.text, name: v.name });
      verdicts.push(v);
    }
    this.log("voices.named", { runs: runs.length, named: verdicts.filter((v) => v.name).length, why: verdicts.map((v) => v.why), best: verdicts.map((v) => v.best),
      second: verdicts.map((v) => v.second), seconds: verdicts.map((v) => v.seconds), shift_ms: s.shift, lined: s.lined });
    return { said: labelled(named), note: this.note() };
  }
  /** What the bot is told with each named line. */
  note() {
    const names = this.names();
    return `Voices are being told apart on this call (${names.length ? `known: ${names.join(", ")}` : "no voices known yet"}). Each line from the call starts with who was heard saying it, in brackets, or [not sure who] when it could not tell: too short, unclear, two voices too alike, or someone it doesn't know. It goes by the sound of the voice and can be wrong, so check with them when it matters.`;
  }

  /** Every finished line of the call (voiceCall.ts heard): while listening for hellos, one with a name in it teaches that
   * voice. */
  line(text: string, words: HeardWord[]) {
    const s = this.call;
    if (!s || this.now() > s.listenUntil || !words.length) return;
    const name = helloName(text, this.hooks?.avoid() ?? []);
    if (name) void this.learn(s, name, words).catch(() => {});
  }
  private async learn(s: Session, name: string, words: HeardWord[]) {
    const run = { start: Math.min(...words.map((w) => w.start)), end: Math.max(...words.map((w) => w.end)) };
    const heard = await this.listen(s, run, LEARN_SECONDS);
    if (this.call !== s) return void heard.print?.fill(0);
    if (!heard.print || heard.seconds < LEARN_SECONDS) {
      heard.print?.fill(0);
      this.log("voices.learn", { learnt: false, why: heard.seconds > 0 ? "short" : "silent", seconds: heard.seconds });
      // (no sound at all: the app isn't sending, so asking them to say more would not help)
      if (heard.seconds > 0) this.hooks?.say(`${name}, say hello again with a few more words, so I know your voice.`);
      return;
    }
    const known = this.load(), same = known.find((k) => k.voice.name.toLowerCase() === name.toLowerCase());
    // Someone else's voice, known and clearly theirs, giving this name ("this is Sam"): not Sam's voice.
    const other = judge(heard.print, heard.seconds, known.filter((k) => k !== same).map((k) => k.voice));
    if (other.why === "named" && other.best >= ADD_AT && other.best - other.second >= ADD_MARGIN) {
      heard.print.fill(0);
      this.log("voices.learn", { learnt: false, why: "another voice", seconds: heard.seconds });
      this.hooks?.say(`${name}, say hello yourself, so I know your voice.`);
      return;
    }
    const stored: Stored = same ?? { file: `${randomBytes(8).toString("hex")}.json`, voice: newKnown(name, heard.print), made: new Date(this.now()).toISOString() };
    if (same) { same.voice = newKnown(name, heard.print); same.made = new Date(this.now()).toISOString(); }
    else known.push(stored);
    heard.print.fill(0);
    this.save(stored);
    this.log("voices.learn", { learnt: true, again: !!same, seconds: heard.seconds, known: known.length });
  }

  /* ---------- the kept voices: one file each ---------- */

  private folder() { return this.deps.folder?.() ?? peopleFolder(); }
  private load(): Stored[] {
    if (this.known) return this.known;
    const out: Stored[] = [], dir = this.folder();
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { /* none kept */ }
    for (const file of names.filter((n) => /^[a-f0-9]{16}\.json$/.test(n)).sort()) {
      try {
        const v = JSON.parse(readFileSync(path.join(dir, file), "utf8")) as Record<string, unknown>;
        const anchor = fromBase64(v.anchor), sum = fromBase64(v.sum);
        if (typeof v.name !== "string" || !v.name || !anchor || !sum || sum.length !== anchor.length || !Number.isInteger(v.lines)) continue;
        out.push({ file, voice: { name: v.name, anchor, sum, lines: Number(v.lines) }, made: typeof v.made === "string" ? v.made : "" });
      } catch { /* a damaged file is left out */ }
    }
    this.known = out;
    return out;
  }
  private save(st: Stored) {
    const dir = this.folder();
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, st.file), temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ name: st.voice.name, anchor: toBase64(st.voice.anchor), sum: toBase64(st.voice.sum), lines: st.voice.lines, made: st.made }));
    renameSync(temp, file);
  }
  /** The names of the voices kept. */
  names() { return this.load().map((k) => k.voice.name); }
  /** Forget one voice: its file is deleted. Returns the name forgotten, or null when none has that name. */
  forget(name: string): string | null {
    const known = this.load(), at = known.findIndex((k) => k.voice.name.toLowerCase() === name.trim().toLowerCase());
    if (at < 0) return null;
    const [gone] = known.splice(at, 1);
    rmSync(path.join(this.folder(), gone.file), { force: true });
    gone.voice.anchor.fill(0); gone.voice.sum.fill(0);
    this.log("voices.forget", { one: true, known: known.length });
    return gone.voice.name;
  }
  /** Forget every voice: the whole folder of them is deleted. Returns how many there were. */
  forgetAll(): number {
    const known = this.load(), count = known.length;
    for (const k of known) { k.voice.anchor.fill(0); k.voice.sum.fill(0); }
    this.known = [];
    rmSync(this.folder(), { recursive: true, force: true });
    this.log("voices.forget", { all: true, forgotten: count });
    return count;
  }
  /** For the tool's "list": on or not, listening for hellos, and whether the app's sound is arriving. */
  state() {
    const s = this.call, last = s?.pieces.at(-1);
    return { on: !!s, listening: !!s && this.now() <= s.listenUntil, hearing: !!s && !!last && this.now() - last.arrival < 3000, known: this.names() };
  }
}

export const voices = new Voices();
