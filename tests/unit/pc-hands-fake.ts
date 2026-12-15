// A made-up screen helper for the hands' tests: it answers the JSON lines the real one would, from scripted made-up
// screens, windows and a made-up picture. It never captures, moves, presses or lists anything real. It also checks what
// Tavi sends it: only plain ASCII lines, only points on a monitor, typing in pieces of at most 20 characters, picture
// sizes within the limits, and a sign with its glow's colour as "#rrggbb" and whether the bot is acting.
import assert from "node:assert/strict";
import { z } from "zod";
import type { TurnCtx } from "../../src/brain/turn.js";
import type { Closed, Grant, Kind, Level, PcAccess } from "../../src/hq/pc/contract.js";
import { pcHandsTools } from "../../src/hq/pc/hands/index.js";
import type { HelperLink } from "../../src/hq/pc/hands/helper.js";
import { KEY_NAMES } from "../../src/hq/pc/hands/keys.js";
import { MAX_PIXELS, MAX_SIDE } from "../../src/hq/pc/hands/screens.js";

/** Three made-up monitors: a 4K main screen at 150%, one to the left and above it at 100%, one standing on end at 125%. */
export const MONITORS = [
  { device: "\\\\.\\DISPLAY1", left: 0, top: 0, width: 3840, height: 2160, dpi: 144, primary: true },
  { device: "\\\\.\\DISPLAY2", left: -1920, top: -300, width: 1920, height: 1080, dpi: 96, primary: false },
  { device: "\\\\.\\DISPLAY3", left: 3840, top: 0, width: 1440, height: 2560, dpi: 120, primary: false },
];
export const PICTURE = Buffer.from("a made-up picture of a made-up screen").toString("base64");

export type FakeWindow = { id: number; title: string; program: string; left: number; top: number; width: number; height: number; minimized: boolean; front: boolean; tavi: boolean };
export const WINDOWS: FakeWindow[] = [
  { id: 1001, title: "Untitled - Notepad", program: "notepad", left: 100, top: 100, width: 1600, height: 1000, minimized: false, front: true, tavi: false },
  { id: 1002, title: "Inbox - Mail", program: "mailapp", left: -1900, top: -280, width: 1800, height: 1000, minimized: false, front: false, tavi: false },
  { id: 1003, title: "Tavi", program: "Tavi", left: 3900, top: 100, width: 1300, height: 2000, minimized: false, front: false, tavi: true },
  { id: 1004, title: "Budget.xlsx - Excel", program: "excel", left: 0, top: 0, width: 800, height: 600, minimized: true, front: false, tavi: false },
];

type Req = Record<string, unknown> & { op: string; id?: number };
type Reply = Record<string, unknown>;

export const CLOSED_WORDS = "Access to his PC is closed. If he asked for something there, call pc_ask_for_access with the level and why. Nothing was done.";
export type RecordLine = { tool: string; kind: Kind; words: string; done?: { ok: boolean; words?: string } };

/** A small stand-in for the switch (track A's): one grant for "pebble" (or the bot given), a record kept in memory, and close causes. */
export function fakeAccess(log: string[] = [], bot = "pebble") {
  let grant: Grant | null = { id: "grant-1", bot, level: 3, openedAt: Date.now(), until: Date.now() + 42 * 60_000, from: "pc" };
  const lines: RecordLine[] = [];
  const closers = new Set<(g: Grant, why: Closed) => void>();
  const access: PcAccess = {
    current: () => grant,
    gate: (ctx: TurnCtx, need: Level) => {
      log.push("gate");
      if (!grant) return { ok: false, why: CLOSED_WORDS };
      if (ctx.test || ctx.unasked || ctx.bot !== grant.bot) return { ok: false, why: "This is not his own request. Nothing was done." };
      if (need > grant.level) return { ok: false, why: `Access is open at level ${grant.level}; this needs Full hands. Ask with pc_ask_for_access (level ${need}). Nothing was done.` };
      return { ok: true, grant };
    },
    note: (_g, _ctx, tool, kind, words) => {
      const line: RecordLine = { tool, kind, words };
      lines.push(line);
      log.push(`note:${tool}`);
      return { done: (ok, w) => { line.done = { ok, words: w }; log.push(`done:${tool}`); } };
    },
    onClose: (fn) => { closers.add(fn); return () => { closers.delete(fn); }; },
  };
  return {
    access, lines, closers,
    get grant() { return grant; },
    close(why: Closed = "owner") { const g = grant; grant = null; if (g) for (const fn of [...closers]) fn(g, why); },
    open(level: Level = 3, id = `grant-${Math.random().toString(36).slice(2, 8)}`) { grant = { id, bot, level, openedAt: Date.now(), until: Date.now() + 15 * 60_000, from: "pc" }; },
  };
}

