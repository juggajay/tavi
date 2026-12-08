// Shared by the pc-files and pc-run tests (not a test itself). Everything real happens inside one folder under
// tests/.tmp: the real file system is used only through a fence that throws on any path outside it, the Windows
// Search index and the Recycle Bin are made up, the environment is made up (no real user name in it), and access is a
// made-up switch whose record lines are kept here. Import ../isolate.js first, then this.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TurnCtx } from "../../src/brain/turn.js";
import { pcProtect, setPcAccess, setPcProtect, type Closed, type Grant, type Kind, type Level, type PcAccess } from "../../src/hq/pc/contract.js";
import { fencedFs, pcDrivers, realFs, setPcDrivers, type Env, type Found, type PcFs, type PcReaders, type PcRecycle, type PcSearch } from "../../src/hq/pc/files/drivers.js";
import { protectFor } from "../../src/hq/pc/files/protect.js";
import { argumentSchema } from "../../src/hq/toolbox/tools.js";
import { beginBotTurn, endBotTurn } from "../../src/hq/toolbox/turns.js";
import type { TurnLane } from "../../src/hq/toolbox/lanes.js";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const TMP = path.join(REPO, "tests", ".tmp", `pc-${process.pid}-${randomUUID().slice(0, 8)}`);
export const HOME = path.join(TMP, "home");
mkdirSync(HOME, { recursive: true });

const links: string[] = [];
process.on("exit", () => {
  // Links first (removing a link never touches what it leads to), then the folder.
  for (const l of links) try { unlinkSync(l); } catch { /* gone */ }
  try { rmSync(TMP, { recursive: true, force: true }); } catch { /* swept later */ }
});

/** Every file call and record line, in order, to check that the record comes first. */
export const events: string[] = [];
export const fs: PcFs = fencedFs(realFs, TMP, (op, p) => events.push(`fs:${op}:${p}`));

/** A made-up PC's settings: every folder is inside the test folder, and no one's name is in any of it. */
export const ENV: Env = {
  USERPROFILE: HOME,
  APPDATA: path.join(HOME, "AppData", "Roaming"),
  LOCALAPPDATA: path.join(HOME, "AppData", "Local"),
  ProgramData: path.join(TMP, "ProgramData"),
  ProgramFiles: path.join(TMP, "Program Files"),
  "ProgramFiles(x86)": path.join(TMP, "Program Files (x86)"),
  SystemRoot: path.join(TMP, "Windows"),
  windir: path.join(TMP, "Windows"),
  TEMP: path.join(TMP, "temp"),
  TMP: path.join(TMP, "temp"),
};
export const TAVI = { data: [path.join(TMP, "tavi", "data-v3"), path.join(TMP, "tavi", "data")], program: [path.join(TMP, "tavi")] };

/** A file under the test folder (made with its folders). */
export function put(rel: string, body: string | Buffer = "x") {
  const p = path.isAbsolute(rel) ? rel : path.join(HOME, rel);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, body);
  return p;
}
export function junction(target: string, at: string) {
  symlinkSync(target, at, "junction");
  links.push(at);
}
export function hardLink(target: string, at: string) {
  linkSync(target, at);
}

