import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../store/db.js";
import { audit } from "../store/log.js";
import { configuredEngine } from "../recordings/service.js";
import type { SpeechEngine } from "../recordings/engine.js";
import { liveDictation } from "./dictation-live.js";

const missing = "Speaking a message needs the speech program, which is not set up on this PC.";
const types: Record<string, string> = { "audio/mp4": "m4a", "audio/webm": "webm", "audio/ogg": "ogg", "audio/wav": "wav", "audio/mpeg": "mp3" };
type Detail = { seconds: number; characters: number; elapsed: number; cut: boolean; failed: boolean; step: string };
type Deps = { engine?: () => SpeechEngine | undefined; work?: string; log?: (detail: Detail) => void; now?: () => number;
  timer?: (fn: () => void, ms: number) => () => void; live?: { ready(): boolean; close(): Promise<void> } };

export class Dictation {
  private active?: { stop: AbortController; done: Promise<void> };
  private closed = false;
  constructor(private deps: Deps = {}) {}
  private engine() { return (this.deps.engine ?? configuredEngine)(); }
  private live() { return this.deps.live ?? liveDictation; }
  async close() { this.closed = true; this.active?.stop.abort(); await Promise.all([this.active?.done, this.live().close()]); }
  async handle(req: IncomingMessage, res: ServerResponse) {
    const reply = (status: number, value: unknown) => {
      if (res.destroyed) return;
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "Connection": "close" });
      res.end(JSON.stringify(value));
    };
    // live: his words can also show while he speaks (dictation-live.ts); the clip is still written up as before.
    if (req.method === "GET") { const ready = !this.closed && !!this.engine(); reply(200, { ready, live: ready && this.live().ready() }); return; }
    if (req.method !== "POST") { reply(405, { error: "Send a sound clip to write it down." }); return; }
    let answer: { status: number; value: unknown } | undefined;
    const send = (status: number, value: unknown) => { answer = { status, value }; };
    const started = (this.deps.now ?? Date.now)();
    const detail: Detail = { seconds: 0, characters: 0, elapsed: 0, cut: false, failed: true, step: "type" };
    let status = 400, message = "Send a sound clip in a supported audio type.", folder: string | undefined;
    let release!: () => void, cancelTimer: (() => void) | undefined;
    const stop = new AbortController();
    const dropped = () => stop.abort();
    const abort = new Promise<never>((_, reject) => stop.signal.addEventListener("abort", () => reject(new Error()), { once: true }));
    // A refused request may never need this promise.
    void abort.catch(() => {});
    try {
      const match = /^\s*(audio\/[a-z0-9]+)\s*(?:;\s*codecs\s*=\s*(?:"[^"\r\n]+"|[\w.,-]+)\s*)?$/i.exec(req.headers["content-type"] ?? "");
      const extension = match && types[match[1].toLowerCase()];
      if (!extension) return send(status, { error: message });
      detail.step = "setup"; message = missing; status = 503;
      const engine = this.engine(); if (!engine) return send(status, { error: message });
      detail.step = "busy"; message = "Still working on the last one."; status = 409;
      if (this.active) return send(status, { error: message });
      if (this.closed) { message = "Speaking a message has stopped while the app closes."; return send(503, { error: message }); }
      this.active = { stop, done: new Promise<void>(resolve => { release = resolve; }) };
      req.once("aborted", dropped); res.once("close", dropped);
      cancelTimer = (this.deps.timer ?? ((fn, ms) => { const timer = setTimeout(fn, ms); timer.unref(); return () => clearTimeout(timer); }))(() => {
        status = 504; message = "Writing that down took too long. Try a shorter message."; stop.abort();
      }, 60_000);
      // This needs no open safety switch: it sends nothing and starts no bot work.
      detail.step = "upload"; status = 400; message = "The sound clip did not arrive. Try again.";
      const parent = this.deps.work ?? path.join(DATA_DIR, "recording-work");
      await mkdir(parent, { recursive: true, mode: 0o700 });
      folder = await mkdtemp(path.join(parent, "dictation-"));
      const file = path.join(folder, `clip.${extension}`), handle = await open(file, "wx", 0o600);
      let size = 0;
      try {
        const parts = req.iterator({ destroyOnReturn: false });
        while (true) {
          stop.signal.throwIfAborted();
          const part = await Promise.race([parts.next(), abort]); if (part.done) break;
          const bytes = part.value as Buffer;
          try {
            size += bytes.length;
            if (size > 8 * 1024 * 1024) { status = 413; message = "That sound clip is too large. Keep it under 8 MB."; throw new Error(); }
            await handle.writeFile(bytes);
          } finally { bytes.fill(0); }
        }
      } finally { await handle.close(); }
      stop.signal.throwIfAborted();
      detail.step = "speech"; status = 502; message = "The speech program could not write that down. Try again.";
      const words: string[] = [];
      const run = engine.transcribe(file, stop.signal, piece => {
        if (detail.cut || stop.signal.aborted) return;
        if (!piece || !Number.isFinite(piece.start) || piece.start < 0) throw new Error();
        if (piece.start > 180) { detail.cut = true; stop.abort(); return; }
        if (!Number.isFinite(piece.end) || piece.start < detail.seconds || piece.end < piece.start || piece.end > 7 * 24 * 3600 || typeof piece.text !== "string" || piece.text.length > 12000 || detail.characters + piece.text.length > 200000) throw new Error();
        const text = piece.text.trim(); if (text) words.push(text);
        detail.seconds = piece.end; detail.characters += piece.text.length;
      });
      try { await Promise.race([run, abort]); } catch { if (!detail.cut) throw new Error(); }
      finally {
        // The adapter kills its child and removes its own work before settling.
        if (stop.signal.aborted) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([run.catch(() => {}), new Promise<void>(resolve => { timer = setTimeout(resolve, 3500); timer.unref(); })]);
          clearTimeout(timer);
        }
      }
      const text = words.join(" ").trim(); detail.characters = text.length; detail.failed = false; detail.step = "done";
      send(200, { text, seconds: detail.seconds, cut: detail.cut });
    } catch { send(status, { error: message }); }
    finally {
      cancelTimer?.(); req.off("aborted", dropped); res.off("close", dropped);
      // Stop reading an oversized or dropped upload without keeping its remaining bytes.
      if (!req.complete) { req.pause(); if (res.writableFinished || res.destroyed) req.destroy(); else res.once("finish", () => req.destroy()); }
      try { if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
      catch { detail.failed = true; detail.step = "cleanup"; send(503, { error: "The temporary sound clip could not be cleared. Close the app before trying again." }); }
      finally {
        if (release) { this.active = undefined; release(); }
        detail.elapsed = Math.max(0, (this.deps.now ?? Date.now)() - started);
        (this.deps.log ?? (value => audit("user", "dictation", null, value)))(detail);
        if (answer) reply(answer.status, answer.value);
      }
    }
  }
}
export const dictation = new Dictation();
