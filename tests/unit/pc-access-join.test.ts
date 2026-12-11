// The three parts joined: the real switch, the real file, command and hands tools, called the way the toolbox calls
// them. Every tool in the plan's table is listed in the pc group; each asks the switch with its own level and gives the
// switch's refusal back in its plain words (closed refuses all; a level below refuses with what would work; a routine
// and a quiet look refuse all), and those refusals reach the record. The protected places are installed with the
// group, and pc_open asks them. Opening Full hands starts the screen helper (and its sign) at once, and every way
// access closes stops it; the real helper never starts inside a test. Nothing here touches the real PC: past the
// switch, the file tools see only a fenced test folder and the hands a made-up helper.
import "../isolate.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Closed, Gate, Level } from "../../src/hq/pc/contract.js";

const { installPc, pcSwitch } = await import("../../src/hq/pc/access.js");
const { pcAccess, pcProtect, setPcAccess } = await import("../../src/hq/pc/contract.js");
const { CLOSED, NOT_HIS, tooLow } = await import("../../src/hq/pc/words.js");
const { describeTool, listedTools, toolNames } = await import("../../src/hq/toolbox/tools.js");
const { runTool } = await import("../../src/hq/toolbox/calls.js");
const { beginBotTurn, endBotTurn } = await import("../../src/hq/toolbox/turns.js");
const { noteRequester } = await import("../../src/hq/turns/requester.js");
const { setHandsLaunch } = await import("../../src/hq/pc/hands/helper.js");
const { openDeps } = await import("../../src/hq/pc/hands/open.js");
const { handsSessionOf, handsTiming, stopAllHands } = await import("../../src/hq/pc/hands/session.js");
const { pcDrivers, setPcDrivers } = await import("../../src/hq/pc/files/drivers.js");
const { fs, ENV, HOME, noIndex, fakeRecycle } = await import("./pc-files-kit.js");
const { FakeHelper } = await import("./pc-hands-fake.js");
const { db } = await import("../../src/store/db.js");

// The plan's table: each tool and the level it needs.
const LEVEL: Record<string, Level> = {
  pc_find: 1, pc_list: 1, pc_read: 1, pc_view: 1, pc_copy_to_tavi: 1, pc_send_to_computer: 1,
  pc_write: 2, pc_make_folder: 2, pc_move: 2, pc_copy: 2, pc_delete: 2,
  pc_run: 3, pc_look: 3, pc_send_screenshot: 3, pc_click: 3, pc_hover: 3, pc_drag: 3, pc_scroll: 3, pc_type: 3, pc_keys: 3, pc_windows: 3, pc_focus: 3, pc_open: 3,
};
const GATED = Object.keys(LEVEL);

// Past the switch, the file tools see only the fenced test folder; the hands, a made-up helper.
setPcDrivers({ fs, env: ENV, home: HOME, search: noIndex, recycle: fakeRecycle(() => "This test's Recycle Bin is closed.").recycle, readers: pcDrivers().readers });
let fake = new FakeHelper();
setHandsLaunch(fake.launch);
handsTiming.settleMs = 1;

class Time {
  time = Date.parse("2026-12-08T09:00:00Z");
  tasks: { at: number; fn: () => void; active: boolean }[] = [];
  now = () => this.time;
  later = (fn: () => void, ms: number) => { const task = { at: this.time + ms, fn, active: true }; this.tasks.push(task); return () => { task.active = false; }; };
  advance(ms: number) { this.time += ms; for (const task of [...this.tasks]) if (task.active && task.at <= this.time) { task.active = false; task.fn(); } }
}
const time = new Time();
let level: "open" | "paused" = "open";
const allowed = new Set(["pebble", "tim"]);
const install = () => installPc({ now: time.now, later: time.later, level: () => level, allowed: (b) => allowed.has(b), pinSet: () => true, changed: () => {}, onLevel: () => () => {} });
let installed = install();
const s = pcSwitch()!;

// A switch that passes the real gate's verdict through, except that a pass stops there: nothing past the gate runs in
// the matrix below. Every question asked of the gate is kept.
let stopAtGate = true;
const asked: { need: Level; ok: boolean }[] = [];
const watching = () => { const w = pcSwitch()!; setPcAccess({
  current: () => w.current(), note: (g, ctx, tool, kind, words) => w.note(g, ctx, tool, kind, words), onClose: (fn) => w.onClose(fn),
  gate: (ctx, need): Gate => { const g = w.gate(ctx, need); asked.push({ need, ok: g.ok }); return g.ok && stopAtGate ? { ok: false, why: `PASSED ${need}` } : g; },
}); };
watching();