export type Line = { tool: string; kind: Kind; words: string; state: "noted" | "done" | "failed"; after?: string };
/** A made-up switch: open for one bot at one level, with its record lines kept. */
export function fakeAccess(bot: string, level: Level) {
  let n = 0;
  let grant: Grant | null = { id: `grant-${++n}`, bot, level, openedAt: Date.now(), until: null, from: "pc" };
  const lines: Line[] = [];
  const listeners = new Set<(g: Grant, why: Closed) => void>();
  const access: PcAccess = {
    current: () => grant,
    gate(ctx, need) {
      if (!grant || ctx.bot !== grant.bot) return { ok: false, why: "Access to his PC is closed. If he asked for something there, call pc_ask_for_access with the level and why. Nothing was done." };
      if (ctx.test) return { ok: false, why: "This is not his own request (a routine, quiet look, test or another bot). Nothing was done." };
      if (grant.level < need) return { ok: false, why: `Access is open at level ${grant.level}; this needs level ${need}. Ask with pc_ask_for_access. Nothing was done.` };
      return { ok: true, grant };
    },
    note(_g, _ctx, tool, kind, words) {
      const line: Line = { tool, kind, words, state: "noted" };
      lines.push(line);
      events.push(`note:${tool}:${kind}:${words}`);
      return { done(ok, after) { line.state = ok ? "done" : "failed"; line.after = after; } };
    },
    onClose(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
  return {
    access, lines,
    get grant() { return grant; },
    close(why: Closed = "owner") { const g = grant; grant = null; if (g) for (const fn of [...listeners]) fn(g, why); },
    open(l: Level) { grant = { id: `grant-${++n}`, bot, level: l, openedAt: Date.now(), until: null, from: "pc" }; },
    listening: () => listeners.size,
  };
}

/** A made-up Recycle Bin inside the test folder: moves things there, or refuses the ones named. */
export function fakeRecycle(refuse: (p: string) => string | null = () => null) {
  const bin = path.join(TMP, "RecycleBin");
  mkdirSync(bin, { recursive: true });
  const asked: string[] = [];
  const recycle: PcRecycle = {
    async recycle(paths) {
      return paths.map((p) => {
        asked.push(p);
        const why = refuse(p);
        if (why) return { ok: false as const, why };
        renameSync(p, path.join(bin, `${asked.length}-${path.basename(p)}`));
        return { ok: true as const };
      });
    },
  };
  return { recycle, asked, bin };
}

export const noIndex: PcSearch = { index: async () => ({ unavailable: "the index is off in this test" }) };
export const indexOf = (found: Found[]): PcSearch => ({ index: async () => ({ found }) });

/** Installs the fence, the made-up PC and switch; returns the way to put everything back. */
export function useFakes(o: { access: PcAccess; search?: PcSearch; recycle?: PcRecycle; readers?: Partial<PcReaders>; env?: Env; fsOverride?: PcFs }) {
  const before = pcProtect();
  const restore = setPcDrivers({
    fs: o.fsOverride ?? fs, env: o.env ?? ENV, home: HOME, search: o.search ?? noIndex,
    recycle: o.recycle ?? fakeRecycle(() => "This test's Recycle Bin is closed.").recycle,
    readers: { ...pcDrivers().readers, ...o.readers },
  });
  setPcProtect(protectFor(o.env ?? ENV, TAVI));
  setPcAccess(o.access);
  return () => { restore(); setPcProtect(before); setPcAccess(null); };
}

let turnN = 0;
export function turn(bot: string, lane: TurnLane = "chat", test = false): TurnCtx {
  return beginBotTurn(bot, { job_id: `lh-${bot}-${++turnN}`, origin: null, test, background: false }, lane);
}
export const end = (bot: string, lane: TurnLane = "chat") => endBotTurn(bot, lane);

export type Answer = { error: boolean; text: string; data: Record<string, unknown>; images: { data: string; mimeType: string }[] };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tool = { name: string; inputSchema: any; handler: (args: any, extra: any) => Promise<any> };
/** Calls a tool the way the toolbox does: its arguments checked by its own schema first. */
export async function call(tools: Tool[], name: string, args: Record<string, unknown>): Promise<Answer> {
  const t = tools.find((x) => x.name === name);
  assert.ok(t, `no tool ${name}`);
  const parsed = argumentSchema(t.inputSchema).parse(args);
  const r = await t.handler(parsed, {});
  const text = (r.content as { type: string; text?: string }[]).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  let data: Record<string, unknown> = {};
  try { data = JSON.parse(text); } catch { /* plain words */ }
  return { error: r.isError === true, text, data, images: (r.content as { type: string; data: string; mimeType: string }[]).filter((c) => c.type === "image") };
}

export const fsCalls = () => events.filter((e) => e.startsWith("fs:")).length;
export const exists = existsSync;
