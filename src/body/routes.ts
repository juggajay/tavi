// The Health routes for the owner's apps, under /api/hq/body/... beside the body checks' own (hq/api.ts sends anything
// under /body/ here after those). Like the checks, they need no running team: everything is worked out here, in code,
// and kept in this PC's database. api.ts has already refused other websites and Tavi's own browser; an error thrown here
// becomes a 400 with its words.
import { daySummaries, daySummary, today } from "./day-parts.js";
import { saveScreen, screenFor } from "./screens.js";
import { isDay } from "./day.js";
import { addWeight, removeWeight, weightScreen } from "./weight.js";
import { healthExport, keepHealthFile } from "./export.js";
import { morningSetting, setMorning } from "./morning.js";
import { TRAINING_ROUTES } from "../training/routes.js";
import { SKIN_ROUTES } from "./skin-routes.js";
import { FACE_ROUTES } from "./face-routes.js";
import { WATCH_ROUTES } from "./watch-routes.js";
import { EATING_ROUTES } from "../eating/routes.js";
import { MEASURE_ROUTES } from "./measure-routes.js";
import { SCAN_ROUTES } from "./scan/routes.js";

export type Reply = (status: number, value: unknown) => void;
/** The request's JSON object; max: a larger size limit in bytes, for the one route that is sent a photo. */
export type Read = (max?: number) => Promise<Record<string, unknown>>;
/** Sends a JPEG as a picture only his own apps may show (api.ts sets how). */
export type Photo = (bytes: Buffer) => void;
/** stream: the request's own bytes (the history file, read as it comes); onPc: the request came from this PC; host:
 * the address the app reached Tavi by (the phone's, through Tailscale Serve). */
export type More = { stream?: AsyncIterable<Buffer>; onPc?: boolean; host?: string };
type Route = (match: RegExpExecArray, ctx: { method: string; url: URL; read: Read; send: Reply; photo: Photo } & More) => Promise<boolean | void> | boolean | void;

export function only(data: Record<string, unknown>, keys: string[]) {
  if (Object.keys(data).some(k => !keys.includes(k))) throw new Error("That can't be changed here.");
  return data;
}
const number = (raw: string | null, what: string, max: number) => {
  if (raw === null) return undefined;
  if (!/^\d{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > max) throw new Error(`Choose ${what}, up to ${max}.`);
  return Number(raw);
};
const dayParam = (raw: string | null) => {
  if (raw === null) return undefined;
  if (!isDay(raw)) throw new Error("Write the day as 2026-12-07.");
  return raw;
};

/** Each route: a pattern on the path after /body, the methods it takes, and what it does. */
export type BodyRoutes = [RegExp, string[], Route][];
const routes: BodyRoutes = [
  [/^\/today$/, ["GET"], (_m, c) => c.send(200, today())],
  [/^\/day$/, ["GET"], (_m, c) => { const day = dayParam(c.url.searchParams.get("day")); c.send(200, day ? daySummary(day) : today()); }],
  [/^\/days$/, ["GET"], (_m, c) => c.send(200, { days: daySummaries(number(c.url.searchParams.get("days"), "how many days", 62) ?? 7, dayParam(c.url.searchParams.get("to"))) })],
  [/^\/weight$/, ["GET", "POST"], async (_m, c) => {
    if (c.method === "GET") { c.send(200, weightScreen(number(c.url.searchParams.get("days"), "how many days", 730) ?? 84)); return; }
    const data = only(await c.read(), ["kg", "day"]);
    if (data.day !== undefined && typeof data.day !== "string") throw new Error("Write the day as 2026-12-07.");
    c.send(200, { saved: addWeight(data.kg as number, data.day as string | undefined), screen: weightScreen() });
  }],
  [/^\/weight\/(fact_[a-f0-9]{16})$/, ["DELETE"], (m, c) => { removeWeight(m[1]); c.send(200, { deleted: m[1], screen: weightScreen() }); }],
  // The morning Health line's setting (off unless he switches it on, and its time).
  [/^\/morning$/, ["GET", "PUT"], async (_m, c) => c.send(200, c.method === "GET" ? morningSetting() : setMorning(only(await c.read(), ["on", "time"])))],
  // "Export my Health data": one zip made here and kept among the files Tavi made; the app saves it by its download.
  [/^\/export$/, ["POST"], async (_m, c) => {
    const data = only(await c.read(), ["from", "to"]);
    const made = healthExport({ from: dayParam(typeof data.from === "string" ? data.from : null), to: dayParam(typeof data.to === "string" ? data.to : null) });
    const doc = await keepHealthFile(made.name, made.data);
    c.send(200, { file_id: doc.id, name: made.name, counts: made.counts, bytes: made.data.length });
  }],
  // The vision test's screen and camera set-up for one phone, under its own words (body/screens.ts).
  [/^\/screen$/, ["GET", "POST"], async (_m, c) => {
    if (c.method === "POST") { c.send(200, saveScreen(await c.read())); return; }
    c.send(200, { setup: screenFor(c.url.searchParams.get("device") ?? "") });
  }],
];
/** True when the route was one of these (answered, or refused for its method). The other Health domains' tables (the
 * gym's, the skin spot diary's, the face check's, the Watch's, the food log's) are listed here, one each. */
export async function bodyRoute(route: string, method: string, url: URL, read: Read, send: Reply, photo: Photo, more: More = {}): Promise<boolean> {
  if (!route.startsWith("/body/")) return false;
  const tail = route.slice(5);
  for (const [pattern, methods, run] of [...routes, ...TRAINING_ROUTES, ...SKIN_ROUTES, ...FACE_ROUTES, ...WATCH_ROUTES, ...EATING_ROUTES, ...MEASURE_ROUTES, ...SCAN_ROUTES]) {
    const match = pattern.exec(tail);
    if (!match) continue;
    if (!methods.includes(method)) { send(405, { error: "That can't be done here." }); return true; }
    await run(match, { method, url, read, send, photo, ...more });
    return true;
  }
  return false;
}
