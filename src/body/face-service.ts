// The face check on the PC: saving one the phone sent (worked out in face.ts; the diary photo kept as a file beside
// the body checks' other files), having Claude look at its photo (face-look.ts), working one out again, the Checks
// page's part, the face diary's list, and the photo for his own apps (face-routes.ts, behind the same checks as the
// skin spot photos). A bot never gets the photo, its name or where it is kept: only figures and words (faceFigures),
// and no prompt is ever given them.
//
// The photo goes to Claude only while body.face_look is "on" (he said OK to the phone's one question), as one picture
// for that one reading, and never again once read. A check is always saved first, with its measured part; the reading
// follows (the phone waits for it). When Claude can't be reached or the plan is at its limit, the check says so and
// its photo is looked at later: a few tries over the next hours, with the next face check, or "Look at it now".
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { jpegSize } from "../gateway/picture-kind.js";
import { newId } from "../store/db.js";
import { getSetting, setSetting } from "../store/proactive.js";
import { addDays, localDay, zone } from "../time.js";
import { NORMAL_DAYS } from "./baseline.js";
import { faceDays, faceNormal, faceResult, workOutFace } from "./face.js";
import { FACE_INPUT, type FaceDiary, type FaceInput, type FaceScreen, type FaceValues } from "./face-shape.js";
import { COLOUR_NOT_READ, FACE_STILL, faceNormalLine, poorFace } from "./face-words.js";
import { diaryStays, LOOK_SETTINGS, type LookSetting, type LookWhy } from "./face-look-words.js";
import { LookUnavailable, readFace, type LookFacts } from "./face-look.js";
import { BODY_DIR, getCheck, listChecks, readRaw, rewriteCheck, saveCheck } from "./store.js";
import type { BodyCheck, PulseValues } from "./shape.js";

/** The setting: "ask" (the default: the phone asks once before the first check), "on" or "off". */
const LOOK_KEY = "body.face_look";
export function faceLookSetting(): LookSetting {
  const v = getSetting(LOOK_KEY);
  return (LOOK_SETTINGS as readonly string[]).includes(v) ? v as LookSetting : "ask";
}
export function setFaceLook(input: Record<string, unknown>): { look: LookSetting } {
  if (Object.keys(input).some(k => k !== "look") || !(LOOK_SETTINGS as readonly unknown[]).includes(input.look)) throw new Error("Choose ask, on or off.");
  setSetting(LOOK_KEY, input.look as string);
  if (input.look === "on") void retryPending();
  return { look: input.look as LookSetting };
}

const HISTORY = 14;
/** How near a fingertip pulse (the morning check) must be to be set beside the face pulse. */
export const FINGER_MINUTES = 15;
const fail = (words: string): never => { throw new Error(words); };

/** The diary photo's file: <id>.face.jpg among the body files, and only from an id of the right shape. */
const stillFile = (id: string) => /^body_[a-f0-9]{16}$/.test(id) ? path.join(BODY_DIR, `${id}.face.jpg`) : null;
const hasStill = (id: string) => { const at = stillFile(id); return !!at && existsSync(at); };
/** A face check's diary photo, for his own apps only (face-routes.ts); null when there is none. */
export function readStill(id: string): Buffer | null {
  const at = stillFile(id);
  return at && existsSync(at) ? readFileSync(at) : null;
}

/** His fingertip pulse nearest the face check, within 15 minutes either side; minutes: from it to the face check. */
function fingertip(at: Date) {
  const near = listChecks({ kind: "pulse", fromDay: addDays(localDay(at), -1) })
    .filter(c => c.quality !== "poor" && typeof (c.values as PulseValues).pulse === "number" && Math.abs(Date.parse(c.taken_at) - at.getTime()) <= FINGER_MINUTES * 60_000)
    .sort((a, b) => Math.abs(Date.parse(a.taken_at) - at.getTime()) - Math.abs(Date.parse(b.taken_at) - at.getTime()))[0];
  return near ? { pulse: (near.values as PulseValues).pulse!, minutes: Math.round((at.getTime() - Date.parse(near.taken_at)) / 60_000) } : null;
}
function withFinger(values: FaceValues, at: Date): FaceValues {
  if (values.pulse === undefined) return values;
  const finger = fingertip(at);
  return finger ? { ...values, finger_pulse: finger.pulse, finger_minutes: finger.minutes, pulse_diff: values.pulse - finger.pulse } : values;
}
const earlier = (at: Date, except?: string) =>
  listChecks({ kind: "face", fromDay: addDays(localDay(at), -NORMAL_DAYS) }).filter(c => c.id !== except && c.taken_at < at.toISOString());

