// The second set of hands: a chosen part of Cua Driver's tools, offered to the bot as pcx_<the driver's own name>. Each
// one asks the switch first (Full hands), writes its record line before acting and finishes it after (no pictures, and
// typed text only by its length), refuses Tavi's own windows and typing into password boxes, asks the protected places
// before opening a file, and then forwards the call to this access's driver child, handing back its words and its first
// picture. Only the arguments listed here reach the driver: anything else a bot sends is dropped by the schema.
//
// Left out, on purpose: update checks, config writes, extensions, recording and replay, cursor themes and the agent
// cursor's settings (its badge too, new in 0.73), sessions, diagnostics, the deprecated tools, the real-pointer move and
// every action at a point on the whole screen (scope desktop: the driver moves his real pointer there), run_script (its
// calls happen inside the driver, out of reach of these checks and the record; run_steps covers fixed batches, each step
// checked), reading the clipboard (it may hold a password he just copied), browser downloads (it needs an approval step
// the gateway does not have; a click on the link downloads as usual) and the visual parser (it needs an optional
// extension). Works with 0.62.1 and 0.73.2: an argument the installed copy's own list lacks is refused in plain words.
// While he has taken the mouse and keyboard, nothing that goes through them or brings a window forward is sent.
import path from "node:path";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx } from "../../../brain/turn.js";
import { pcSwitch } from "../access.js";
import { pcAccess, type Grant, type Kind, type PcTools } from "../contract.js";
import { openTarget, type OpenTarget } from "../hands/open.js";
import { cuaPathOk } from "./child.js";
import { handsChoice } from "./choice.js";
import { isTaviAddress, structured, textOf } from "./know.js";
import { cuaFor, cuaTiming, SESSION, type Called, type CuaSession, type Stop } from "./session.js";
import * as W from "./words.js";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Out = { isError?: boolean; content: Content[] };
const say = (text: string): Out => ({ content: [{ type: "text", text }] });
const refuse = (text: string): Out => ({ isError: true, content: [{ type: "text", text }] });
const isOut = (u: unknown): u is Out => !!u && typeof u === "object" && "content" in u;

/** The biggest picture side sent to the model, as Tavi's own look sends (hands/screens.ts). */
export const PICTURE_SIDE = 1456;
const MAX_TEXT = 80_000;
/** The driver's tools these hands offer, by the driver's own names: each is listed as pcx_<name>. */
export const OFFERED = [
  "list_apps", "list_windows", "get_window_state", "get_desktop_state", "zoom", "verify_state", "page",
  "click", "double_click", "right_click", "drag", "scroll", "type_text", "press_key", "hotkey", "set_value", "invoke_menu",
  "bring_to_front", "launch_app", "kill_app", "clipboard_write", "run_steps",
  "get_browser_state", "browser_prepare", "browser_navigate", "browser_click", "browser_type", "browser_pointer", "browser_select",
  "browser_dialog", "browser_set_input_files", "get_guide",
] as const;
/** The steps run_steps may carry (the driver's own list, less move_cursor, which can move his real pointer). */
export const STEP_TOOLS = ["click", "double_click", "right_click", "set_value", "type_text", "press_key", "hotkey", "scroll", "drag"] as const;
type StepTool = (typeof STEP_TOOLS)[number];

// ---------------- what goes back to the bot ----------------