// Made-up arguments that pass each tool's own schema.
const OVERRIDE: Record<string, unknown> = { keys: "ctrl+s", target: "notepad", command: "Get-Date", how: "new", by: "name", words: "quote", text: "hello", window: "Untitled - Notepad" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sample(schema: any, key = ""): unknown {
  if (key in OVERRIDE) return OVERRIDE[key];
  if (schema.anyOf) return sample(schema.anyOf[0], key);
  if (schema.enum) return schema.enum[0];
  if (schema.const !== undefined) return schema.const;
  switch (schema.type) {
    case "string": return /path|from|to\b|^in$|folder/.test(key) ? "C:\\Example\\Jobs\\quote.txt" : "a".repeat(Math.max(1, schema.minLength ?? 1));
    case "integer": case "number": return schema.minimum ?? (schema.exclusiveMinimum !== undefined ? schema.exclusiveMinimum + 1 : 1);
    case "boolean": return false;
    case "array": return [sample(schema.items ?? {}, key)];
    case "object": return Object.fromEntries((schema.required ?? []).map((k: string) => [k, sample(schema.properties?.[k] ?? {}, k)]));
  }
  return "a";
}
const tools = listedTools("pc");
const args = (name: string) => sample(describeTool(tools.find((t) => t.name === name)!).inputSchema);

function ownTurn(bot = "pebble") {
  const job = `lh-${bot}-${randomUUID()}`;
  noteRequester(job, true);
  return beginBotTurn(bot, { job_id: job, origin: null, test: false, background: false });
}
const text = (r: { content: { type: string; text?: string }[] }) => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
async function call(bot: string, name: string, lane: "chat" | "work" = "chat", given?: unknown) {
  return text(await runTool(bot, "pc", name, given ?? args(name), () => "open", lane));
}
const refusedLines = () => (db.prepare("SELECT tool, words FROM pc_access_log WHERE kind = 'refused' ORDER BY id").all() as { tool: string; words: string }[]);
// The same refusal again in one request is one line with a count ("... (27 times)", record.ts): refusals are counted.
const times = (lines: { words: string }[], match: (words: string) => boolean) =>
  lines.reduce((n, l) => { const m = / \((\d+) times\)$/.exec(l.words); return match(m ? l.words.slice(0, m.index) : l.words) ? n + Number(m?.[1] ?? 1) : n; }, 0);

try {
  // Every tool of the three parts is listed in the pc group, whatever the access.
  assert.deepEqual(toolNames("pc").sort(), ["pc_access", "pc_ask_for_access", ...GATED].sort());
  // The protected places are installed with the group: an ordinary place is allowed (the closed default refuses all).
  assert.equal(pcProtect()("C:\\Example\\Jobs\\quote.txt", false), null);
  assert.match(pcProtect()("C:\\Example\\.ssh\\config", false) ?? "", /\.ssh holds keys or sign-ins/);

  // Closed: every tool refuses with the switch's words, and nothing reaches the record (there is no access to put it in).
  let ctx = ownTurn();
  for (const name of GATED) assert.equal(await call("pebble", name), CLOSED, `${name} while closed`);
  endBotTurn("pebble");
  assert.deepEqual(asked.map((a) => a.need), GATED.map((n) => LEVEL[n]), "each tool asks the switch once, with its own level");

  // Open at each level: a tool at or below it passes the switch, one above it is refused with what would work.
  for (const open of [1, 2, 3] as const) {
    s.open({ bot: "pebble", level: open, minutes: 15, from: "pc" });
    ctx = ownTurn();
    for (const name of GATED) {
      const need = LEVEL[name], said = await call("pebble", name);
      assert.equal(said, need <= open ? `PASSED ${need}` : tooLow(open, need), `${name} at level ${open}`);
    }
    endBotTurn("pebble");
    s.close("owner");
  }
  // A level 1 or 2 grant (only from code: the apps open all of it): refusals of tools above it are in the record, in the
  // switch's words, which do not name levels.
  const lines = refusedLines();
  assert.equal(times(lines, (w) => w === "Refused: it needs more than was opened"), GATED.filter((n) => LEVEL[n] > 1).length + GATED.filter((n) => LEVEL[n] > 2).length, JSON.stringify(lines));

  // A routine and a quiet look refuse every tool, even at Full hands; so does another bot's turn.
  s.open({ bot: "pebble", level: 3, minutes: 15, from: "pc" });
  const before = refusedLines().length;
  const routine = beginBotTurn("pebble", { job_id: `routine-${randomUUID()}`, origin: null, test: false, background: true });
  for (const name of GATED) assert.equal(await call("pebble", name), NOT_HIS, `${name} on a routine`);
  endBotTurn("pebble");
  const quiet = beginBotTurn("pebble", { job_id: `look-${randomUUID()}`, origin: null, test: false, background: true, unasked: true }, "work");
  for (const name of GATED) assert.equal(await call("pebble", name, "work"), NOT_HIS, `${name} on a quiet look`);
  endBotTurn("pebble", "work");
  void routine; void quiet;
  ctx = ownTurn("tim");
  for (const name of GATED) assert.equal(await call("tim", name), CLOSED, `${name} for another bot`);
  endBotTurn("tim");
  // The file, command and hands tools' refusals reach the record the same way.
  const after = refusedLines().slice(before);
  assert.equal(times(after, (w) => w.startsWith("Refused: not his own request")), GATED.length * 2);
  assert.equal(times(after, (w) => w === "Refused: access is open for another bot"), GATED.length);
  assert.ok(after.length <= 3, "one line for each request's repeated refusal, counted, not a line each");
  s.close("owner");

  // pc_open asks the protected places (the real gate this time, and the made-up helper behind it).
  stopAtGate = false;
  openDeps.real = (p: string) => p;
  s.open({ bot: "pebble", level: 3, minutes: 15, from: "pc" });
  ctx = ownTurn();
  const open = await call("pebble", "pc_open", "chat", { target: "C:\\Example\\.ssh\\config" });
  endBotTurn("pebble");
  assert.match(open, /\.ssh holds keys or sign-ins, so it stays closed, even with access open\./);
  assert.ok(refusedLines().some((l) => l.tool === "pc_open" && /\.ssh/.test(l.words)), "pc_open's refusal is in the record");
  assert.deepEqual(fake.opened, [], "nothing was opened");
  s.close("owner");

  // Full hands starts the helper and its sign the moment he opens it, and every way access closes stops it.
  const started = async () => { for (let i = 0; i < 200 && !(fake.alive && fake.ops("sign").length); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(fake.alive, "the helper started at once"); assert.ok(fake.ops("sign").length, "the sign is up"); };
  const stops = async (cause: Closed, close: () => void) => {
    fake = new FakeHelper(); setHandsLaunch(fake.launch);
    s.open({ bot: "pebble", level: 3, minutes: 15, from: "pc" });
    await started();
    assert.ok(handsSessionOf("pebble"), cause);
    close();
    for (let i = 0; i < 200 && fake.alive; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(fake.alive, false, `${cause}: the helper is stopped`);
    assert.equal(fake.kills, 1, `${cause}: killed once`);
    assert.equal(handsSessionOf("pebble"), null);
  };
  await stops("owner", () => s.close("owner"));
  await stops("bot", () => s.close("bot"));
  await stops("timer", () => time.advance(15 * 60_000));
  await stops("safety", () => { level = "paused"; s.check(); level = "open"; });
  await stops("bot-gone", () => { allowed.delete("pebble"); s.check(); allowed.add("pebble"); });
  await stops("replaced", () => s.open({ bot: "tim", level: 1, minutes: 15, from: "pc" }));
  s.close("owner");
  await stops("restart", () => { installed.close(); });
  installed = install(); watching();
  const s2 = pcSwitch()!;
  // Look and Look and change files start nothing.
  fake = new FakeHelper(); setHandsLaunch(fake.launch);
  for (const l of [1, 2] as const) { s2.open({ bot: "pebble", level: l, minutes: 15, from: "pc" }); await new Promise((r) => setTimeout(r, 30)); }
  assert.equal(fake.launches, 0, "no helper below Full hands");
  s2.close("owner");
  // Inside a test the real helper never starts: opening Full hands with it in place starts nothing and breaks nothing.
  setHandsLaunch(null);
  s2.open({ bot: "pebble", level: 3, minutes: 15, from: "pc" });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(handsSessionOf("pebble"), null);
  assert.equal(pcAccess().current()?.level, 3, "access stays open");
  s2.close("owner");
  console.log("pc-access-join: every tool listed and gated by level, routine and quiet look refused, refusals recorded, protected places with pc_open, Full hands' helper from opening to every close");
} finally {
  stopAllHands("test"); setHandsLaunch(null); installed.close();
}
