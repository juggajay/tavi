// Keeping the Watch's figures in the daily record: one fact a kind a day, source "watch", ref the day, so a later packet
// for the same day replaces the earlier one (the daily packet, a packet sent twice, the history import all come here).
// A weight from the Watch goes in only when he has not typed one for that day: his own entry wins (weight.ts leaves a
// Watch weight out of his weights on a day he typed one, whichever came first). The answer is one short line a Shortcut
// can show as a notification.
import { db } from "../store/db.js";
import { addDays, atLocal, localDay } from "../time.js";
import { addFact, changed, factsBetween } from "./day.js";
import { checkDay, type Shape } from "./packet-parse.js";
import { FIELDS, SLEEP_KIND, WORKOUTS_KIND, type PacketDay } from "./watch-shape.js";

/** Where figures came from: the daily packet in one of its shapes, or the history file. */
export type Via = Shape | "apple_export";
/** What a packet (or the import) did: the days it kept figures for, how many, and what it left out and why. */
export type Took = { days: string[]; figures: number; workouts: number; dropped: string[]; empty: number; kept_own_weight: string[]; unknown: number;
  /** Days whose stored night was longer than the one put together from pieces now, so it was kept. */
  kept_fuller_night?: string[];
  /** What was done with a name given more than once, or pieces that could not be read. */
  notes?: string[] };
/** The settings row that says when the last packet came (not the history import). */
export const LAST_PACKET = "body.watch_packet";
export type LastPacket = { at: string; via: Via; days: string[]; figures: number };

const noon = (day: string) => atLocal(day, 12, 0);

/** Keep the figures of these days. dry: check and count only, keep nothing. */
export function takeDays(days: readonly PacketDay[], o: { via: Via; unknown?: number; notes?: string[]; now?: Date; dry?: boolean }): Took {
  const now = o.now ?? new Date(), latest = addDays(localDay(now), 1);
  const took: Took = { days: [], figures: 0, workouts: 0, dropped: [], empty: 0, kept_own_weight: [], unknown: o.unknown ?? 0, kept_fuller_night: [], notes: [...(o.notes ?? [])] };
  /** A night put together from pieces replaces the stored one only when it is at least as long: a later packet that
   * holds only the tail of a night, or a nap, never shortens a night already kept. */
  const shorter = (day: string, minutes: number) => factsBetween(day, day, [SLEEP_KIND]).some(f => f.source === "watch" && ((f.value ?? Number(f.detail.in_bed_min)) || 0) > minutes);
  const keep = (d: PacketDay) => {
    if (d.day > latest || d.day < "2000-01-01") { took.dropped.push(`figures for ${d.day}, a day that can't be right`); return; }
    const c = checkDay(d);
    took.dropped.push(...c.dropped);
    took.empty += c.empty;
    let kept = 0;
    for (const [name, value] of c.values) {
      const f = FIELDS[name];
      if (name === "weight_kg" && factsBetween(c.day, c.day, ["weight_kg"]).some(x => x.source !== "watch")) { took.kept_own_weight.push(c.day); continue; }
      if (!o.dry) addFact({ source: "watch", kind: f.kind, value, unit: f.unit, ref: c.day, day: c.day, at: noon(c.day) });
      kept++;
    }
    if (c.sleep && d.pieced && shorter(c.day, c.sleep.asleep_min ?? c.sleep.in_bed_min ?? 0)) took.kept_fuller_night!.push(c.day);
    else if (c.sleep) {
      const { asleep_min, ...rest } = c.sleep;
      if (!o.dry) addFact({ source: "watch", kind: SLEEP_KIND, value: asleep_min ?? null, unit: "min", detail: rest, ref: c.day, day: c.day, at: c.sleep.end ?? noon(c.day) });
      kept++;
    }
    if (c.workouts.length) {
      const first = c.workouts.map(w => w.start).filter(Boolean).sort()[0];
      if (!o.dry) addFact({ source: "watch", kind: WORKOUTS_KIND, value: c.workouts.length, unit: "", detail: { list: c.workouts }, ref: c.day, day: c.day, at: first ?? noon(c.day) });
      took.workouts += c.workouts.length;
    }
    took.figures += kept;
    if (kept || c.workouts.length) took.days.push(c.day);
  };
  if (o.dry) days.forEach(keep);
  else {
    db.exec("BEGIN");
    try { days.forEach(keep); db.exec("COMMIT"); }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  took.days = [...new Set(took.days)].sort();
  if (!o.dry && took.days.length) {
    if (o.via !== "apple_export") {
      const last: LastPacket = { at: now.toISOString(), via: o.via, days: took.days.slice(-14), figures: took.figures + took.workouts };
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(LAST_PACKET, JSON.stringify(last));
    }
    changed("watch");
    if (days.some(d => d.values.weight_kg !== undefined)) changed("weight");
  }
  return took;
}

/** The history import's days, kept in batches of 60 (so a running app is never held up for long), as one answer. */
export function keepHistory(days: readonly PacketDay[], now = new Date()): Took {
  const all: Took = { days: [], figures: 0, workouts: 0, dropped: [], empty: 0, kept_own_weight: [], unknown: 0 };
  for (let i = 0; i < days.length; i += 60) {
    const t = takeDays(days.slice(i, i + 60), { via: "apple_export", now });
    all.days.push(...t.days); all.figures += t.figures; all.workouts += t.workouts; all.empty += t.empty;
    all.dropped.push(...t.dropped); all.kept_own_weight.push(...t.kept_own_weight);
  }
  return all;
}

/** When the last packet came, or null. */
export function lastPacket(): LastPacket | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(LAST_PACKET) as { value: string } | undefined;
  try { const v = row ? JSON.parse(row.value) as LastPacket : null; return v && typeof v.at === "string" ? v : null; } catch { return null; }
}