/** The driver's words (capped), its first picture, and for actions its short structured answer (what happened, what next). */
function shape(result: Record<string, unknown>, o: { read: boolean; extra?: string }): Out {
  const parts = Array.isArray(result.content) ? result.content : [];
  const images = parts.filter((p): p is { type: "image"; data: string; mimeType?: string } =>
    !!p && typeof p === "object" && (p as { type?: unknown }).type === "image" && typeof (p as { data?: unknown }).data === "string");
  const picture = images.find((p) => p.data.length > 0 && p.data.length < 16_000_000 && /^[A-Za-z0-9+/]+={0,2}$/.test(p.data));
  let text = textOf(result);
  const s = structured(result);
  if (Object.keys(s).length) {
    // The structured answer carries what the words may not (a read's snapshot_id, an action's effect and next_call):
    // added once, without what the words already say (a window's tree) and without the per-row lists.
    const json = JSON.stringify(s);
    if (!text) text = json;
    else if (!text.includes(json)) {
      const slim = JSON.stringify(Object.fromEntries(Object.entries(s).filter(([k, v]) =>
        k !== "elements" && k !== "observations" && !(typeof v === "string" && v.length > 120 && text.includes(v.slice(0, 120))))));
      if (slim !== "{}" && slim.length <= 20_000) text += `\n${slim}`;
    }
  }
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n(The rest was cut: ask for less, with query or max_elements.)`;
  if (images.length > 1) text += `\n(${images.length - 1} more ${images.length === 2 ? "picture was" : "pictures were"} left out: one picture comes back with each answer.)`;
  if (o.extra) text += `\n${o.extra}`;
  if (o.read) text += `\n${W.OUTSIDE}`;
  const content: Content[] = [{ type: "text", text: text.trim() || "Done." }];
  if (picture) content.push({ type: "image", data: picture.data, mimeType: typeof picture.mimeType === "string" && /^image\/(png|jpeg|webp|gif)$/.test(picture.mimeType) ? picture.mimeType : "image/png" });
  return { isError: result.isError === true, content };
}

/** Only the named arguments that were given, plus the driver's session label. */
function pick(a: Record<string, unknown>, keys: readonly string[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (a[k] !== undefined) out[k] = a[k];
  return { ...out, ...extra, session: SESSION };
}
const recordStop = (stop: Stop) => (W.RECORD_WHY[stop.code] ? `Stopped: ${W.RECORD_WHY[stop.code]}` : "It could not be done");

// ---------------- the arguments ----------------

const pidArg = z.number().int().min(1).describe("pid from pcx_list_windows");
const windowArg = z.number().int().min(1).describe("window_id from pcx_list_windows");
const tokenArg = z.string().regex(/^s[0-9a-f]{8}:[0-9]+$/).describe("A row of your last pcx_get_window_state read of that window: <snapshot_id>:<row number>");
const xArg = z.number().finite().describe("x in the window's picture from pcx_get_window_state");
const yArg = z.number().finite().describe("y, in the same picture as x");
const deliveryArg = z.enum(["background", "foreground"]).describe("background (the default) never brings the window forward; use foreground only after background was refused");
const revisionArg = z.number().int().min(0).describe("ui_tree_revision of the read this was planned from: refused, before anything happens, if the window changed since");
/** Pointer tools: a point on the whole screen is refused (the driver moves his real pointer there); kept so it is refused plainly. */
const scopeArg = z.enum(["window", "desktop"]).describe("window (the default). desktop is refused: it would move his own mouse");
/** Keys: desktop sends them to the window in front, with no pid or window_id and no point. */
const keysScopeArg = z.enum(["window", "desktop"]).describe("desktop: the keys go to the window in front (no pid, window_id or x,y)");
const zoomArg = z.boolean().describe("true: x,y are in the last pcx_zoom picture of this window");
const mouseModifiers = z.array(z.enum(["ctrl", "shift", "alt"])).max(3).describe("Keys held down during it");
const keyModifiers = z.array(z.enum(["ctrl", "shift", "alt", "win"])).max(4);
const keyName = z.string().min(1).max(20).regex(/^[A-Za-z0-9]+$|^[^\sA-Za-z0-9]$/, "a key name like return, tab, escape, f5, a or 7");

const clickShape = { element_token: tokenArg.optional(), pid: pidArg.optional(), window_id: windowArg.optional(), x: xArg.optional(), y: yArg.optional(),
  delivery_mode: deliveryArg.optional(), modifier: mouseModifiers.optional(), from_zoom: zoomArg.optional(), ui_tree_revision: revisionArg.optional() };
const shapes = {
  click: { ...clickShape, scope: scopeArg.optional(), action: z.literal("expand").optional().describe("expand: open a drop-down element instead of invoking it") },
  double_click: clickShape,
  right_click: clickShape,
  drag: { from_x: z.number().finite(), from_y: z.number().finite(), to_x: z.number().finite(), to_y: z.number().finite(), pid: pidArg.optional(), window_id: windowArg.optional(),
    scope: scopeArg.optional(), button: z.enum(["left", "right", "middle"]).optional(), duration_ms: z.number().int().min(0).max(10_000).optional(), steps: z.number().int().min(1).max(200).optional(),
    delivery_mode: deliveryArg.optional(), modifier: mouseModifiers.optional(), from_zoom: zoomArg.optional(), ui_tree_revision: revisionArg.optional() },
  scroll: { direction: z.enum(["up", "down", "left", "right"]), amount: z.number().int().min(1).max(50).optional(), by: z.enum(["line", "page"]).optional(),
    element_token: tokenArg.optional(), pid: pidArg.optional(), window_id: windowArg.optional(), scope: scopeArg.optional(), x: xArg.optional(), y: yArg.optional(),
    delivery_mode: deliveryArg.optional(), ui_tree_revision: revisionArg.optional() },
  type_text: { text: z.string().min(1).max(5000), element_token: tokenArg.optional(), pid: pidArg.optional(), window_id: windowArg.optional(), x: xArg.optional(), y: yArg.optional(),
    delivery_mode: deliveryArg.optional(), delay_ms: z.number().int().min(0).max(200).optional(), ui_tree_revision: revisionArg.optional() },
  press_key: { key: keyName, modifiers: keyModifiers.optional(), element_token: tokenArg.optional(), pid: pidArg.optional(), window_id: windowArg.optional(), scope: keysScopeArg.optional(),
    x: xArg.optional(), y: yArg.optional(), delivery_mode: deliveryArg.optional(), ui_tree_revision: revisionArg.optional() },
  hotkey: { keys: z.array(keyName).min(2).max(5).describe('Modifiers then one key, e.g. ["ctrl", "s"]'), element_token: tokenArg.optional(), pid: pidArg.optional(), window_id: windowArg.optional(),
    scope: keysScopeArg.optional(), x: xArg.optional(), y: yArg.optional(), delivery_mode: deliveryArg.optional(), ui_tree_revision: revisionArg.optional() },
  set_value: { element_token: tokenArg, value: z.string().max(5000), delivery_mode: deliveryArg.optional(), ui_tree_revision: revisionArg.optional() },
} satisfies Record<StepTool, z.ZodRawShape>;
/** A step may name its target instead of carrying a token (the driver finds it fresh). */
const nameShape = { role: z.string().max(60).optional(), name: z.string().max(200).optional(), nth: z.number().int().min(0).max(100).optional(),
  app: z.string().max(100).optional(), window: z.string().max(200).optional() };
const check = z.object({ role: z.string().max(60).optional(), name: z.string().max(200).optional(), text: z.string().max(300).optional(), gone: z.boolean().optional(),
  value: z.string().max(300).optional(), value_contains: z.string().max(300).optional(), enabled: z.boolean().optional(), selected: z.boolean().optional(),
  app: z.string().max(100).optional(), window: z.string().max(200).optional(), timeout_ms: z.number().int().min(0).max(10_000).optional() });
const readShape = { pid: pidArg, window_id: windowArg, query: z.string().max(200).optional().describe("Only rows matching these words ('a|b' for either), with their parents"),
  since: z.string().max(40).optional().describe('A snapshot_id from an earlier read of this window, or "latest": only what changed'),
  max_elements: z.number().int().min(1).max(5000).optional(), max_depth: z.number().int().min(1).max(25).optional(),
  include_screenshot: z.boolean().optional(), include_accessibility_tree: z.boolean().optional(),
  max_image_dimension: z.number().int().min(1).max(PICTURE_SIDE).optional(), timeout_ms: z.number().int().min(100).max(30_000).optional() };
const READ_KEYS = ["pid", "window_id", "query", "since", "max_elements", "max_depth", "include_screenshot", "include_accessibility_tree", "max_image_dimension", "timeout_ms"] as const;
const browserTab = { target_id: z.string().min(1).max(120), tab_id: z.string().min(1).max(120) };
const pageRef = z.string().min(1).max(120).describe("A page ref (p<snapshot>:<index>) from your last pcx_get_browser_state of that tab");

// ---------------- the checks every tool shares ----------------

type Use = { g: Grant; s: CuaSession };
/** The switch first, every time; then the setting; then this access's driver child. */
async function use(ctx: TurnCtx): Promise<Use | Out> {
  const gate = pcAccess().gate(ctx, 3);
  if (!gate.ok) return refuse(gate.why);
  const choice = handsChoice();
  if (!choice.cua) return refuse(choice.why ? W.NOT_SET_UP(choice.why) : choice.path ? W.OFF : W.NO_PATH);
  if (!cuaPathOk(choice.path)) return refuse(W.BAD_PATH);
  // Window titles, screen text, pages and the clipboard are other people's words: memory writes after them wait for his OK.
  ctx.external.add("his PC");
  const s = await cuaFor(gate.grant, choice.path);
  if (typeof s === "string") { const again = pcAccess().gate(ctx, 3); return refuse(again.ok ? s : again.why); }
  return { g: gate.grant, s };
}

/** A refusal that matters to him goes in his record too. */
function refused(ctx: TurnCtx, g: Grant, name: string, code: string, words: string, record?: string): Out {
  pcAccess().note(g, ctx, name, "refused", record ?? `Refused: ${W.RECORD_WHY[code] ?? "it could not be checked"}`).done(false);
  return refuse(words);
}
const refusedOpen = (ctx: TurnCtx, g: Grant, name: string, words: string) =>
  refused(ctx, g, name, "protected", words, `Refused to open: ${words.split(/(?<=\.) /)[0].replace(/\.$/, "").slice(0, 200)}`);

/** His windows as they are now, before deciding whether a target is Tavi's own. No record line: it is part of the check. */
async function windowsNow(ctx: TurnCtx, s: CuaSession): Promise<Stop | null> {
  const r = await s.call(ctx, "list_windows", { session: SESSION });
  if (!r.ok) return r;
  if (r.result.isError === true) return { code: "error", words: "His windows could not be listed just now, so nothing was done. Try again." };
  s.know.learnWindows(r.result);
  return null;
}

type Target = { element_token?: string; pid?: number; window_id?: number; scope?: "window" | "desktop"; x?: number; y?: number; to?: [number, number]; front?: boolean };
/**
 * Tavi's own window refuses; so does a target these hands cannot place, and any action at a point on the whole screen
 * (scope desktop: the driver moves his real pointer there, as its own guide says). Keys for the window in front
 * (front, no point) are the one use of scope desktop left. Returns [code, words] or null.
 */
function aimed(s: CuaSession, t: Target): [string, string] | null {
  const k = s.know;
  if (t.scope === "desktop") {
    if (!t.front || t.x !== undefined || t.y !== undefined || t.to || t.element_token || t.pid !== undefined || t.window_id !== undefined) return ["pointer", W.REAL_POINTER];
    const why = k.frontCheck();
    return why ? [why === W.TAVI ? "tavi" : "unknown", why] : null;
  }
  if (t.element_token) {
    const at = k.token(t.element_token);
    if (!at) return ["unknown", W.UNKNOWN_TOKEN];
    const why = k.windowCheck(undefined, at.snap.windowId);
    return why === W.TAVI ? ["tavi", why] : why ? ["unknown", why] : null;
  }
  if (t.pid === undefined && t.window_id === undefined) return ["unknown", "Say which window: its pid and window_id from pcx_list_windows (or an element_token). Nothing was done."];
  const why = k.windowCheck(t.pid, t.window_id);
  return why === W.TAVI || why === W.TAVI_PROGRAM ? ["tavi", why] : why ? ["unknown", why] : null;
}

/** The one window a pid-only target means, when the pid has just one. */
function windowOf(s: CuaSession, t: { element_token?: string; pid?: number; window_id?: number }): number | null {
  if (t.element_token) return s.know.token(t.element_token)?.snap.windowId ?? null;
  if (t.window_id !== undefined) return t.window_id;
  const mine = [...s.know.windows.values()].filter((w) => w.pid === t.pid);
  return mine.length === 1 ? mine[0].id : null;
}
/** Keys that put text in: a plain letter or digit (shift at most), or a paste. */
function typesText(keys: string[]): boolean {
  const lower = keys.map((k) => k.toLowerCase());
  const mods = lower.filter((k) => ["ctrl", "control", "alt", "win", "cmd", "shift", "option"].includes(k));
  const main = lower.filter((k) => !mods.includes(k));
  if (main.length === 1 && /^[a-z0-9]$|^[^\sa-z0-9]$/.test(main[0]) && mods.every((m) => m === "shift")) return true;
  const paste = (mods.some((m) => m === "ctrl" || m === "control") && main[0] === "v") || (mods.includes("shift") && main[0] === "insert");
  return paste;
}
/** May text go to this target? */
function typingCheck(ctx: TurnCtx, s: CuaSession, t: { element_token?: string; pid?: number; window_id?: number; scope?: string }): [string, string] | null {
  if (t.scope === "desktop" && !t.element_token) return ["unsure", W.UNSURE];
  const verdict = s.know.typing(ctx, { element_token: t.element_token, windowId: t.element_token ? null : windowOf(s, t) });
  return verdict === "ok" ? null : verdict === "password" ? ["password", W.PASSWORD] : ["unsure", W.UNSURE];
}

/** Words for where an action lands, for the record: "'Send' in 'Inbox - Mail'", "640, 300 in 'Inbox - Mail'". */
function where(s: CuaSession, t: Target): string {
  if (t.element_token) {
    const at = s.know.token(t.element_token);
    const label = at?.row ? W.labelWords(at.row.label) || `the ${at.row.role.toLowerCase()}` : "an element";
    return `${label} in ${s.know.title(at?.snap.windowId)}`;
  }
  const xy = t.x !== undefined && t.y !== undefined ? `${Math.round(t.x)}, ${Math.round(t.y)}` : "";
  if (t.scope === "desktop" && t.pid === undefined && t.window_id === undefined) return xy ? `${xy} on the screen` : "the window in front";
  const title = t.window_id !== undefined ? s.know.title(t.window_id) : s.know.titleOfPid(t.pid);
  return xy ? `${xy} in ${title}` : title;
}

/**
 * Does this call go through his own mouse or keyboard, or bring a window forward? Foreground delivery, the window in
 * front (scope desktop), bring_to_front, a shortcut (the driver sends Win32 shortcuts with modifiers through the
 * system's input with a brief swap to the front, whatever delivery_mode says), and a batch with any of those or with
 * foreground_fallback.
 */
export function realInput(driver: string, args: Record<string, unknown>): boolean {
  const one = (tool: string, x: Record<string, unknown>) => x.delivery_mode === "foreground" || x.scope === "desktop" || tool === "hotkey" || tool === "bring_to_front";
  if (one(driver, args)) return true;
  if (driver !== "run_steps") return false;
  if (args.foreground_fallback === true) return true;
  const steps = Array.isArray(args.steps) ? args.steps as { tool?: unknown; args?: unknown }[] : [];
  return steps.some((s) => one(String(s.tool), s.args && typeof s.args === "object" ? s.args as Record<string, unknown> : {}));
}
/** He has taken the mouse and keyboard while this access is open (Tavi's own hands saw him; the band offers Hand back). */
const ownerHas = (g: Grant) => { const s = pcSwitch(); return !!s && s.current()?.id === g.id && s.hands.ownerHasControl; };

type Act = { name: string; driver: string; kind: Kind; args: Record<string, unknown>; before: string; done: string; read?: boolean; ms?: number;
  learn?: (result: Record<string, unknown>) => void; extra?: (result: Record<string, unknown>) => string;
  /** After learning: a refusal instead of the driver's answer (what it read turned out to be Tavi's own). */
  veto?: (result: Record<string, unknown>) => string | null };
/** One call: the record line first, then the driver, then the line finished. */
async function act(ctx: TurnCtx, u: Use, a: Act): Promise<Out> {
  if (realInput(a.driver, a.args) && ownerHas(u.g)) return refused(ctx, u.g, a.name, "owner", W.OWNER_HAS);
  const line = pcAccess().note(u.g, ctx, a.name, a.kind, a.before);
  const r: Called = await u.s.call(ctx, a.driver, a.args, a.ms);
  if (!r.ok) { line.done(false, recordStop(r)); return refuse(r.words); }
  try { a.learn?.(r.result); } catch { /* what is learnt only ever adds refusals */ }
  const vetoed = a.veto?.(r.result);
  if (vetoed) { line.done(false, `Refused: ${W.RECORD_WHY.tavi}`); return refuse(vetoed); }
  const failed = r.result.isError === true;
  // From 0.73 an action says whether it took: one that did not is not recorded as done.
  const notTaken = !failed && structured(r.result).committed === "not_committed";
  line.done(!failed && !notTaken, failed ? "It could not be done" : notTaken ? `${a.before}: it did not take effect` : a.done);
  return shape(r.result, { read: a.read === true, extra: a.extra?.(r.result) });
}

// ---------------- the tools ----------------

export const pcCuaTools: PcTools = (ctx) => {
  const run = <A>(body: (a: A, u: Use) => Promise<Out>) => (a: A) => (async (): Promise<Out> => {
    const u = await use(ctx);
    if (isOut(u)) return u;
    return u.s.exclusive(async () => {
      const stop = u.s.stopWhy(ctx);
      if (stop) return refuse(stop.words);
      try { return await body(a, u); } catch { return refuse("That could not be done just now. Nothing more was done. Try again."); }
    });
  })();
  /** A target check for the window tools: his windows are listed afresh, then Tavi's own refuses. */
  const targeted = async (u: Use, name: string, t: Target): Promise<Out | null> => {
    const stop = await windowsNow(ctx, u.s);
    if (stop) return refuse(stop.words);
    const bad = aimed(u.s, t);
    if (!bad) return null;
    return bad[0] === "tavi" ? refused(ctx, u.g, name, "tavi", bad[1]) : refuse(bad[1]);
  };
  const typed = (u: Use, name: string, t: Parameters<typeof typingCheck>[2]): Out | null => {
    const bad = typingCheck(ctx, u.s, t);
    return bad ? refused(ctx, u.g, name, bad[0], bad[1]) : null;
  };
  /** A browser tab the hands may act in: not Tavi's own page, and read since it was last sent anywhere. */
  const tabNo = (u: Use, name: string, tab: string): Out | null => {
    const t = u.s.know.tabCheck(tab);
    return t === "tavi" ? refused(ctx, u.g, name, "tavi", W.TAVI_TAB) : t === "unchecked" ? refuse(W.TAB_UNCHECKED) : null;
  };
  const one = (a: { element_token?: string; x?: number; y?: number }) =>
    (a.element_token ? 1 : 0) + (a.x !== undefined && a.y !== undefined ? 1 : 0) === 1 && (a.x === undefined) === (a.y === undefined);
  const ONE = "Give either element_token or both x and y. Nothing was done.";
  const reads = (u: Use) => (r: Record<string, unknown>) => u.s.know.learnSnapshots(ctx, r);

  return [
    // ---- seeing ----
    tool("pcx_list_apps", "Second hands (Cua Driver): list his programs, running and installed, with pid for the running ones.", {},
      run<Record<string, never>>(async (_a, u) => act(ctx, u, { name: "pcx_list_apps", driver: "list_apps", kind: "look", args: pick({}, []), before: "Listing his programs", done: "Listed his programs", read: true }))),

    tool("pcx_list_windows",
      "Second hands: list his open windows with pid, window_id, program, title and place. Use these numbers with the other pcx_ tools. Tavi's own windows are named at the end: hands off.",
      { app: z.string().max(100).optional().describe("Only this program's windows"), pid: pidArg.optional(), on_screen_only: z.boolean().optional() },
      run<{ app?: string; pid?: number; on_screen_only?: boolean }>(async (a, u) => {
        const all = a.app === undefined && a.pid === undefined && !a.on_screen_only;
        let count = 0;
        return act(ctx, u, { name: "pcx_list_windows", driver: "list_windows", kind: "look", args: pick(a, ["app", "pid", "on_screen_only"]),
          before: "Listing the open windows", done: "Listed the open windows", read: true,
          learn: (r) => { const list = structured(r).windows; count = Array.isArray(list) ? list.length : 0; if (all) u.s.know.learnWindows(r); else { const keep = new Map(u.s.know.windows); u.s.know.learnWindows(r); for (const [k, v] of keep) if (!u.s.know.windows.has(k)) u.s.know.windows.set(k, v); } },
          extra: () => [`${count} ${count === 1 ? "window" : "windows"}.`, u.s.know.taviLines()].filter(Boolean).join(" ") });
      })),

    tool("pcx_get_window_state",
      "Second hands: read one window as Windows lists it (its tree of buttons, fields and text, each actionable row numbered [N]) and a picture of it. " +
        "Read a window this way in this request before acting on its rows: a row's element_token is <snapshot_id>:N. Rows marked password are password boxes: never type there. " +
        "To find a named button or field, even in a big window, use query (its name; 'a|b' for either): only matching rows and their parents come back. since: only what changed.",
      readShape,
      run<z.infer<z.ZodObject<typeof readShape>>>(async (a, u) => {
        const no = await targeted(u, "pcx_get_window_state", { pid: a.pid, window_id: a.window_id });
        if (no) return no;
        const title = u.s.know.title(a.window_id);
        return act(ctx, u, { name: "pcx_get_window_state", driver: "get_window_state", kind: "look", args: pick(a, READ_KEYS, { max_image_dimension: a.max_image_dimension ?? PICTURE_SIDE }),
          before: `Reading the window ${title}`, done: `Read the window ${title}`, read: true, ms: (a.timeout_ms ?? 1000) + cuaTiming.callMs,
          learn: (r) => u.s.know.learnSnapshots(ctx, r, { pid: a.pid, window_id: a.window_id, since: a.since }) });
      })),

    tool("pcx_get_desktop_state",
      "Second hands: a picture of his main screen (the whole of it), to see what is open where. To act, read the window itself with pcx_get_window_state: these hands never act at a point on the whole screen.",
      { max_image_dimension: z.number().int().min(1).max(PICTURE_SIDE).optional().describe(`Longest side of the picture (at most ${PICTURE_SIDE})`) },
      run<{ max_image_dimension?: number }>(async (a, u) => act(ctx, u, { name: "pcx_get_desktop_state", driver: "get_desktop_state", kind: "look",
        args: pick({}, [], { max_image_dimension: a.max_image_dimension ?? PICTURE_SIDE }), before: "Looking at the main screen", done: "Looked at the main screen", read: true }))),

    tool("pcx_zoom", "Second hands: see part of a window larger, to read small writing. x1,y1 top left and x2,y2 bottom right in its picture from pcx_get_window_state (at most 500 wide).",
      { window_id: windowArg, pid: pidArg.optional(), x1: z.number().finite(), y1: z.number().finite(), x2: z.number().finite(), y2: z.number().finite() },
      run<{ window_id: number; pid?: number; x1: number; y1: number; x2: number; y2: number }>(async (a, u) => {
        const no = await targeted(u, "pcx_zoom", { pid: a.pid, window_id: a.window_id });
        if (no) return no;
        const title = u.s.know.title(a.window_id);
        return act(ctx, u, { name: "pcx_zoom", driver: "zoom", kind: "look", args: pick(a, ["window_id", "pid", "x1", "y1", "x2", "y2"]),
          before: `Looking closer at part of ${title}`, done: `Looked closer at part of ${title}`, read: true });
      })),

    tool("pcx_verify_state", "Second hands: check a window is as expected (an element exists, is enabled, selected or holds a value; the window exists or sits at a place), waiting up to timeout_ms.",
      { pid: pidArg, window_id: windowArg,
        expect: z.array(z.object({
          element: z.object({ selector: z.object({ role: z.string().min(1).max(60).optional(), label_contains: z.string().min(1).max(200).optional() }), exists: z.literal(true).optional(),
            enabled: z.boolean().optional(), selected: z.boolean().optional(), value_equals: z.string().max(500).optional() }).optional(),
          window: z.object({ exists: z.boolean().optional(), bounds: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number(), tolerance_px: z.number().min(0).max(100).optional() }).optional() }).optional(),
        })).min(1).max(8),
        stable_samples: z.number().int().min(1).max(5).optional(), timeout_ms: z.number().int().min(0).max(10_000).optional(), include_screenshot: z.boolean().optional() },
      run<{ pid: number; window_id: number; expect: unknown[]; stable_samples?: number; timeout_ms?: number; include_screenshot?: boolean }>(async (a, u) => {
        const no = await targeted(u, "pcx_verify_state", { pid: a.pid, window_id: a.window_id });
        if (no) return no;
        const title = u.s.know.title(a.window_id);
        return act(ctx, u, { name: "pcx_verify_state", driver: "verify_state", kind: "look", args: pick(a, ["pid", "window_id", "expect", "stable_samples", "timeout_ms", "include_screenshot"]),
          before: `Checking ${title}`, done: `Checked ${title}`, read: true, ms: (a.timeout_ms ?? 5000) + cuaTiming.callMs });
      })),

    tool("pcx_page", "Second hands: read a browser page's text, or the elements matching a CSS selector, from its window (also Firefox). It cannot click or type.",
      { action: z.enum(["get_text", "query_dom"]), pid: pidArg, window_id: windowArg, css_selector: z.string().max(200).optional(), attributes: z.array(z.string().max(60)).max(20).optional() },
      run<{ action: string; pid: number; window_id: number; css_selector?: string; attributes?: string[] }>(async (a, u) => {
        const no = await targeted(u, "pcx_page", { pid: a.pid, window_id: a.window_id });
        if (no) return no;
        const title = u.s.know.title(a.window_id);
        return act(ctx, u, { name: "pcx_page", driver: "page", kind: "look", args: pick(a, ["action", "pid", "window_id", "css_selector", "attributes"]),
          before: `Reading the page in ${title}`, done: `Read the page in ${title}`, read: true });
      })),

    // ---- acting on a window ----
    tool("pcx_click",
      `Second hands: click a row of the window (element_token, best) or x,y in its picture. ${W.BACKGROUND} ${W.FOREGROUND_RETRY}`,
      shapes.click,
      run<z.infer<z.ZodObject<typeof shapes.click>>>(async (a, u) => {
        if (!one(a)) return refuse(ONE);
        const no = await targeted(u, "pcx_click", a);
        if (no) return no;
        const at = where(u.s, a);
        return act(ctx, u, { name: "pcx_click", driver: "click", kind: "hands", args: pick(a, Object.keys(shapes.click)), before: `Clicking ${at}`, done: `Clicked ${at}`, learn: reads(u) });
      })),
    tool("pcx_double_click", "Second hands: double-click a row of the window (element_token) or x,y in its picture.", shapes.double_click,
      run<z.infer<z.ZodObject<typeof clickShape>>>(async (a, u) => {
        if (!one(a)) return refuse(ONE);
        const no = await targeted(u, "pcx_double_click", a);
        if (no) return no;
        const at = where(u.s, a);
        return act(ctx, u, { name: "pcx_double_click", driver: "double_click", kind: "hands", args: pick(a, Object.keys(clickShape)), before: `Double-clicking ${at}`, done: `Double-clicked ${at}` });
      })),
    tool("pcx_right_click", "Second hands: right-click a row of the window (element_token) or x,y in its picture.", shapes.right_click,
      run<z.infer<z.ZodObject<typeof clickShape>>>(async (a, u) => {
        if (!one(a)) return refuse(ONE);
        const no = await targeted(u, "pcx_right_click", a);
        if (no) return no;
        const at = where(u.s, a);
        return act(ctx, u, { name: "pcx_right_click", driver: "right_click", kind: "hands", args: pick(a, Object.keys(clickShape)), before: `Right-clicking ${at}`, done: `Right-clicked ${at}` });
      })),
    tool("pcx_drag", "Second hands: press at from_x,from_y and drag to to_x,to_y in the window's picture, then let go.", shapes.drag,
      run<z.infer<z.ZodObject<typeof shapes.drag>>>(async (a, u) => {
        const no = await targeted(u, "pcx_drag", { pid: a.pid, window_id: a.window_id, scope: a.scope, x: a.from_x, y: a.from_y, to: [a.to_x, a.to_y] });
        if (no) return no;
        const at = where(u.s, { pid: a.pid, window_id: a.window_id, scope: a.scope });
        const span = `from ${Math.round(a.from_x)}, ${Math.round(a.from_y)} to ${Math.round(a.to_x)}, ${Math.round(a.to_y)}`;
        return act(ctx, u, { name: "pcx_drag", driver: "drag", kind: "hands", args: pick(a, Object.keys(shapes.drag)), before: `Dragging ${span} in ${at}`, done: `Dragged ${span} in ${at}` });
      })),
    tool("pcx_scroll", "Second hands: scroll a window (pid and window_id, or a row of it) up, down, left or right, by lines (default) or pages.", shapes.scroll,
      run<z.infer<z.ZodObject<typeof shapes.scroll>>>(async (a, u) => {
        const no = await targeted(u, "pcx_scroll", a);
        if (no) return no;
        const at = where(u.s, a), by = `${a.direction} ${a.amount ?? 3} ${a.by === "page" ? "pages" : "lines"}`;
        return act(ctx, u, { name: "pcx_scroll", driver: "scroll", kind: "hands", args: pick(a, Object.keys(shapes.scroll)), before: `Scrolling ${by} in ${at}`, done: `Scrolled ${by} in ${at}` });
      })),
    tool("pcx_type_text",
      "Second hands: type text into a row of a window you read in this request (element_token), or into a window whose read shows no password box (pid and window_id, x,y to click into a field first). " +
        `Keys like return or tab: pcx_press_key. Never type passwords, PINs, card numbers or codes. ${W.BACKGROUND}`,
      shapes.type_text,
      run<z.infer<z.ZodObject<typeof shapes.type_text>>>(async (a, u) => {
        if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(a.text)) return refuse("The text has a control character a keyboard can't type. Use pcx_press_key for keys like escape. Nothing was typed.");
        if (!a.element_token && a.pid === undefined) return refuse("Say where to type: an element_token from your read of the window, or its pid and window_id. Nothing was typed.");
        const no = await targeted(u, "pcx_type_text", a);
        if (no) return no;
        const bad = typed(u, "pcx_type_text", a);
        if (bad) return bad;
        const n = W.characters(Array.from(a.text).length), into = where(u.s, { ...a, x: undefined, y: undefined });
        // His record keeps how much was typed, never what.
        return act(ctx, u, { name: "pcx_type_text", driver: "type_text", kind: "hands", args: pick(a, Object.keys(shapes.type_text)), before: `Typing ${n} into ${into}`, done: `Typed ${n} into ${into}` });
      })),
    tool("pcx_press_key", `Second hands: press one key in a window (return, tab, escape, up, down, left, right, space, delete, home, end, pageup, pagedown, f1-f12, a letter or digit), with modifiers held if given. ${W.FOREGROUND_RETRY}`,
      shapes.press_key,
      run<z.infer<z.ZodObject<typeof shapes.press_key>>>(async (a, u) => {
        const no = await targeted(u, "pcx_press_key", { element_token: a.element_token, pid: a.pid, window_id: a.window_id, scope: a.scope, x: a.x, y: a.y, front: true });
        if (no) return no;
        if (typesText([...(a.modifiers ?? []), a.key])) { const bad = typed(u, "pcx_press_key", a); if (bad) return bad; }
        const keys = [...(a.modifiers ?? []), a.key].join("+"), at = where(u.s, { ...a, x: undefined, y: undefined });
        return act(ctx, u, { name: "pcx_press_key", driver: "press_key", kind: "hands", args: pick(a, Object.keys(shapes.press_key)), before: `Pressing ${keys} in ${at}`, done: `Pressed ${keys} in ${at}` });
      })),
    tool("pcx_hotkey", `Second hands: press a shortcut in a window, e.g. ["ctrl", "s"] to save. A paste counts as typing: it needs a place known not to be a password box. ${W.FOREGROUND_RETRY}`, shapes.hotkey,
      run<z.infer<z.ZodObject<typeof shapes.hotkey>>>(async (a, u) => {
        const no = await targeted(u, "pcx_hotkey", { element_token: a.element_token, pid: a.pid, window_id: a.window_id, scope: a.scope, x: a.x, y: a.y, front: true });
        if (no) return no;
        if (typesText(a.keys)) { const bad = typed(u, "pcx_hotkey", a); if (bad) return bad; }
        const keys = a.keys.join("+"), at = where(u.s, { element_token: a.element_token, pid: a.pid, window_id: a.window_id, scope: a.scope });
        return act(ctx, u, { name: "pcx_hotkey", driver: "hotkey", kind: "hands", args: pick(a, Object.keys(shapes.hotkey)), before: `Pressing ${keys} in ${at}`, done: `Pressed ${keys} in ${at}` });
      })),
    tool("pcx_set_value", "Second hands: set a field's value directly (a text box, a number, a drop-down's choice): a row from your read of the window in this request. Never a password box.",
      shapes.set_value,
      run<z.infer<z.ZodObject<typeof shapes.set_value>>>(async (a, u) => {
        const no = await targeted(u, "pcx_set_value", a);
        if (no) return no;
        const bad = typed(u, "pcx_set_value", a);
        if (bad) return bad;
        const n = W.characters(Array.from(a.value).length), at = where(u.s, a);
        return act(ctx, u, { name: "pcx_set_value", driver: "set_value", kind: "hands", args: pick(a, Object.keys(shapes.set_value)), before: `Setting ${at} (${n})`, done: `Set ${at} (${n})` });
      })),
    tool("pcx_invoke_menu", 'Second hands: choose an item from a window\'s menu by its labels, e.g. ["File", "Save As..."].',
      { pid: pidArg, window_id: windowArg, path: z.array(z.string().min(1).max(120)).min(1).max(16), delivery_mode: deliveryArg.optional() },
      run<{ pid: number; window_id: number; path: string[]; delivery_mode?: string }>(async (a, u) => {
        const no = await targeted(u, "pcx_invoke_menu", a);
        if (no) return no;
        const item = a.path.join(" > ").slice(0, 200), title = u.s.know.title(a.window_id);
        return act(ctx, u, { name: "pcx_invoke_menu", driver: "invoke_menu", kind: "hands", args: pick(a, ["pid", "window_id", "path", "delivery_mode"]), before: `Choosing ${item} in ${title}`, done: `Chose ${item} in ${title}` });
      })),
    tool("pcx_bring_to_front", "Second hands: bring a window in front of his others. Not needed to act on it: the other tools work in the background.",
      { pid: pidArg, window_id: windowArg.optional() },
      run<{ pid: number; window_id?: number }>(async (a, u) => {
        const no = await targeted(u, "pcx_bring_to_front", a);
        if (no) return no;
        const title = where(u.s, a);
        return act(ctx, u, { name: "pcx_bring_to_front", driver: "bring_to_front", kind: "hands", args: pick(a, ["pid", "window_id"]), before: `Bringing ${title} to the front`, done: `Brought ${title} to the front` });
      })),

    // ---- programs ----
    tool("pcx_launch_app",
      "Second hands: start a program without taking his screen: by name (notepad, excel), by the full path of a program, by launch_path or aumid from pcx_list_apps, or open web addresses (urls) in his browser.",
      { name: z.string().min(1).max(64).optional(), path: z.string().min(3).max(1000).optional(), aumid: z.string().min(3).max(200).optional(), launch_path: z.string().min(3).max(2000).optional(),
        urls: z.array(z.string().min(1).max(2000)).max(5).optional(), additional_arguments: z.array(z.string().max(1000)).max(10).optional(), start_minimized: z.boolean().optional() },
      run<{ name?: string; path?: string; aumid?: string; launch_path?: string; urls?: string[]; additional_arguments?: string[]; start_minimized?: boolean }>(async (a, u) => {
        const checked = launchCheck(a);
        if (typeof checked === "string") return refusedOpen(ctx, u.g, "pcx_launch_app", checked);
        return act(ctx, u, { name: "pcx_launch_app", driver: "launch_app", kind: "hands", args: pick(checked.args, ["name", "path", "aumid", "launch_path", "urls", "additional_arguments", "start_minimized"]),
          before: `Opening ${checked.record}`, done: `Opened ${checked.record}` });
      })),
    tool("pcx_kill_app", "Second hands: force a program with an open window to close (unsaved work in it is lost). Only when he asked, or when closing it normally did not work.",
      { pid: pidArg },
      run<{ pid: number }>(async (a, u) => {
        const stop = await windowsNow(ctx, u.s);
        if (stop) return refuse(stop.words);
        const mine = [...u.s.know.windows.values()].filter((w) => w.pid === a.pid);
        if (mine.some((w) => w.tavi) || a.pid === process.pid || a.pid === u.s.client.pid) return refused(ctx, u.g, "pcx_kill_app", "tavi", W.KILL_TAVI);
        if (!mine.length) return refused(ctx, u.g, "pcx_kill_app", "kill", W.KILL_NO_WINDOW);
        const what = `${W.titleWords(mine[0].title)}${mine[0].app ? ` (${mine[0].app.slice(0, 60)})` : ""}`;
        return act(ctx, u, { name: "pcx_kill_app", driver: "kill_app", kind: "hands", args: pick(a, ["pid"]), before: `Closing ${what} by force`, done: `Closed ${what} by force` });
      })),

    // ---- the clipboard: putting things there only (reading it could hand over a password he just copied) ----
    tool("pcx_clipboard_write", "Second hands: put one thing on his clipboard: text, a picture from a file (image_path) or a file itself (file_path), each by full path.",
      { text: z.string().min(1).max(20_000).optional(), image_path: z.string().min(3).max(1000).optional(), file_path: z.string().min(3).max(1000).optional() },
      run<{ text?: string; image_path?: string; file_path?: string }>(async (a, u) => {
        if ([a.text, a.image_path, a.file_path].filter((v) => v !== undefined).length !== 1) return refuse(W.ONE_CLIP);
        let args: Record<string, unknown>, what: string;
        if (a.text !== undefined) { args = { text: a.text }; what = W.characters(Array.from(a.text).length); }
        else {
          const f = fileTarget((a.image_path ?? a.file_path)!);
          if (typeof f === "string") return refusedOpen(ctx, u.g, "pcx_clipboard_write", f);
          args = a.image_path !== undefined ? { image_path: f.target } : { file_path: f.target };
          what = a.image_path !== undefined ? `the picture ${f.record}` : `${f.record} as a file`;
        }
        return act(ctx, u, { name: "pcx_clipboard_write", driver: "clipboard_write", kind: "hands", args: pick(args, Object.keys(args)), before: `Putting ${what} on the clipboard`, done: `Put ${what} on the clipboard` });
      })),

    // ---- several steps in one call ----
    tool("pcx_run_steps",
      "Second hands: do several actions in one call, in order, stopping at the first that fails; observe {} reads the window afterwards (what changed). " +
        "Each step is {tool, args} with tool one of click, double_click, right_click, set_value, type_text, press_key, hotkey, scroll, drag, and the args that tool takes; " +
        "a step may name its target by role and name (and app or window) instead of a token, and may add wait_for or expect checks. Typing steps need a row known not to be a password box. " +
        W.BACKGROUND,
      { steps: z.array(z.object({ tool: z.enum(STEP_TOOLS), args: z.record(z.string(), z.unknown()).optional(), wait_for: check.optional(), expect: z.array(check).max(4).optional(),
          timeout_ms: z.number().int().min(0).max(10_000).optional() })).min(1).max(64),
        pid: pidArg.optional(), window_id: windowArg.optional(), app: z.string().max(100).optional(), window: z.string().max(200).optional(),
        delay_ms: z.number().int().min(0).max(2000).optional(), delivery_mode: deliveryArg.optional(), foreground_fallback: z.boolean().optional(),
        observe: z.object({ pid: pidArg.optional(), window_id: windowArg.optional(), query: readShape.query, since: z.string().max(40).nullable().optional(), max_elements: readShape.max_elements,
          max_depth: readShape.max_depth, include_screenshot: z.boolean().optional(), max_image_dimension: readShape.max_image_dimension }).optional() },
      run<RunSteps>(async (a, u) => {
        const stop = await windowsNow(ctx, u.s);
        if (stop) return refuse(stop.words);
        const plan = stepsCheck(ctx, u.s, a);
        if (typeof plan === "string") return refuse(plan);
        if ("refuse" in plan) return refused(ctx, u.g, "pcx_run_steps", plan.code, plan.refuse);
        const args = pick(a, ["pid", "window_id", "app", "window", "delay_ms", "delivery_mode", "foreground_fallback"],
          { steps: plan.steps, ...(a.observe ? { observe: { ...a.observe, session: SESSION } } : {}) });
        return act(ctx, u, { name: "pcx_run_steps", driver: "run_steps", kind: "hands", args, before: plan.words, done: plan.words.replace(/^Doing/, "Did"), ms: cuaTiming.longMs, learn: reads(u) });
      })),

    // ---- his browser (Chrome, Edge, Brave) ----
    tool("pcx_get_browser_state",
      "Second hands: a browser page, read exactly. With pid and window_id of a Chrome, Edge or Brave window: bind it, getting target_id and tab ids (if refused, its next_call names the pcx_browser_prepare call). " +
        "With target_id and tab_id: read that tab, with refs to click or type into (read a tab again after sending it somewhere, before acting in it). " +
        "include_screenshot adds a picture of the tab: screenshot_clip for part of it, include_snapshot false for the picture alone.",
      { pid: pidArg.optional(), window_id: windowArg.optional(), target_id: z.string().min(1).max(120).optional(), tab_id: z.string().min(1).max(120).optional(),
        query: z.string().max(200).optional(), scope_ref: z.string().max(120).optional(), continuation: z.string().max(2000).optional(),
        snapshot_format: z.enum(["dom_refs_v1", "semantic_v2"]).optional(), include_screenshot: z.boolean().optional(),
        include_snapshot: z.boolean().optional().describe("false: the picture only (with include_screenshot)"),
        screenshot_clip: z.object({ x: z.number().min(0), y: z.number().min(0), width: z.number().positive(), height: z.number().positive() }).optional()
          .describe("Only this part of the page's view, in CSS pixels from its top left (with include_screenshot)"),
        max_image_dimension: z.number().int().min(1).max(PICTURE_SIDE).optional().describe(`Longest side of the picture (at most ${PICTURE_SIDE})`) },
      run<{ pid?: number; window_id?: number; target_id?: string; tab_id?: string; query?: string; scope_ref?: string; continuation?: string; snapshot_format?: string; include_screenshot?: boolean;
        include_snapshot?: boolean; screenshot_clip?: Record<string, number>; max_image_dimension?: number }>(async (a, u) => {
        let before = "Reading a page", done = "Read a page";
        if (a.window_id !== undefined || a.pid !== undefined) {
          const no = await targeted(u, "pcx_get_browser_state", { pid: a.pid, window_id: a.window_id });
          if (no) return no;
          const title = where(u.s, a);
          before = `Reading the browser ${title}`; done = `Read the browser ${title}`;
        }
        // A tab not known to be Tavi's may be read: the read is the check. If it shows Tavi's own page, it is not passed on.
        if (a.tab_id && u.s.know.taviTabs.has(a.tab_id)) return refused(ctx, u.g, "pcx_get_browser_state", "tavi", W.TAVI_TAB);
        // Pictures sized for the model, where this copy can size them (0.73 and later); an older copy sends its own size.
        const size = a.include_screenshot && u.s.knows("get_browser_state", "max_image_dimension") ? { max_image_dimension: a.max_image_dimension ?? PICTURE_SIDE } : {};
        return act(ctx, u, { name: "pcx_get_browser_state", driver: "get_browser_state", kind: "look",
          args: pick(a, ["pid", "window_id", "target_id", "tab_id", "query", "scope_ref", "continuation", "snapshot_format", "include_screenshot", "include_snapshot", "screenshot_clip"], size),
          before, done, read: true, learn: (r) => u.s.know.learnBrowser(r, a.tab_id),
          veto: () => (a.tab_id && u.s.know.taviTabs.has(a.tab_id) ? W.TAVI_TAB : null) });
      })),
    tool("pcx_browser_prepare",
      "Second hands: attach the browser tools to a browser: his own running Chrome, Edge or Brave window (pid, window_id, strategy {kind: existing_profile}), " +
        "or a separate fresh browser of its own (allow_launch true, profile {mode: isolated_new}).",
      { pid: pidArg.optional(), window_id: windowArg.optional(), strategy: z.object({ kind: z.literal("existing_profile") }).optional(), allow_launch: z.boolean().optional(),
        profile: z.object({ mode: z.enum(["isolated_new", "isolated_named"]), name: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional() }).optional(), delivery_mode: deliveryArg.optional() },
      run<{ pid?: number; window_id?: number; strategy?: { kind: string }; allow_launch?: boolean; profile?: { mode: string; name?: string }; delivery_mode?: string }>(async (a, u) => {
        let what = "a separate browser";
        if (a.pid !== undefined || a.window_id !== undefined) {
          const no = await targeted(u, "pcx_browser_prepare", { pid: a.pid, window_id: a.window_id });
          if (no) return no;
          what = `the browser ${where(u.s, a)}`;
        }
        return act(ctx, u, { name: "pcx_browser_prepare", driver: "browser_prepare", kind: "hands", args: pick(a, ["pid", "window_id", "strategy", "allow_launch", "profile", "delivery_mode"]),
          before: `Attaching to ${what}`, done: `Attached to ${what}`, learn: (r) => u.s.know.learnBrowser(r) });
      })),
    tool("pcx_browser_navigate", "Second hands: go to a web address (http or https) in a bound tab. Read the tab again afterwards, before acting in it.",
      { ...browserTab, url: z.string().min(1).max(2000) },
      run<{ target_id: string; tab_id: string; url: string }>(async (a, u) => {
        const no = tabNo(u, "pcx_browser_navigate", a.tab_id);
        if (no) return no;
        const blank = a.url === "about:blank";
        const o = blank ? null : openTarget(a.url);
        if (typeof o === "string") return refusedOpen(ctx, u.g, "pcx_browser_navigate", o);
        if (o && (o.kind !== "web" || !/^https?:/i.test(o.target))) return refuse(W.NOT_A_PAGE);
        if (o && isTaviAddress(o.target)) return refusedOpen(ctx, u.g, "pcx_browser_navigate", W.TAVI_PAGES);
        const record = o ? o.record : "a blank page";
        // Wherever it ends up (a redirect may lead anywhere), the tab is unchecked until a fresh read shows it.
        u.s.know.sent(a.tab_id);
        return act(ctx, u, { name: "pcx_browser_navigate", driver: "browser_navigate", kind: "hands", args: pick({ ...a, url: o ? o.target : a.url }, ["target_id", "tab_id", "url"]),
          before: `Going to ${record}`, done: `Went to ${record}` });
      })),
    tool("pcx_browser_click", "Second hands: click a page element (ref) or x,y on the page, in a bound tab, without bringing the browser forward.",
      { ...browserTab, ref: pageRef.optional(), x: z.number().finite().optional(), y: z.number().finite().optional(), delivery_mode: deliveryArg.optional(), input_route: z.enum(["trusted", "dom_event"]).optional() },
      run<{ target_id: string; tab_id: string; ref?: string; x?: number; y?: number; delivery_mode?: string; input_route?: string }>(async (a, u) => {
        const no = tabNo(u, "pcx_browser_click", a.tab_id);
        if (no) return no;
        const at = pageWhere(u.s, a.ref, a.x, a.y);
        return act(ctx, u, { name: "pcx_browser_click", driver: "browser_click", kind: "hands", args: pick(a, ["target_id", "tab_id", "ref", "x", "y", "delivery_mode", "input_route"]),
          before: `Clicking ${at}`, done: `Clicked ${at}` });
      })),
    tool("pcx_browser_type", "Second hands: type into a page field (ref) in a bound tab; replace true sets the field instead of adding to it; a final new line presses Enter. Never a password field.",
      { ...browserTab, ref: pageRef, text: z.string().max(5000), replace: z.boolean().optional(), mode: z.enum(["insert_text", "keystrokes"]).optional() },
      run<{ target_id: string; tab_id: string; ref: string; text: string; replace?: boolean; mode?: string }>(async (a, u) => {
        const no = tabNo(u, "pcx_browser_type", a.tab_id);
        if (no) return no;
        if (u.s.know.passwordRefs.has(a.ref)) return refused(ctx, u.g, "pcx_browser_type", "password", W.PAGE_PASSWORD);
        const n = W.characters(Array.from(a.text).length), at = pageWhere(u.s, a.ref);
        return act(ctx, u, { name: "pcx_browser_type", driver: "browser_type", kind: "hands", args: pick(a, ["target_id", "tab_id", "ref", "text", "replace", "mode"]),
          before: `Typing ${n} into ${at}`, done: `Typed ${n} into ${at}` });
      })),
    tool("pcx_browser_pointer", "Second hands: hover, right_click, double_click, scroll (delta_x, delta_y) or drag (to a ref or to_x,to_y) on a page in a bound tab.",
      { ...browserTab, action: z.enum(["hover", "right_click", "double_click", "scroll", "drag"]), ref: pageRef.optional(), x: z.number().finite().optional(), y: z.number().finite().optional(),
        to_x: z.number().finite().optional(), to_y: z.number().finite().optional(), destination_ref: pageRef.optional(), delta_x: z.number().finite().optional(), delta_y: z.number().finite().optional(),
        delivery_mode: deliveryArg.optional(), input_route: z.enum(["trusted", "dom_event"]).optional() },
      run<{ target_id: string; tab_id: string; action: string; ref?: string; x?: number; y?: number }>(async (a, u) => {
        const no = tabNo(u, "pcx_browser_pointer", a.tab_id);
        if (no) return no;
        const at = pageWhere(u.s, a.ref, a.x, a.y), verb = a.action.replace("_", " ");
        return act(ctx, u, { name: "pcx_browser_pointer", driver: "browser_pointer", kind: "hands",
          args: pick(a as Record<string, unknown>, ["target_id", "tab_id", "action", "ref", "x", "y", "to_x", "to_y", "destination_ref", "delta_x", "delta_y", "delivery_mode", "input_route"]),
          before: `Page ${verb} at ${at}`, done: `Page ${verb} done at ${at}` });
      })),
    tool("pcx_browser_select", "Second hands: choose an option of a drop-down list (select ref) on a page, by its label or value.",
      { ...browserTab, ref: pageRef, label: z.string().max(300).optional(), value: z.string().max(300).optional() },
      run<{ target_id: string; tab_id: string; ref: string; label?: string; value?: string }>(async (a, u) => {
        const no = tabNo(u, "pcx_browser_select", a.tab_id);
        if (no) return no;
        if ((a.label === undefined) === (a.value === undefined)) return refuse("Give exactly one of label or value. Nothing was chosen.");
        const choice = W.labelWords(a.label ?? a.value) || "an option", at = pageWhere(u.s, a.ref);
        return act(ctx, u, { name: "pcx_browser_select", driver: "browser_select", kind: "hands", args: pick(a, ["target_id", "tab_id", "ref", "label", "value"]),
          before: `Choosing ${choice} in ${at}`, done: `Chose ${choice} in ${at}` });
      })),
    tool("pcx_browser_dialog", "Second hands: see (inspect) or answer (accept, dismiss) a page's own pop-up question in a bound tab; prompt_text answers a prompt.",
      { ...browserTab, action: z.enum(["inspect", "accept", "dismiss"]), dialog_id: z.string().max(120).optional(), prompt_text: z.string().max(1000).optional(), delivery_mode: deliveryArg.optional() },
      run<{ target_id: string; tab_id: string; action: string; dialog_id?: string; prompt_text?: string; delivery_mode?: string }>(async (a, u) => {
        const no = tabNo(u, "pcx_browser_dialog", a.tab_id);
        if (no) return no;
        const words = a.action === "inspect" ? "Looking at a page's question" : `Answering a page's question (${a.action}${a.prompt_text !== undefined ? `, ${W.characters(Array.from(a.prompt_text).length)}` : ""})`;
        return act(ctx, u, { name: "pcx_browser_dialog", driver: "browser_dialog", kind: a.action === "inspect" ? "look" : "hands",
          args: pick(a, ["target_id", "tab_id", "action", "dialog_id", "prompt_text", "delivery_mode"]), before: words, done: words.replace(/^Looking/, "Looked").replace(/^Answering/, "Answered"), read: a.action === "inspect" });
      })),
    tool("pcx_browser_set_input_files", "Second hands: attach files from his PC (full paths) to a page's file field (ref), as if he picked them. It sends nothing by itself.",
      { ...browserTab, ref: pageRef, files: z.array(z.string().min(3).max(1000)).min(1).max(32) },
      run<{ target_id: string; tab_id: string; ref: string; files: string[] }>(async (a, u) => {
        const no = tabNo(u, "pcx_browser_set_input_files", a.tab_id);
        if (no) return no;
        const real: string[] = [], named: string[] = [];
        for (const f of a.files) {
          const o = fileTarget(f);
          if (typeof o === "string") return refusedOpen(ctx, u.g, "pcx_browser_set_input_files", o);
          real.push(o.target); named.push(o.record);
        }
        const what = named.length === 1 ? named[0] : `${named.length} files`;
        return act(ctx, u, { name: "pcx_browser_set_input_files", driver: "browser_set_input_files", kind: "hands", args: pick({ ...a, files: real }, ["target_id", "tab_id", "ref", "files"]),
          before: `Attaching ${what} to a page`, done: `Attached ${what} to a page` });
      })),

    tool("pcx_get_guide", "Second hands: the driver's own guide on a topic (overview, drag, browser, permissions, batching, menus). Its tool names are these without pcx_.",
      { topic: z.enum(["overview", "drag", "browser", "permissions", "batching", "menus"]).optional() },
      run<{ topic?: string }>(async (a, u) => act(ctx, u, { name: "pcx_get_guide", driver: "get_guide", kind: "look", args: pick(a, ["topic"]),
        before: "Reading the driver's guide", done: "Read the driver's guide", extra: () => "(In Tavi these tools are named pcx_ followed by the names above. run_script, move_cursor, clipboard reading, actions at a point on the whole screen, and the recording, setting and update tools are not offered.)" }))),
  ];
};