export type Called = { error: boolean; text: string; images: { type: string; data: string; mimeType: string }[]; parts: number };
/** Calls one hands tool as the toolbox would: its arguments checked by its own schema first. */
export async function callHands(ctx: TurnCtx, name: string, args: Record<string, unknown> = {}): Promise<Called> {
  const t = pcHandsTools(ctx).find((x) => x.name === name);
  assert.ok(t, `a hands tool called ${name}`);
  const parsed = z.object(t.inputSchema as z.ZodRawShape).parse(args);
  const out = (await t.handler(parsed, {})) as { isError?: boolean; content: { type: string; text?: string; data?: string; mimeType?: string }[] };
  return {
    error: out.isError === true,
    text: out.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"),
    images: out.content.filter((c) => c.type === "image") as Called["images"],
    parts: out.content.length,
  };
}

export class FakeHelper {
  launches = 0;
  kills = 0;
  alive = false;
  requests: Req[] = [];
  monitors = structuredClone(MONITORS);
  mark = "layout-1";
  windows: FakeWindow[] = structuredClone(WINDOWS);
  ownerControl = false;
  seq = 0;
  locked = false;
  passwordBox = false;
  beats = true;
  /** Everything typed, to check pieces add up (the tests check it never reaches the record). */
  typed = "";
  pressed: string[][] = [];
  opened: string[] = [];
  signs: { text: unknown; frame: unknown; colour: unknown; acting: unknown }[] = [];
  /** A test's own answer for a request, or nothing for the usual one. */
  onRequest?: (req: Req) => Reply | null | undefined;
  /** Hold answers to these operations until release() is called. */
  hold = new Set<string>();
  private held: (() => void)[] = [];
  private lineFn: (line: string) => void = () => {};
  private exitFn: (why: string) => void = () => {};

  constructor(private log: string[] = []) {}

  launch = (): HelperLink => {
    this.launches++;
    this.alive = true;
    this.ownerControl = false;
    return {
      send: (line) => this.receive(line),
      onLine: (fn) => { this.lineFn = fn; },
      onExit: (fn) => { this.exitFn = fn; },
      kill: () => { this.kills++; this.end("killed"); },
    };
  };

  emit(msg: Reply) { setImmediate(() => { if (this.alive) this.lineFn(JSON.stringify(msg)); }); }
  beat() { this.emit({ event: "beat", watch: "hooks", alive: true, locked: this.locked, seq: this.seq }); }
  /** He touches his own mouse or keyboard. */
  owner(what = "move") { if (this.ownerControl) return; this.ownerControl = true; this.seq++; this.emit({ event: "owner", seq: this.seq, what }); }
  /** The helper crashes. */
  die() { this.end("exit"); }
  release() { const h = this.held; this.held = []; for (const f of h) f(); }
  ops(op: string) { return this.requests.filter((r) => r.op === op); }

  private end(why: string) {
    if (!this.alive) return;
    this.alive = false;
    const fn = this.exitFn;
    setImmediate(() => fn(why));
  }

  private receive(line: string) {
    assert.match(line, /^[\x20-\x7e]*$/, "only plain ASCII crosses to the helper");
    if (!this.alive) return;
    const req = JSON.parse(line) as Req;
    this.requests.push(req);
    this.log.push(`helper:${req.op}`);
    if (req.op === "bye") return;
    const answer = () => {
      if (!this.alive) return;
      const reply = this.onRequest?.(req) ?? this.answer(req);
      if (this.beats) this.beat();
      this.emit({ ...reply, id: req.id });
    };
    if (this.hold.has(req.op)) this.held.push(answer); else answer();
  }