/** A good check's words and its measured part, kept with it, against the checks before it. */
function said(values: FaceValues, at: Date, except?: string): { values: FaceValues; words: string } {
  const { measured_words: _old, ...rest } = values;
  const r = faceResult(rest, localDay(at), at.toISOString(), earlier(at, except));
  return { values: r.measured !== undefined ? { ...rest, measured_words: r.measured } : rest, words: r.words };
}
/** The values and words for a check at `at`; still: whether its diary photo is kept; look: what Claude already saw in
 * it, or why it hasn't (a check worked out again keeps them). */
function worked(data: FaceInput, at: Date, still: boolean, except?: string, look: Pick<FaceValues, "look" | "look_why"> = {}) {
  const result = workOutFace(data);
  if (result.quality === "poor") return { quality: result.quality, values: result.values, words: poorFace(result.values.why) };
  return { quality: result.quality, ...said({ ...withFinger({ ...result.values, still }, at), ...look }, at, except) };
}

/**
 * Save a face check the phone sent: worked out here; the diary photo, when it is a JPEG of the template's size and the
 * check counted, kept as its own file; and what the phone sent apart from the photo, so it can be worked out again.
 */
export function takeFace(input: unknown, now = new Date()): BodyCheck {
  const parsed = FACE_INPUT.safeParse(input);
  if (!parsed.success) fail("That face check could not be read. Take it again.");
  const { still, ...data } = parsed.data!;
  let photo: Buffer | null = null;
  if (still) {
    photo = Buffer.from(still.jpeg, "base64");
    const size = jpegSize(photo);
    if (!size || size.w !== FACE_STILL.w || size.h !== FACE_STILL.h) fail("That face check's photo could not be read. Take it again.");
  }
  const id = newId("body"), setting = faceLookSetting();
  const why: LookWhy = !photo ? "no_photo" : setting === "on" ? "waiting" : "off";
  const done = worked(data as FaceInput, now, !!photo, undefined, { look_why: why }), keep = !!photo && done.quality === "good";
  const check: BodyCheck = { id, kind: "face", taken_at: now.toISOString(), local_day: localDay(now), quality: done.quality, values: done.values, words: done.words };
  if (keep) { mkdirSync(BODY_DIR, { recursive: true }); writeFileSync(stillFile(id)!, photo!, { flag: "wx" }); }
  try { saveCheck(check, data); } catch (error) { if (keep) rmSync(stillFile(id)!, { force: true }); throw error; }
  // Saved first, then read: the phone asks for the reading (lookAtFace) and waits; it carries on if the phone goes.
  if (keep && why === "waiting") void lookAtFace(id).catch(() => undefined);
  return check;
}

/* ---------- Claude's look at the photo ---------- */