const short = (day: string, withMonth = true) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-AU", { timeZone: "UTC", day: "numeric", ...(withMonth ? { month: "short" } : {}) });
/** "8 Dec", "7 and 8 Dec", "30 Nov and 1 Dec", "5 days, 4 to 8 Dec". */
export function daysWords(days: readonly string[]) {
  if (!days.length) return "";
  const first = days[0], last = days.at(-1)!, sameMonth = first.slice(0, 7) === last.slice(0, 7);
  if (days.length === 1) return short(first);
  if (days.length === 2) return `${short(first, !sameMonth)} and ${short(last)}`;
  return `${days.length} days, ${short(first, !sameMonth)} to ${short(last)}`;
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The one line a Shortcut shows: what was taken, what was dropped and why, what was not known. */
export function packetWords(t: Took): string {
  const parts = [t.figures || t.workouts
    ? `Took ${plural(t.figures, "figure")}${t.workouts ? ` and ${plural(t.workouts, "workout")}` : ""} for ${daysWords(t.days)}.`
    : "Nothing to keep in that packet."];
  if (t.dropped.length) parts.push(`Dropped ${t.dropped.length}: ${t.dropped.slice(0, 2).join(", ")}${t.dropped.length > 2 ? " and more" : ""}.`);
  if (t.kept_own_weight.length) parts.push(`Kept your own weight for ${daysWords([...new Set(t.kept_own_weight)].sort())}.`);
  if (t.kept_fuller_night?.length) parts.push(`Kept the longer night already here for ${daysWords([...new Set(t.kept_fuller_night)].sort())}.`);
  if (t.notes?.length) parts.push(`${t.notes.slice(0, 2).join(". ")}${t.notes.length > 2 ? ". And more" : ""}.`);
  if (t.empty) parts.push(`${plural(t.empty, "figure")} empty.`);
  if (t.unknown) parts.push(`${plural(t.unknown, "name")} not known.`);
  return parts.join(" ");
}