// ---------------- opening files and programs ----------------

/** A file by its full path, asked of the protected places (hands/open.ts, shared with pc_open). */
function fileTarget(p: string): OpenTarget | string {
  if (!/^[a-z]:[\\/]/i.test(p.trim())) return "Give the file's full path, starting with the drive (like C:\\). Nothing was done.";
  const o = openTarget(p);
  if (typeof o === "string") return o;
  return o.kind === "file" ? o : "Give the file's full path, starting with the drive (like C:\\). Nothing was done.";
}

/**
 * Programs that run commands or scripts: shells, script hosts, interpreters and the system's command tools. Started with
 * arguments, they would do work outside pc_run, with no time limit, still going after access closes; so only bare.
 */
const RUNS_COMMANDS = new Set(["cmd", "command", "powershell", "powershell_ise", "pwsh", "wsl", "wslg", "bash", "sh", "zsh", "wt", "conhost", "openconsole",
  "wscript", "cscript", "mshta", "rundll32", "regsvr32", "regsvcs", "regasm", "msiexec", "msbuild", "installutil", "cmstp", "schtasks", "at", "sc", "reg",
  "wmic", "netsh", "forfiles", "certutil", "bitsadmin", "curl", "wget", "ssh", "git", "python", "python3", "pythonw", "py", "pyw", "node", "deno", "bun",
  "npm", "npx", "ruby", "perl", "php", "lua", "java", "javaw", "dotnet"]);
