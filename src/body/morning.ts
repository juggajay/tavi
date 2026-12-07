// The morning Health line: an opt-in setting (off by default) with a time. At that time (or when the day's first packet
// from the Watch arrives, if that is later), and never in quiet hours, the app sends one short update made entirely in
// code from last night's figures and the day's joined-up lines: no model is asked anything. The scheduler's heartbeat
// (proactive/scheduler.ts, every 30 s) calls morningTick; the notice goes through the app's own queue, which holds a
// normal notice until quiet hours end.
import { getSetting, inQuietHours, setSetting } from "../store/proactive.js";
import { queueNotification } from "../proactive/notify.js";
import { addDays, localDay, minutesOfDay } from "../time.js";
import { daySummary } from "./day-parts.js";
import { lastPacket } from "./packet.js";

const KEY = "body.morning_line", SENT = "body.morning_sent";
/** Waiting for the Watch's packet stops at this time of day: the line goes without it. */
const LATEST = 11 * 60;
export type Morning = { on: boolean; time: string };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function morningSetting(): Morning {
  try { const v = JSON.parse(getSetting(KEY) || "null") as Partial<Morning> | null; if (v && typeof v.on === "boolean" && TIME.test(v.time ?? "")) return { on: v.on, time: v.time! }; } catch { /* the default */ }
  return { on: false, time: "07:00" };
}
export function setMorning(input: Record<string, unknown>): Morning {
  const now = morningSetting(), on = input.on === undefined ? now.on : input.on, time = input.time === undefined ? now.time : input.time;
  if (typeof on !== "boolean") throw new Error("Choose on or off.");
  if (typeof time !== "string" || !TIME.test(time)) throw new Error("Write the time as 07:00.");
  setSetting(KEY, JSON.stringify({ on, time }));
  return { on, time };
}

/** The line itself: last night's sleep from the Watch's part, then the day's first joined-up lines (two at most). */
export function morningWords(now = new Date()): string | null {
  const s = daySummary(localDay(now), now), parts: string[] = [];
  const sleep = s.parts.watch?.words.match(/^(Slept [^.]+\.|In bed [^.;]+;[^.]+\.)/)?.[1];
  if (sleep) parts.push(sleep);
  for (const l of s.joined.slice(0, 2)) parts.push(l.words);
  return parts.length ? parts.join(" ") : null;
}

/** Called by the heartbeat. Sends today's line once, when it is due; returns what was queued (for the tests). */
export function morningTick(now = new Date()): string | null {
  const m = morningSetting(), today = localDay(now);
  if (!m.on || getSetting(SENT) === today) return null;
  const [h, mi] = m.time.split(":").map(Number), at = minutesOfDay(now);
  if (at < h * 60 + mi || inQuietHours(now)) return null;
  // The Watch in use (a packet in the last three days) but today's not here yet: wait for it, until late morning.
  const last = lastPacket(), recent = last && localDay(new Date(last.at)) >= addDays(today, -3), arrived = last && localDay(new Date(last.at)) === today;
  if (recent && !arrived && at < Math.max(LATEST, h * 60 + mi + 1)) return null;
  setSetting(SENT, today);
  const words = morningWords(now);
  if (!words) return null; // nothing to say today: no message at all
  queueNotification({ title: "Health this morning", spoken: words, priority: "normal", source: "health:morning" });
  return words;
}