const reading = new Map<string, Promise<BodyCheck>>();
/** The light, as the check measured it, for the reading; and whether the light check failed (and why). */
function factsOf(v: FaceValues): LookFacts {
  const failed = v.colour_why && v.colour_why !== "few" && v.colour_why !== "none" ? COLOUR_NOT_READ[v.colour_why].replace(/^Colour wasn't read this time: /, "").replace(/\.$/, "") : null;
  return { ...(v.light ?? {}), lightFailed: failed };
}
/**
 * Have Claude look at a good check's photo, once: a check that already has its reading is given back as it is, and
 * two asks at once share one reading. Nothing is sent unless photo reading is on now and was on when it was taken. When Claude can't be reached, or the
 * plan is at its limit, the check says the photo will be looked at later and another try is set up.
 */
export function lookAtFace(id: string): Promise<BodyCheck> {
  const running = reading.get(id);
  if (running) return running;
  const job = (async (): Promise<BodyCheck> => {
    const check = getCheck(id);
    if (!check || check.kind !== "face") return fail("That check is no longer here.");
    const v = check.values as FaceValues;
    if (check.quality !== "good" || v.look) return check;
    // Only a photo taken while photo reading was on is ever sent: one taken while it was off (or ask) stays on the PC.
    if (v.look_why !== "waiting" && v.look_why !== "later" && v.look_why !== "limit") return check;
    const photo = readStill(id), at = new Date(check.taken_at);
    let look_why: LookWhy | undefined, look = undefined as FaceValues["look"];
    if (!photo) look_why = "no_photo";
    else if (faceLookSetting() !== "on") look_why = "off";
    else {
      try { look = await readFace(photo, factsOf(v)); }
      catch (error) { look_why = error instanceof LookUnavailable && error.limit ? "limit" : "later"; }
    }
    const fresh = getCheck(id);
    if (!fresh) return fail("That check is no longer here.");
    const { look: _l, look_why: _w, ...rest } = fresh.values as FaceValues;
    const out = said({ ...rest, ...(look ? { look } : { look_why }) }, at, id);
    const updated: BodyCheck = { ...fresh, values: out.values, words: out.words };
    rewriteCheck(updated);
    if (look_why === "later" || look_why === "limit") laterTry(); else if (look) { tries = 0; void retryPending(id); }
    return updated;
  })().finally(() => reading.delete(id));
  reading.set(id, job);
  return job;
}
/** Tries after Claude couldn't be reached: in 15 minutes, an hour, then four hours; the next face check tries again too. */
const LATER_MS = [15 * 60_000, 60 * 60_000, 4 * 60 * 60_000];
let timer: ReturnType<typeof setTimeout> | null = null, tries = 0;
function laterTry() {
  if (timer || tries >= LATER_MS.length) return;
  timer = setTimeout(() => { timer = null; tries++; void retryPending(); }, LATER_MS[tries]);
  timer.unref?.();
}
/** Look at the photos still waiting from the last week (one at a time; stops at the first that still can't be read). */
export async function retryPending(except?: string, now = new Date()) {
  if (faceLookSetting() !== "on") return;
  const stale = now.getTime() - 3 * 60_000;
  const waiting = listChecks({ kind: "face", fromDay: addDays(localDay(now), -7) }).filter(c => {
    const why = (c.values as FaceValues).look_why;
    return c.id !== except && c.quality === "good" && !reading.has(c.id) && (why === "later" || why === "limit" || (why === "waiting" && Date.parse(c.taken_at) < stale));
  });
  for (const c of waiting.reverse()) {
    const done = await lookAtFace(c.id).catch(() => null);
    if (!(done?.values as FaceValues | undefined)?.look) return;
  }
}

/** A kept face check worked out again from what the phone sent (after a fix to the working-out), against the checks before it. */
export function reworkFace(id: string): BodyCheck {
  const old = getCheck(id), parsed = FACE_INPUT.safeParse(readRaw(id));
  if (!old || old.kind !== "face" || !parsed.success) fail("That check or its recording is no longer here.");
  const kept = old!.values as FaceValues;
  const done = worked(parsed.data!, new Date(old!.taken_at), hasStill(id), id, { ...(kept.look ? { look: kept.look } : {}), ...(kept.look_why ? { look_why: kept.look_why } : {}) });
  const check: BodyCheck = { ...old!, quality: done.quality, values: done.values, words: done.words };
  rewriteCheck(check);
  return check;
}

/** The Checks page's part: the last face check, a short history and where his normal stands. */
export function faceScreen(now = new Date()): FaceScreen {
  const today = localDay(now), history = listChecks({ kind: "face", limit: HISTORY });
  const normal = faceNormal(faceDays(listChecks({ kind: "face", fromDay: addDays(today, -NORMAL_DAYS) })), today);
  return { last: history[0] ?? null, history, normal, normal_words: faceNormalLine(normal), look: faceLookSetting() };
}
/** The face diary: every check whose photo is kept, newest first, by date (the photos come one at a time from their route). */
export function faceDiary(): FaceDiary {
  const kept = listChecks({ kind: "face", limit: 400 }).filter(c => c.quality === "good" && (c.values as FaceValues).still && hasStill(c.id));
  const entries = kept.map(c => ({ id: c.id, taken_at: c.taken_at, local_day: c.local_day, words: c.words }));
  return { entries, zone: zone(), stays: diaryStays(faceLookSetting(), kept.some(c => !!(c.values as FaceValues).look)) };
}