/** The same, as packaged apps (by family name): Windows Terminal, PowerShell, Python, the Linux distributions. */
const RUNS_COMMANDS_FAMILY = /windowsterminal|powershell|python|nodejs|ubuntu|debian|kali|opensuse|suse|fedora|alpine|archlinux|\bwsl/i;
/** Files Windows runs as scripts, follows as shortcuts, or installs: never started by these hands. */
export const SCRIPT_FILE = /\.(bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|wsh|hta|lnk|url|pif|scr|reg|inf|cpl|msi|msp|py|pyw|appref-ms|settingcontent-ms|scf)$/i;
const programKey = (p: string) => path.win32.basename(p.trim()).toLowerCase().replace(/\.(exe|com)$/, "");

/**
 * What launch_app may start: the same rules as pc_open, for every name, path, address and argument that names a place;
 * a program that runs commands only without arguments; no script or shortcut file; none of Tavi's own addresses.
 */
export function launchCheck(a: { name?: string; path?: string; aumid?: string; launch_path?: string; urls?: string[]; additional_arguments?: string[] }):
  { args: Record<string, unknown>; record: string } | string {
  if (!a.name && !a.path && !a.aumid && !a.launch_path && !a.urls?.length) return "Say what to open: a name, a path, a launch_path or aumid from pcx_list_apps, or urls. Nothing was opened.";
  const args: Record<string, unknown> = { ...a };
  const shown: string[] = [];
  const extra = (a.additional_arguments?.length ?? 0) > 0 || (a.urls?.length ?? 0) > 0;
  const packaged = (id: string): string | null => {
    const family = id.replace(/^shell:appsfolder\\/i, "").split("!")[0].replace(/_[a-z0-9]{8,}$/i, "");
    if (/\btavi\b/i.test(family)) return "Tavi is already open; the hands keep off its window. Nothing was opened.";
    if (extra && RUNS_COMMANDS_FAMILY.test(family)) return W.RUNS_COMMANDS;
    const o = openTarget(family.slice(0, 64).replace(/[^A-Za-z0-9 ._+-]/g, "") || "app");
    return typeof o === "string" ? o : null;
  };
  /** A program by its file: never a script or shortcut, and a command runner only bare. */
  const program = (file: string, own = ""): string | null =>
    SCRIPT_FILE.test(file) ? W.SCRIPT_FILE : RUNS_COMMANDS.has(programKey(file)) && (extra || own.trim() !== "") ? W.RUNS_COMMANDS : null;
  if (a.name) {
    const o = openTarget(a.name); if (typeof o === "string") return o;
    if (o.kind !== "program") return "Give a program's name (like notepad), or its full path as path. Nothing was opened.";
    const no = program(a.name); if (no) return no;
    shown.push(o.record);
  }
  if (a.path) { const o = fileTarget(a.path); if (typeof o === "string") return o; const no = program(o.target); if (no) return no; args.path = o.target; shown.push(o.record); }
  if (a.aumid) {
    if (!/^[A-Za-z0-9._-]+![A-Za-z0-9._-]+$/.test(a.aumid)) return "That aumid is not in the right form (Family_id!App, from pcx_list_apps). Nothing was opened.";
    const no = packaged(a.aumid); if (no) return no; shown.push(a.aumid.split("!")[0].replace(/_[a-z0-9]{8,}$/i, ""));
  }
  if (a.launch_path) {
    const lp = a.launch_path.trim();
    if (/^shell:appsfolder\\/i.test(lp)) { const no = packaged(lp); if (no) return no; shown.push(lp.slice(17).split("!")[0].replace(/_[a-z0-9]{8,}$/i, "")); }
    else {
      const m = /^"([^"]+)"\s*(.*)$/.exec(lp) ?? /^(\S+\.exe)\s*(.*)$/i.exec(lp) ?? /^(.+?\.exe)\s*(.*)$/i.exec(lp);
      if (!m) return "That launch_path is not a program's path. Use the launch_path from pcx_list_apps as it is. Nothing was opened.";
      const o = fileTarget(m[1]); if (typeof o === "string") return o;
      const no = program(o.target, m[2]); if (no) return no;
      const rest = argumentCheck(m[2]); if (rest) return rest;
      shown.push(o.record);
    }
  }
  for (const arg of a.additional_arguments ?? []) { const no = argumentCheck(arg); if (no) return no; }
  if (a.urls?.length) {
    const urls: string[] = [];
    for (const u of a.urls) {
      const o = openTarget(u);
      if (typeof o === "string") return o;
      if (o.kind !== "web" || !/^https?:/i.test(o.target)) return W.NOT_A_PAGE;
      if (isTaviAddress(o.target)) return W.TAVI_PAGES;
      urls.push(o.target); shown.push(o.record);
    }
    args.urls = urls;
  }
  return { args, record: shown.join(", ").slice(0, 300) || "a program" };
}
/**
 * An argument that names a script or shortcut file is refused (a program handed one may run it); one that names a place
 * on his PC (a drive path, a network path, a file address) is asked of the protected places.
 */
