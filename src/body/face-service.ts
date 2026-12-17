// The face check on the PC: saving one the phone sent (worked out in face.ts; the diary photo kept as a file beside
// the body checks' other files), working one out again, the Checks page's part, the face diary's list, and the photo
// for his own apps (face-routes.ts, behind the same checks as the skin spot photos). A bot never gets the photo, its
// name or where it is kept: only figures and words (faceFigures), and no prompt is ever given them.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { jpegSize } from "../gateway/picture-kind.js";
import { newId } from "../store/db.js";
import { addDays, localDay, zone } from "../time.js";
import { NORMAL_DAYS } from "./baseline.js";
import { faceDays, faceNormal, faceWords, workOutFace } from "./face.js";
import { FACE_INPUT, type FaceDiary, type FaceInput, type FaceScreen, type FaceValues } from "./face-shape.js";
import { FACE_STILL, faceNormalLine, poorFace } from "./face-words.js";
import { BODY_DIR, getCheck, listChecks, readRaw, rewriteCheck, saveCheck } from "./store.js";
import type { BodyCheck, PulseValues } from "./shape.js";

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

/** The values and words for a check at `at`; still: whether its diary photo is kept. */
function worked(data: FaceInput, at: Date, still: boolean, except?: string) {
  const result = workOutFace(data);
  if (result.quality === "poor") return { quality: result.quality, values: result.values, words: poorFace(result.values.why) };
  const values = withFinger({ ...result.values, still }, at);
  return { quality: result.quality, values, words: faceWords(values, localDay(at), at.toISOString(), earlier(at, except)) };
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
  const id = newId("body"), done = worked(data as FaceInput, now, !!photo), keep = !!photo && done.quality === "good";
  const check: BodyCheck = { id, kind: "face", taken_at: now.toISOString(), local_day: localDay(now), quality: done.quality, values: done.values, words: done.words };
  if (keep) { mkdirSync(BODY_DIR, { recursive: true }); writeFileSync(stillFile(id)!, photo!, { flag: "wx" }); }
  try { saveCheck(check, data); } catch (error) { if (keep) rmSync(stillFile(id)!, { force: true }); throw error; }
  return check;
}

/** A kept face check worked out again from what the phone sent (after a fix to the working-out), against the checks before it. */
export function reworkFace(id: string): BodyCheck {
  const old = getCheck(id), parsed = FACE_INPUT.safeParse(readRaw(id));
  if (!old || old.kind !== "face" || !parsed.success) fail("That check or its recording is no longer here.");
  const done = worked(parsed.data!, new Date(old!.taken_at), hasStill(id), id);
  const check: BodyCheck = { ...old!, quality: done.quality, values: done.values, words: done.words };
  rewriteCheck(check);
  return check;
}

/** The Checks page's part: the last face check, a short history and where his normal stands. */
export function faceScreen(now = new Date()): FaceScreen {
  const today = localDay(now), history = listChecks({ kind: "face", limit: HISTORY });
  const normal = faceNormal(faceDays(listChecks({ kind: "face", fromDay: addDays(today, -NORMAL_DAYS) })), today);
  return { last: history[0] ?? null, history, normal, normal_words: faceNormalLine(normal) };
}
/** The face diary: every check whose photo is kept, newest first, by date (the photos come one at a time from their route). */
export function faceDiary(): FaceDiary {
  const entries = listChecks({ kind: "face", limit: 400 }).filter(c => c.quality === "good" && (c.values as FaceValues).still && hasStill(c.id))
    .map(c => ({ id: c.id, taken_at: c.taken_at, local_day: c.local_day, words: c.words }));
  return { entries, zone: zone() };
}
