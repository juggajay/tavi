// Typed settings the apps can read and change, on top of the settings table (store/proactive.ts getSetting/setSetting).
// The existing keys keep their stored format (plain strings; workdays as JSON), so older readers are unaffected.
// Internal bookkeeping in the same table (keeper position, nightly flag) is not a setting and isn't listed here.
import { z } from "zod";
import { bus } from "../events.js";
import { audit } from "./log.js";
import { getSetting, setSetting } from "./proactive.js";
import { db } from "./db.js";
import { CODE_EDITION_DEFAULT } from "../shared/calc/ncc.js";
import { OPENAI_DEEP_MODEL, OPENAI_MODEL } from "../guest/openaiNames.js";

export const COLOURS = ["blue", "teal", "orange", "pink", "sky", "plum", "slate"] as const; // Mon..Sun as in palette.js
export type Colour = (typeof COLOURS)[number];

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/; // "7:00" too: older settings were saved that way
const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en-AU", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** Each setting: its schema, its default, and whether it's stored as a plain string or as JSON. */
const DEFS = {
  "engine.route": { schema: z.enum(["sessions", "responses"]), def: "sessions", raw: true },
  /** When the engine summarises a long conversation: at the lower of its own share of the model's window (half of it)
   *  and this many tokens (compression.threshold_tokens in each bot's engine settings, hq/engines/hermes.ts). Unset by
   *  default: nothing is written and the engine summarises as it always has. Read when the settings are written, so it
   *  takes effect from the next start of Tavi. PC only. */
  "engine.summarise_at_tokens": {
    schema: z.number({ error: "Use a whole number of tokens from 40,000 to 400,000, or leave it unset." })
      .int("Use a whole number of tokens from 40,000 to 400,000, or leave it unset.")
      .min(40_000, "Use a number of tokens from 40,000 to 400,000, or leave it unset.")
      .max(400_000, "Use a number of tokens from 40,000 to 400,000, or leave it unset.")
      .nullable(),
    def: null,
    raw: false,
  },
  /** Once a night, when the team is quiet, each bot's main conversation moves to a fresh engine session, carried over the
   *  earlier conversation (hq/engines/fresh-night.ts). His history and screen are unchanged. Off: a bot keeps one engine
   *  session for as long as nothing else starts a new one, as before. Read each night. PC only. */
  "engine.fresh_each_night": { schema: z.boolean(), def: true, raw: false },
  /** Which tools a bot with many is shown up front (hq/toolbox/core.ts): "core", its most used ones with find_tools and
   *  use_tool for the rest; "all", every tool, as before 11 December 2026 (the way back without a rebuild). Read once
   *  when Tavi starts, so it takes effect from the next start; conversations then begin afresh. PC only. */
  "tools.listing": { schema: z.enum(["core", "all"]), def: "core", raw: true },
  "travel.provider": { schema: z.enum(["none", "open", "routes", "traffic"]), def: "none", raw: true },
  "recordings.program": { schema: z.string().max(500), def: "", raw: true },
  "recordings.model": { schema: z.string().max(500), def: "", raw: true },
  /** The folder of the streaming speech model that shows a spoken message's words as he speaks (hq/dictation-live.ts);
   *  written by scripts/get-live-dictation.mjs. Empty: no live words, and speaking a message works as before. PC only. */
  "dictation.live_model": { schema: z.string().max(500), def: "", raw: true },
  /** The most posts X search may read in one local day (src/x/service.ts): X charges for each post read. */
  "x.daily_posts": { schema: z.number().int().min(50).max(2000), def: 300, raw: false },
  "home.shop": { schema: z.string().max(300).refine(s => { if (!s) return true; try { const u = new URL(s); return u.protocol === "https:" && u.origin === s && !u.username && !u.password && !u.port; } catch { return false; } }, "Use one secure shop site address with no path."), def: "", raw: true },
  "home.limit": { schema: z.number().finite().min(0).max(1000000), def: 300, raw: false },
  "home.word": { schema: z.boolean(), def: false, raw: false },
  "pages.pictures": { schema: z.enum(["on", "off"]), def: "on", raw: true },
  "pages.pictures_per_day": { schema: z.number().int().min(0).max(1000), def: 40, raw: false },
  "pages.picture_model": { schema: z.string().regex(/^(?:[\w.-]{1,80})?$/, "Use a model name or leave it empty."), def: OPENAI_MODEL, raw: true },
  "web.first": { schema: z.enum(["codex", "claude"]), def: "codex", raw: true },
  /** Once a day, ask where this copy of Tavi came from for the newest version's commit id (src/updates/check.ts).
   *  Nothing is downloaded. Off: the remote is never asked and nothing about a newer version is shown. PC only. */
  "updates.check": { schema: z.enum(["on", "off"]), def: "on", raw: true },
  "finds.enabled": { schema: z.boolean(), def: true, raw: false },
  "finds.dev_schedule": { schema: z.boolean(), def: false, raw: false },
  "finds.looks_day": { schema: z.number().int().min(0).max(12), def: 3, raw: false },
  "finds.minutes": { schema: z.number().min(0.1).max(20), def: 8, raw: false },
  "finds.daily_tokens": { schema: z.number().int().min(1000).max(2_000_000_000), def: 150_000_000, raw: false },
  "finds.look_tokens": { schema: z.number().int().min(1000).max(2_000_000_000), def: 50_000_000, raw: false },
  "finds.pause_until": { schema: z.string().datetime().nullable(), def: null, raw: false },
  brief_time: { schema: z.string().regex(HHMM), def: "06:00", raw: true },
  lunch_time: { schema: z.string().regex(HHMM), def: "12:00", raw: true },
  wrap_time: { schema: z.string().regex(HHMM), def: "15:30", raw: true },
  quiet_start: { schema: z.union([z.literal(""), z.string().regex(HHMM)]), def: "", raw: true },
  quiet_end: { schema: z.union([z.literal(""), z.string().regex(HHMM)]), def: "", raw: true },
  workdays: { schema: z.array(z.number().int().min(0).max(6)).max(7), def: [1, 2, 3, 4, 5], raw: false },
  max_interruptions: { schema: z.number().int().min(0).max(100), def: 0, raw: false },
  "ui.pebble_colour_mode": { schema: z.enum(["daily", "fixed"]), def: "daily", raw: true },
  "ui.pebble_fixed_colour": { schema: z.enum(COLOURS), def: "blue", raw: true },
  "ui.colour_override": { schema: z.object({ colour: z.enum(COLOURS), until: z.string().datetime() }).nullable(), def: null, raw: false },
  "ui.theme": { schema: z.enum(["system", "light", "dark"]), def: "system", raw: true },
  "ui.sound": { schema: z.boolean(), def: true, raw: false },
  "ui.tap_to_talk": { schema: z.boolean(), def: false, raw: false },
  /** The phone's big bot drawn in 3D when its look is a pebble and the screen can do it. Off: the flat drawing, and nothing of the 3D one is fetched. */
  "ui.pebble_3d": { schema: z.boolean(), def: true, raw: false },
  /** 3D models in real wood, stone and steel (pictures fetched the first time a model opens). Off: the plain drawn look. */
  "ui.model_real_look": { schema: z.boolean(), def: true, raw: false },
  /** A small line of figures on the phone's conversation (visible height, keyboard, insets, where the typing box sits),
   *  for checking how it fits the keyboard on a real phone. Switched on from the PC by whoever is checking; off by default. */
  "ui.debug.keyboard": { schema: z.boolean(), def: false, raw: false },
  "brain.mode": { schema: z.enum(["fast", "balanced", "best"]), def: "balanced", raw: true },
  /** The most one piece of work (a job it takes away to do, Stage 21.1) may take and use: guards against a runaway, not
   *  a cap on ordinary work. When it reaches either, it stops and tells him what it has and what's left. */
  "work.max_minutes": { schema: z.number().int().min(5).max(240), def: 30, raw: false },
  "work.max_usd": { schema: z.number().min(0.5).max(100), def: 6, raw: false },
  /** The owner's reference books folder (Stage 8). Empty: the default (reference/dir.ts). */
  "reference.dir": { schema: z.string().max(500), def: "", raw: true },
  /** Blender for polished renders (Stage 9.6b): its folder or blender.exe. Empty: the newest under Program Files. */
  "blender.path": { schema: z.string().max(500), def: "", raw: true },
  /** Shop drawings' title block (Stage 12): the business name, one line under it, and a logo (a PNG or JPEG's path), all
   *  optional and set by talking (12.10); and the initials for "drawn" and the revision table (else a dash). */
  "drawings.company": { schema: z.string().max(80), def: "", raw: true },
  "drawings.company_line": { schema: z.string().max(80), def: "", raw: true },
  "drawings.logo": { schema: z.string().max(500), def: "", raw: true },
  "drawings.drawn_by": { schema: z.string().max(6), def: "", raw: true },
  "time.zone": { schema: z.string().refine(validZone, "not a time zone"), def: process.env.TZ_LOCAL || "Australia/Sydney", raw: true },
  /** The building code edition in force where he works, and the next one with the day it takes over (Stage 14.2). The
   *  trade calculators warn once that day comes until their figures are reviewed for it (src/shared/calc/ncc.ts). */
  "code.edition": {
    schema: z.object({ current: z.string().min(1).max(40), next: z.object({ edition: z.string().min(1).max(40), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).nullable() }),
    def: CODE_EDITION_DEFAULT,
    raw: false,
  },
  /** How long a Siri Shortcut is kept waiting for the answer before "Working on it, I'll send it to your phone" (14.3). */
  "shortcut.wait_s": { schema: z.number().int().min(3).max(120), def: 20, raw: false },
  /** Hands-free calls from the linked iPhone app (src/gateway/appVoice.ts, rest.ts): how long nobody speaks before the
   *  PC rests the call, and how long the app stays resting before it ends the call. Sent with each call's start, so a
   *  change applies from the next call without a new app. Within what the app accepts (5-120 s, 60-3600 s). */
  "app.quiet_s": { schema: z.number().int().min(5).max(120), def: 20, raw: false },
  "app.away_s": { schema: z.number().int().min(60).max(3600), def: 600, raw: false },
  /** Talking fast on a call (gateway/fastTalk.ts): the call's own voice answers ordinary talk itself at once, with a
   *  short briefing; everything else still goes to the bot, and the gateway still checks every line. Off: calls work
   *  exactly as before. Read when a call starts, so a change applies from the next call. Changed by asking a bot
   *  (call_settings) or here. */
  "voice.fast_talk": { schema: z.boolean(), def: false, raw: false },
  /** His own lines to a bot, typed or spoken, think at medium effort at most (hq/turns/effort.ts); work he hands over,
   *  hand-overs between bots, routines and quiet looks keep the bot's own effort. Off: every turn thinks at the bot's own
   *  effort, as before. "Think harder" in his own line goes above it for that one request either way. Read at each turn.
   *  Until 11 December 2026 it was voice.quick_thinking and covered calls only; the stored value moves across (RENAMED). */
  "conversation.quick_thinking": { schema: z.boolean(), def: false, raw: false },
  /** On a call, a bot's answer is said a sentence at a time as it is written, instead of once it is complete
   *  (brain/spoken.ts AsWritten). Off: the whole answer, as before. Read at each turn. */
  "voice.speak_as_written": { schema: z.boolean(), def: false, raw: false },
  /** Commands a bot's engine stops to ask about on the bot's OWN computer (hq/engines/approvals.ts). Off, the default
   *  since 11 December 2026: in his own request, or work he asked for, they run with no card ("I'm just going to click
   *  yes anyway"). On ("ask me each time"): each one waits for his tap as before. Work he did not ask for is refused
   *  either way. Changed by asking a bot (command_settings): on whenever he asks, off again only on his own request.
   *  Read at each command. */
  "commands.ask_each_time": { schema: z.boolean(), def: false, raw: false },
  /** The Brain (separate service): whether the assistant may start it when a job needs it, where it lives (empty:
   *  not set up), and the day's spend after which each step needs his OK again (US dollars, as it reports). */
  "brainlink.autostart": { schema: z.boolean(), def: true, raw: false },
  "brainlink.home": { schema: z.string().max(500), def: "", raw: true },
  "brainlink.daily_usd": { schema: z.number().min(0).max(10_000), def: 60, raw: false },
  /** The round table (Stage 17): a second assistant, run through the Codex program on the owner's OpenAI plan. */
  "guest.enabled": { schema: z.boolean(), def: true, raw: false },
  "guest.name": { schema: z.string().min(1).max(24).regex(/^\p{L}[\p{L} '-]*$/u, "letters only"), def: "Echo", raw: true },
  /** For talking at the table (quick), and for "sleep on it" reviews in the background (slow and careful). */
  "guest.model": { schema: z.string().regex(/^[\w.-]{1,40}$/, "a model name"), def: OPENAI_MODEL, raw: true },
  "guest.effort": { schema: z.enum(["minimal", "low", "medium", "high", "xhigh"]), def: "low", raw: true },
  "guest.deep_model": { schema: z.string().regex(/^[\w.-]{1,40}$/, "a model name"), def: OPENAI_DEEP_MODEL, raw: true },
  "guest.deep_effort": { schema: z.enum(["minimal", "low", "medium", "high", "xhigh"]), def: "xhigh", raw: true },
  /** "Discuss it": how many rounds of the two of them before the close (at most four). */
  "guest.rounds": { schema: z.number().int().min(1).max(4), def: 2, raw: false },
  /** The most one of his turns may take before "Tim's taking too long". */
  "guest.timeout_s": { schema: z.number().int().min(5).max(120), def: 25, raw: false },
  /** His speaking voice (the voice service's text-to-speech), plainly not the assistant's own. */
  "guest.voice": { schema: z.enum(["alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse", "marin", "cedar"]), def: "cedar", raw: true },
  /** The hands a bot has while access to his PC is open (src/hq/pc/cua/choice.ts): Tavi's own screen tools (pc_), Cua
   *  Driver's (pcx_), or both; and the full path of cua-driver.exe (empty: the pcx_ tools are not listed). He opens all
   *  of it or nothing, so pc.hands is "both" and nothing on screen changes it: with the path set he gets both sets, and
   *  without it Tavi's own. Kept as a setting (read at each call, so a change needs no restart) for a later change of
   *  mind; setting the path itself needs a restart. */
  "pc.hands": { schema: z.enum(["tavi", "cua", "both"]), def: "both", raw: true },
  "pc.cua.path": { schema: z.string().max(500).refine((p) => p === "" || /^[a-z]:\\.*\\cua-driver\.exe$/i.test(p.trim()), "Use the full path of cua-driver.exe, or leave it empty."), def: "", raw: true },
  /** The company line (src/company, 21 December 2026): where the line answers on this PC, and who this Tavi's owner is
   *  in the company. Unset, the default: no company, and Tavi works exactly as before. Written on the PC by
   *  scripts/tavi-company.mjs add, which puts the person's key in the secrets (src/store/secrets.ts), never here. Read
   *  when Tavi starts (the loop) and at each turn (the lead's tools and standing words). PC only. */
  "company.line": {
    schema: z.object({ hub: z.string().regex(/^http:\/\/(?:127\.0\.0\.1|localhost):\d{2,5}$/, "The company line answers on this PC only: http://127.0.0.1 and a port."), person: z.string().regex(/^[a-z][a-z0-9-]{0,23}$/),
      // Set on the one Tavi that runs the line itself: the line's own folder. That Tavi starts the line when it starts
      // and stops it when it stops, so nothing else has to be kept running on the PC.
      runs: z.string().min(3).max(400).optional() }).strict().nullable(),
    def: null,
    raw: false,
  },
} as const;

type Defs = typeof DEFS;
export type SettingKey = keyof Defs;
export type Settings = { [K in SettingKey]: z.infer<Defs[K]["schema"]> };
export type By = "phone" | "desktop" | "brain" | "local" | "remote";

export const SETTING_KEYS = Object.keys(DEFS) as SettingKey[];

/** Settings given a new name: the stored value moves to the new name once, at start, and the old row goes. */
export const RENAMED: Partial<Record<SettingKey, string>> = { "conversation.quick_thinking": "voice.quick_thinking" };
for (const [now, was] of Object.entries(RENAMED) as [SettingKey, string][]) {
  const old = db.prepare("SELECT value FROM settings WHERE key = ?").get(was) as { value: string } | undefined;
  if (!old) continue;
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING").run(now, old.value);
  db.prepare("DELETE FROM settings WHERE key = ?").run(was);
  audit("system", "settings.renamed", now, { was });
}
export const isUiKey = (k: string) => k.startsWith("ui.");

/** These exact owner requests can change the microphone switch during a call. */
export function askedTapToTalk(text: string): boolean | null {
  const match = /^(?:(?:hey|ok|okay)\s+\w+[,\s]+)?(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:turn|switch|put)\s+(?:(on|off)\s+(?:the\s+)?tap[ -]to[ -]talk|(?:the\s+)?tap[ -]to[ -]talk\s+(on|off))(?:\s+(?:please|for me|now|thanks))*[.!?]?$/i.exec(text.trim());
  return match ? (match[1] ?? match[2]).toLowerCase() === "on" : null;
}

function read<K extends SettingKey>(key: K): Settings[K] {
  const d = DEFS[key];
  const stored = getSetting(key);
  if (stored === "") return d.def as Settings[K];
  let value: unknown = stored;
  if (!d.raw) {
    try {
      value = JSON.parse(stored);
    } catch {
      return d.def as Settings[K];
    }
  }
  const ok = d.schema.safeParse(value);
  return (ok.success ? ok.data : d.def) as Settings[K];
}

/** Every setting, with defaults filled in. An expired colour override reads as null. */
export function getSettings(now = new Date()): Settings {
  const out = Object.fromEntries(SETTING_KEYS.map((k) => [k, read(k)])) as Settings;
  const o = out["ui.colour_override"];
  if (o && new Date(o.until) <= now) out["ui.colour_override"] = null;
  return out;
}

/** What the phone over Tailscale may read: the ui.* settings, plus the time zone (read-only; its weekday colour uses it). */
export const uiSettings = (s: Settings = getSettings()) => Object.fromEntries(Object.entries(s).filter(([k]) => isUiKey(k) || k === "time.zone")) as Partial<Settings>;

export class SettingsError extends Error {}

/**
 * Validate and save a partial change. Unknown keys and bad values are refused as a whole (nothing is saved).
 * `remote` callers (the phone through Tailscale) may only change ui.* settings.
 */
export function updateSettings(patch: Record<string, unknown>, by: By, homeApproved = false): Settings {
  const clean: Partial<Record<SettingKey, unknown>> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === "engine.route" && by !== "local" && by !== "desktop") throw new SettingsError("The engine route can only be changed on the PC.");
    if (k === "engine.summarise_at_tokens" && by !== "local" && by !== "desktop") throw new SettingsError("When the engine summarises a long conversation can only be changed on the PC.");
    if (k === "engine.fresh_each_night" && by !== "local" && by !== "desktop") throw new SettingsError("Whether the bots start each day on a fresh engine session can only be changed on the PC.");
    if (k === "tools.listing" && by !== "local" && by !== "desktop") throw new SettingsError("Which tools the bots are shown up front can only be changed on the PC.");
    if (!(k in DEFS)) throw new SettingsError(`Unknown setting: ${k}`);
    if ((k.startsWith("travel.") || k.startsWith("recordings.") || k.startsWith("dictation.") || k.startsWith("x.")) && by !== "local" && by !== "desktop") throw new SettingsError("Change file and travel settings yourself on the PC.");
    if (k.startsWith("updates.") && by !== "local" && by !== "desktop") throw new SettingsError("Looking for a newer version can only be changed on the PC.");
    if (k.startsWith("company.") && by !== "local") throw new SettingsError("The company line is set up on the PC with scripts/tavi-company.mjs.");
    if (by === "remote" && !isUiKey(k)) throw new SettingsError(`${k} can only be changed on the PC.`);
    const r = DEFS[k as SettingKey].schema.safeParse(v);
    if (!r.success) throw new SettingsError(`Bad value for ${k}: ${r.error.issues[0]?.message ?? "invalid"}`);
    clean[k as SettingKey] = r.data;
  }
  const before = getSettings();
  if (!homeApproved && ((clean["home.word"] === true && !before["home.word"]) || (typeof clean["home.limit"] === "number" && clean["home.limit"] > before["home.limit"]) || (typeof clean["home.shop"] === "string" && clean["home.shop"] !== "" && clean["home.shop"] !== before["home.shop"]))) throw new SettingsError("A wider grocery setting needs the owner's tap. Use Grocery settings.");
  const changed: string[] = [];
  for (const [k, v] of Object.entries(clean) as [SettingKey, unknown][]) {
    if (JSON.stringify(before[k]) === JSON.stringify(v)) continue;
    const stored = DEFS[k].raw ? String(v) : v === null ? "" : JSON.stringify(v);
    setSetting(k, stored);
    changed.push(k);
  }
  const after = getSettings();
  if (changed.length) {
    audit(by === "brain" ? "brain" : "user", "settings.changed", null, { keys: changed, by });
    bus.emit("settings", after);
  }
  return after;
}
