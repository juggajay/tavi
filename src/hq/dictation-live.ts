// Live words while he speaks a message. The page streams its microphone as 16 kHz mono 16-bit sound over a WebSocket
// (/api/hq/dictation/live, checked in api.ts handleLiveUpgrade) and gets back every word so far whenever they change,
// to show in the message box. Only a draft: when he stops, the clip's accurate pass (dictation.ts) replaces it.
// Optional by construction: with no engine package, no model folder (dictation.live_model) or a failed load it says
// "not ready", the page is told nothing more, and speaking a message works as before. The engine runs in a child
// process (dictation-live-engine.ts), started on first use and kept. One stream at a time, three minutes at most, like
// the clip. The sound and the words are never logged or kept: the audit line has seconds, characters and timings only.
import { fork } from "node:child_process";
import { readdirSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import { getSettings } from "../store/settings.js";
import { audit } from "../store/log.js";
import type { FromEngine, ModelFiles, ToEngine } from "./dictation-live-engine.js";

const PER_SECOND = 16000 * 2;
type Detail = { seconds: number; characters: number; elapsed: number; load_ms: number; worst_ms: number; failed: boolean; step: string };
export type Heard = { text: string; ms: number };
/** One engine: loaded once, then one stream at a time; each piece answers with every word so far. */
export type LiveEngine = { loaded: Promise<number>; begin(): void; feed(pcm: Uint8Array): Promise<Heard>; finish(): Promise<Heard>; drop(): void; close(): void };
type Limits = { seconds: number; behind: number; wall: number; characters: number };
type Deps = { model?: () => string; installed?: () => boolean; files?: (folder: string) => ModelFiles | undefined;
  load?: (files: ModelFiles, gone: () => void) => LiveEngine; log?: (detail: Detail) => void; now?: () => number; limits?: Partial<Limits> };

/** The engine writes capitals only: the draft reads as ordinary words until the accurate pass replaces it. */
export const tidy = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase().replace(/\bi\b/g, "I").replace(/^\p{Ll}/u, c => c.toUpperCase());

const app = createRequire(import.meta.url);
const platform = `sherpa-onnx-${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
/** The engine package and its program for this PC are where the app finds its packages (looked for again each time). */
function installed() { try { app.resolve("sherpa-onnx-node"); app.resolve(platform); return true; } catch { return false; } }
/** A streaming model's files in its folder (the int8 ones when both are there), or undefined. */
export function modelFiles(folder: string): ModelFiles | undefined {
  if (!path.isAbsolute(folder)) return undefined;
  let names: string[];
  try { names = readdirSync(folder); } catch { return undefined; }
  const pick = (part: string) => {
    const found = names.filter(n => n.startsWith(`${part}-`) && n.endsWith(".onnx")), name = found.find(n => n.endsWith(".int8.onnx")) ?? found[0];
    return name ? path.join(folder, name) : "";
  };
  const files = { encoder: pick("encoder"), decoder: pick("decoder"), third: pick("join" + "er"), tokens: names.includes("tokens.txt") ? path.join(folder, "tokens.txt") : "" };
  return Object.values(files).every(Boolean) ? files : undefined;
}
// The engine needs no keys or sign-ins: only what Windows and Node need to start a program.
const engineEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS)$/i.test(k)));

/** The real engine in its child process. gone: it stopped (a failed load, a crash, too long to load, or closed). */
export function childEngine(files: ModelFiles, gone: () => void, from?: string, loadMs = 60_000): LiveEngine {
  const child = fork(fileURLToPath(new URL("./dictation-live-engine.ts", import.meta.url)), [],
    { stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced", windowsHide: true, env: engineEnv() });
  child.unref(); child.channel?.unref(); // an idle engine never keeps the gateway (or a test) running
  const waiting = new Map<number, { resolve(heard: Heard): void; reject(error: Error): void }>();
  let next = 1, dead = false, settle!: { resolve(ms: number): void; reject(error: Error): void };
  const loaded = new Promise<number>((resolve, reject) => { settle = { resolve, reject }; });
  void loaded.catch(() => {});
  const stop = () => {
    if (dead) return; dead = true; clearTimeout(timer); child.kill();
    settle.reject(new Error("stopped")); for (const w of waiting.values()) w.reject(new Error("stopped")); waiting.clear(); gone();
  };
  const timer = setTimeout(stop, loadMs); timer.unref();
  child.on("exit", stop); child.on("error", stop);
  child.on("message", (m: FromEngine) => {
    if (m.type === "loaded") { clearTimeout(timer); settle.resolve(m.ms); return; }
    if (m.type === "failed") return stop();
    const w = waiting.get(m.id); if (!w) return;
    waiting.delete(m.id);
    if (m.type === "heard") w.resolve({ text: m.text, ms: m.ms }); else w.reject(new Error("lost"));
  });
  const post = (message: ToEngine) => { if (!dead) child.send(message); };
  const ask = (message: { type: "feed"; pcm: Uint8Array } | { type: "finish" }) => new Promise<Heard>((resolve, reject) => {
    if (dead) return reject(new Error("stopped"));
    const id = next++; waiting.set(id, { resolve, reject }); child.send({ ...message, id });
  });
  post({ type: "load", files, ...(from ? { from } : {}) });
  // (the message is copied as it is sent, so the sound can be cleared at once)
  return { loaded, begin: () => post({ type: "begin" }), feed: pcm => { const heard = ask({ type: "feed", pcm }); pcm.fill(0); return heard; },
    finish: () => ask({ type: "finish" }), drop: () => post({ type: "drop" }), close: stop };
}

export class LiveDictation {
  private active?: { end: (step: string, failed: boolean, code: number) => void; done: Promise<void> };
  private engine?: { folder: string; engine: LiveEngine };
  /** A model folder whose engine would not load or stopped: not ready until the setting changes or the app restarts. */
  private failed?: string;
  private closed = false;
  private sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  constructor(private deps: Deps = {}) {}
  private folder() { return (this.deps.model ?? (() => getSettings()["dictation.live_model"]))().trim(); }
  private files(folder: string) { return (this.deps.files ?? modelFiles)(folder); }
  ready() {
    const folder = this.folder();
    return !this.closed && !!folder && this.failed !== folder && (this.deps.installed ?? installed)() && !!this.files(folder);
  }
  /** After the access checks (api.ts handleLiveUpgrade). */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) { this.sockets.handleUpgrade(req, socket, head, ws => this.accept(ws)); }
  async close() {
    this.closed = true;
    const active = this.active; active?.end("closing", false, 1001); await active?.done;
    const kept = this.engine; this.engine = undefined; kept?.engine.close();
  }
  /** The engine for this folder, loading it on first use. fresh: this call started the load. */
  private async engineFor(folder: string) {
    let fresh = false;
    if (this.engine?.folder !== folder) {
      const old = this.engine; this.engine = undefined; old?.engine.close();
      const files = this.files(folder); if (!files) throw new Error("no model");
      const kept: { folder: string; engine: LiveEngine } = { folder, engine: undefined! };
      kept.engine = (this.deps.load ?? childEngine)(files, () => { if (this.engine === kept) { this.engine = undefined; if (!this.closed) this.failed = folder; } });
      this.engine = kept; fresh = true;
    }
    const kept = this.engine!;
    try { return { engine: kept.engine, ms: await kept.engine.loaded, fresh }; }
    catch (error) {
      if (this.engine === kept) { this.engine = undefined; kept.engine.close(); }
      if (!this.closed) this.failed = folder;
      throw error;
    }
  }
  accept(ws: WebSocket) {
    const now = this.deps.now ?? Date.now, started = now();
    const limits: Limits = { seconds: 185, behind: 10, wall: 200_000, characters: 20_000, ...this.deps.limits };
    const detail: Detail = { seconds: 0, characters: 0, elapsed: 0, load_ms: 0, worst_ms: 0, failed: true, step: "setup" };
    let ended = false, finishing = false, began = false, bytes = 0, behind = 0, last = "";
    let engine: LiveEngine | undefined, wall: ReturnType<typeof setTimeout> | undefined, release: (() => void) | undefined;
    const end = (step: string, failed: boolean, code: number) => {
      if (ended) return; ended = true; clearTimeout(wall);
      if (began) engine?.drop();
      if (this.active === session) this.active = undefined;
      release?.();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(code);
      Object.assign(detail, { step, failed, seconds: Math.round(bytes / PER_SECOND * 10) / 10, characters: last.length, elapsed: Math.max(0, now() - started) });
      (this.deps.log ?? (value => audit("user", "dictation.live", null, value)))(detail);
    };
    const session = { end, done: new Promise<void>(resolve => { release = resolve; }) };
    ws.on("close", () => end("closed", false, 1000));
    ws.on("error", () => end("socket", true, 1011));
    if (this.closed) return end("closing", true, 1001);
    const folder = this.folder();
    if (!this.ready()) return end("setup", true, 1013);
    // One at a time, as the clip's route allows one clip.
    if (this.active) return end("busy", true, 1013);
    this.active = session;
    wall = setTimeout(() => end("limit", false, 1008), limits.wall); wall.unref();
    // What arrives while the engine loads waits in order behind it.
    let chain: Promise<void> = this.engineFor(folder).then(loaded => {
      if (ended) return;
      engine = loaded.engine; if (loaded.fresh) detail.load_ms = loaded.ms;
      engine.begin(); began = true;
    }).catch(() => end("load", true, 1011));
    const heard = (result: Heard) => {
      detail.worst_ms = Math.max(detail.worst_ms, result.ms);
      const text = tidy(result.text);
      if (text.length > limits.characters) return end("limit", false, 1008);
      if (text === last) return;
      last = text;
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "draft", text }));
    };
    ws.on("message", (data: RawData, binary: boolean) => {
      if (ended || finishing) return;
      if (!Buffer.isBuffer(data)) return end("refused", true, 1003);
      if (!binary) {
        let message: { type?: unknown } | undefined;
        try { message = JSON.parse(String(data)); } catch { /* refused below */ }
        if (message?.type !== "end") return end("refused", true, 1003);
        // He stopped: the last words, then the socket closes.
        finishing = true;
        chain = chain.then(async () => {
          if (ended || !engine) return;
          const result = await engine.finish(); began = false;
          if (!ended) { heard(result); end("done", false, 1000); }
        }).catch(() => end("engine", true, 1011));
        return;
      }
      if (!data.length || data.length % 2) return end("refused", true, 1003);
      bytes += data.length; behind += data.length;
      if (bytes > limits.seconds * PER_SECOND) { data.fill(0); return end("limit", false, 1008); }
      // A PC too slow to keep up gives up the draft rather than show words long after they were said.
      if (behind > limits.behind * PER_SECOND) { data.fill(0); return end("behind", true, 1013); }
      const pcm = new Uint8Array(data.length), size = data.length; pcm.set(data); data.fill(0);
      chain = chain.then(async () => {
        if (ended || !engine) return void pcm.fill(0);
        const result = await engine.feed(pcm); behind -= size;
        if (!ended) heard(result);
      }).catch(() => end("engine", true, 1011));
    });
  }
}
export const liveDictation = new LiveDictation();