  private inside(x: number, y: number) {
    return this.monitors.some((m) => x >= m.left && y >= m.top && x < m.left + m.width && y < m.top + m.height);
  }
  private windowAt(x: number, y: number) {
    return this.windows.find((w) => !w.minimized && x >= w.left && y >= w.top && x < w.left + w.width && y < w.top + w.height) ?? null;
  }
  private front() { return this.windows.find((w) => w.front) ?? null; }
  private input(): Reply | null {
    if (this.ownerControl) return { ok: false, why: "owner", seq: this.seq };
    if (this.locked) return { ok: false, why: "locked" };
    return null;
  }
  private pointer(req: Req, points: [string, string][]): Reply | null {
    if (req.layout !== this.mark) return { ok: false, why: "layout", monitors: this.monitors, mark: this.mark };
    for (const [xk, yk] of points) {
      const x = req[xk] as number, y = req[yk] as number;
      assert.ok(Number.isInteger(x) && Number.isInteger(y), "real pixels are whole numbers");
      assert.ok(this.inside(x, y), `Tavi sent a point on no monitor: ${x}, ${y}`);
    }
    const no = this.input();
    if (no) return no;
    for (const [xk, yk] of points) {
      const w = this.windowAt(req[xk] as number, req[yk] as number);
      if (w?.tavi) return { ok: false, why: "tavi", window: w };
    }
    return null;
  }

  /** The usual answer to a request. */
  answer(req: Req): Reply {
    switch (req.op) {
      case "hello": return { ok: true, monitors: this.monitors, mark: this.mark, watch: "hooks", alive: true, locked: this.locked, seq: this.seq, dpi: true };
      case "screens": return { ok: true, monitors: this.monitors, mark: this.mark };
      case "look": {
        const { width, height, pw, ph } = req as unknown as Record<string, number>;
        assert.ok(pw >= 1 && ph >= 1 && Math.max(pw, ph) <= MAX_SIDE && pw * ph <= MAX_PIXELS && pw <= width && ph <= height, `picture size ${pw}x${ph} of ${width}x${height}`);
        if (this.locked) return { ok: false, why: "locked" };
        return { ok: true, jpeg: PICTURE, cursor: { x: 1920, y: 1080 }, windows: this.windows };
      }
      case "front": return { ok: true, window: this.front() };
      case "windows": return { ok: true, windows: this.windows };
      case "click": case "hover": case "scroll": {
        const no = this.pointer(req, [["x", "y"]]);
        return no ?? { ok: true, window: this.windowAt(req.x as number, req.y as number) };
      }
      case "drag": {
        const no = this.pointer(req, [["x", "y"], ["to_x", "to_y"]]);
        return no ?? { ok: true, window: this.windowAt(req.x as number, req.y as number) };
      }
      case "type": case "keys": {
        if (req.op === "type") assert.ok(Array.from(req.text as string).length <= 20, "typing goes in pieces of at most 20 characters");
        if (req.op === "keys") for (const k of req.combo as string[]) assert.ok(KEY_NAMES.includes(k), `a key the helper knows: ${k}`);
        const no = this.input();
        if (no) return no;
        const w = this.front();
        if (w?.tavi) return { ok: false, why: "tavi", window: w };
        if (this.passwordBox) return { ok: false, why: "password", window: w };
        if (req.op === "type") this.typed += req.text as string; else this.pressed.push(req.combo as string[]);
        return { ok: true, window: w };
      }
      case "focus": {
        const w = this.windows.find((x) => x.id === req.window);
        if (!w) return { ok: false, why: "gone" };
        if (w.tavi) return { ok: false, why: "tavi", window: w };
        const no = this.input();
        if (no) return no;
        for (const x of this.windows) x.front = x === w;
        w.minimized = false;
        return { ok: true, window: w };
      }
      case "open": {
        const no = this.input();
        if (no) return no;
        this.opened.push(req.target as string);
        return { ok: true };
      }
      case "sign":
        assert.match(String(req.colour), /^#[0-9a-f]{6}$/, "the glow's colour is always #rrggbb");
        assert.equal(typeof req.acting, "boolean", "and whether the bot is acting is always said");
        this.signs.push({ text: req.text, frame: req.frame, colour: req.colour, acting: req.acting }); return { ok: true, excluded: true };
      case "hand-back": this.ownerControl = false; return { ok: true, seq: this.seq };
    }
    return { ok: false, why: "unknown" };
  }
}