function argumentCheck(arg: string): string | null {
  if (arg.split(/[\s"'=,;()]+/).some((part) => SCRIPT_FILE.test(part))) return W.SCRIPT_FILE;
  if (/(^|[\s="'(,])\\\\/.test(arg)) return "Network and device paths stay closed to the hands. Nothing was opened.";
  if (/%[^%\s]+%/.test(arg)) return "Arguments with %names% are refused: give the full path instead. Nothing was opened.";
  for (const m of arg.matchAll(/[a-z]:[\\/][^"'<>|*?\r\n]*/gi)) {
    // Unquoted, the path may run on into more words: the longest part that is a real place is the one asked about.
    const words = m[0].split(" ");
    for (let k = words.length; k >= 1; k--) {
      const o = openTarget(words.slice(0, k).join(" ").trim());
      if (typeof o !== "string") break;
      if (!/^There is no /.test(o)) return o;
    }
  }
  return null;
}

/** A page element for the record: its name when the tab's read gave one. */
function pageWhere(s: CuaSession, ref?: string, x?: number, y?: number): string {
  if (ref) { const label = W.labelWords(s.know.refLabels.get(ref)); return label ? `${label} on the page` : "an element on the page"; }
  return x !== undefined && y !== undefined ? `${Math.round(x)}, ${Math.round(y)} on the page` : "the page";
}

// ---------------- run_steps ----------------

type Step = { tool: StepTool; args?: Record<string, unknown>; wait_for?: Record<string, unknown>; expect?: Record<string, unknown>[]; timeout_ms?: number };
type RunSteps = { steps: Step[]; pid?: number; window_id?: number; app?: string; window?: string; delay_ms?: number; delivery_mode?: string; foreground_fallback?: boolean;
  observe?: Record<string, unknown> & { pid?: number; window_id?: number } };
const STEP_SHAPES: Record<StepTool, z.ZodObject> = Object.fromEntries(STEP_TOOLS.map((t) => [t, z.object({ ...shapes[t], ...nameShape, timeout_ms: z.number().int().min(0).max(10_000).optional() })])) as unknown as Record<StepTool, z.ZodObject>;
/** A step's own arguments (besides naming its target by role and name), for checking against the driver's own list. */
export const stepArgNames = (t: StepTool) => Object.keys(shapes[t]);
/** A step's refusal: "Step 2: <why>. Nothing was done." (nothing in the batch is sent). */
export const stepWords = (n: number, why: string) => `Step ${n}: ${why.replace(/\s*Nothing was (done|typed( there)?)\.$/, "").replace(/\.$/, "")}. Nothing was done.`;
const STEP_VERBS: Record<StepTool, string> = { click: "clicking", double_click: "double-clicking", right_click: "right-clicking", set_value: "setting", type_text: "typing", press_key: "pressing", hotkey: "pressing", scroll: "scrolling", drag: "dragging" };

/**
 * Every step checked the way its own tool is: only its own arguments pass; Tavi's own windows refuse, by id, by
 * program or by title words; typing needs a place known not to be a password box. Returns the steps to send and the
 * record's words, or a refusal.
 */
export function stepsCheck(ctx: TurnCtx, s: CuaSession, a: RunSteps): { steps: Record<string, unknown>[]; words: string } | { refuse: string; code: string } | string {
  const out: Record<string, unknown>[] = [], said: string[] = [];
  const bad = stepWords;
  const defaults = { pid: a.pid, window_id: a.window_id, app: a.app, window: a.window };
  let lastWindow: number | null = a.window_id ?? null;
  for (const [i, step] of a.steps.entries()) {
    const n = i + 1;
    if (!(STEP_TOOLS as readonly string[]).includes(step.tool)) return W.RUN_STEPS_TOOL(String(step.tool));
    const parsed = STEP_SHAPES[step.tool].safeParse(step.args ?? {});
    if (!parsed.success) return bad(n, `${parsed.error.issues.slice(0, 2).map((x) => `${x.path.join(".") || "args"}: ${x.message}`).join("; ")}`);
    const args = parsed.data as Record<string, unknown> & Target & { app?: string; window?: string; role?: string; name?: string; text?: string; value?: string; key?: string; modifiers?: string[]; keys?: string[] };
    // Its window: its own, else the batch's.
    const own = args.element_token !== undefined || args.pid !== undefined || args.window_id !== undefined || args.app !== undefined || args.window !== undefined || args.scope === "desktop";
    const t = own ? args : { ...args, ...Object.fromEntries(Object.entries(defaults).filter(([, v]) => v !== undefined)) };
    for (const c of [step.wait_for, ...(step.expect ?? [])]) {
      const why = c ? s.know.namedCheck(c.app as string | undefined, c.window as string | undefined) : null;
      if (why) return { refuse: bad(n, why), code: "tavi" };
    }
    const named = t.app !== undefined || t.window !== undefined;
    if (named) {
      const why = s.know.namedCheck(t.app, t.window);
      if (why) return { refuse: bad(n, why), code: "tavi" };
    }
    if (t.element_token !== undefined || t.pid !== undefined || t.window_id !== undefined || t.scope === "desktop") {
      const isKeys = step.tool === "press_key" || step.tool === "hotkey" || step.tool === "type_text" || step.tool === "set_value";
      const where2 = step.tool === "drag" ? { ...t, x: args.from_x as number, y: args.from_y as number, to: [args.to_x as number, args.to_y as number] as [number, number] } : { ...t, front: isKeys };
      const no = aimed(s, where2);
      if (no) return no[0] === "tavi" ? { refuse: bad(n, no[1]), code: "tavi" } : bad(n, no[1]);
    } else if (!named) return bad(n, "Say which window: give the step (or the batch) a pid and window_id, an element_token, or an app or window name.");
    const typing = step.tool === "type_text" || step.tool === "set_value" || (step.tool === "press_key" && typesText([...(args.modifiers ?? []), String(args.key)])) || (step.tool === "hotkey" && typesText(args.keys ?? []));
    if (typing) {
      if (named && t.element_token === undefined && t.pid === undefined && t.window_id === undefined) return { refuse: bad(n, W.UNSURE), code: "unsure" };
      const no = typingCheck(ctx, s, t);
      if (no) return { refuse: bad(n, no[1]), code: no[0] };
    }
    if (step.tool === "type_text" && typeof args.text === "string" && /[\u0000-\u0008\u000b-\u001f\u007f]/.test(args.text)) return bad(n, "The text has a control character a keyboard can't type");
    const w = windowOf(s, t);
    if (w !== null) lastWindow = w;
    const what = step.tool === "type_text" ? `typing ${W.characters(Array.from(String(args.text ?? "")).length)}`
      : step.tool === "set_value" ? `setting a value (${W.characters(Array.from(String(args.value ?? "")).length)})`
      : step.tool === "press_key" ? `pressing ${[...(args.modifiers ?? []), String(args.key)].join("+")}`
      : step.tool === "hotkey" ? `pressing ${(args.keys ?? []).join("+")}`
      : `${STEP_VERBS[step.tool]}${args.name ? ` ${W.labelWords(args.name)}` : args.element_token ? ` ${where(s, { element_token: args.element_token }).split(" in ")[0]}` : ""}`;
    said.push(what);
    out.push({ tool: step.tool, args: { ...args, session: SESSION }, ...(step.wait_for ? { wait_for: step.wait_for } : {}), ...(step.expect ? { expect: step.expect } : {}), ...(step.timeout_ms !== undefined ? { timeout_ms: step.timeout_ms } : {}) });
  }
  if (a.observe && (a.observe.pid !== undefined || a.observe.window_id !== undefined)) {
    const why = s.know.windowCheck(a.observe.pid, a.observe.window_id);
    if (why) return why === W.TAVI || why === W.TAVI_PROGRAM ? { refuse: `Observe: ${why}`, code: "tavi" } : `Observe: ${why}`;
  }
  const title = lastWindow !== null ? ` in ${s.know.title(lastWindow)}` : a.app ? ` in ${W.labelWords(a.app)}` : "";
  const list = said.join(", ");
  return { steps: out, words: `Doing ${out.length} ${out.length === 1 ? "step" : "steps"}${title}: ${list.length > 220 ? `${list.slice(0, 219)}…` : list}` };
}
