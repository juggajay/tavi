// Body checks: taking one (worked out here in code, with its words), the Checks page, what a bot may read, and
// deleting one. The routes (hq/api.ts) and the bots' tools (hq/toolbox/body.ts) both come through here.
import { newId } from "../store/db.js";
import { addDays, localDay, zone } from "../time.js";
import { LAPSE_MS, SLOW_FRAME_MS, workOutAlert } from "./alert.js";
import { alertUsual, NORMAL_DAYS, pulseDays, pulseNormal, runDown } from "./baseline.js";
import { workOutPulse } from "./pulse.js";
import { eyesDays, eyesFigures, eyesNormal, eyesNormalForBot, eyesWords, workOutEyes } from "./eyes.js";
import { SIGHT, sightFigures, sightUsual, sightWords, workOutSight } from "./sight.js";
import { CHECK_INPUT, NAMES, type AlertValues, type BodyCheck, type CheckInput, type CheckValues, type ChecksScreen, type EyesValues, type Kind, type PulseValues, type Quality, type SightValues } from "./shape.js";
import { deleteCheck, getCheck, listChecks, readRaw, rewriteCheck, saveCheck } from "./store.js";
import { removeSkinSession, reworkSkin, skinFigures, skinScreen, skinSpotsForBot } from "./skin-service.js";
import { faceScreen, reworkFace } from "./face-service.js";
import { faceFigures, faceNormalForBot, faceWords } from "./face.js";
import { poorFace } from "./face-words.js";
import type { FaceValues } from "./face-shape.js";
import * as say from "./words.js";

const HISTORY = 14;

/** What the app says about a reading, against the checks before it. */
export function wordsFor(kind: Kind, quality: Quality, values: CheckValues, at: Date, earlier: readonly BodyCheck[]): string {
  if (kind === "eyes") return quality === "poor" ? say.poorEyes((values as EyesValues).why) : eyesWords(values as EyesValues, localDay(at), at.toISOString(), earlier);
  if (kind === "sight") return sightWords(quality, values as SightValues, at.toISOString(), earlier);
  if (kind === "face") return quality === "poor" ? poorFace((values as FaceValues).why) : faceWords(values as FaceValues, localDay(at), at.toISOString(), earlier);
  if (kind === "pulse") {
    const v = values as PulseValues;
    if (quality === "poor") return say.poorPulse(v.why);
    const day = localDay(at);
    const days = pulseDays([...earlier.filter(c => c.kind === "pulse"), { id: "", kind, taken_at: at.toISOString(), local_day: day, quality, values, words: "" }]);
    const normal = pulseNormal(days, day);
    // While his own normal builds, where the pulse sits against the published adult range.
    if (quality === "pulse_only") return say.pulseSentence({ pulse: v.pulse!, range: !normal.ready });
    const spreads = normal.ready ? (v.ln_rmssd! - normal.ln_rmssd!.mean) / normal.ln_rmssd!.sd : null;
    return say.pulseSentence({ pulse: v.pulse!, rmssd: v.rmssd, spreads, days: normal.days, needed: normal.needed, unusual: v.pulse! >= 120 || v.pulse! <= 40, runDown: runDown(days, day, normal), range: !normal.ready });
  }
  const v = values as AlertValues, before = earlier.filter(c => c.kind === "alert");
  const practice = before.length === 0;
  const slow = (v.frame_ms ?? 0) >= SLOW_FRAME_MS;
  if (quality === "poor") return say.alertPoor(practice, slow);
  const usual = alertUsual(before);
  if (usual.ready) return say.alertSentence({ median: v.median_ms!, lapses: v.lapses!, practice, compare: { diff: v.median_ms! - Math.round(usual.median_ms!), extra: v.lapses! - usual.lapses! }, tests: usual.tests, set: true, slow });
  const tests = usual.tests + 1;
  return say.alertSentence({ median: v.median_ms!, lapses: v.lapses!, practice, compare: null, tests, set: tests >= usual.needed, slow, meaning: { answers: v.trials ?? v.valid!, lapseMs: LAPSE_MS } });
}

function workOut(input: CheckInput) {
  const parsed = CHECK_INPUT.safeParse(input);
  if (!parsed.success) throw new Error("That check could not be read. Take it again.");
  const data = parsed.data;
  return { data, ...(data.kind === "pulse" ? workOutPulse(data) : data.kind === "alert" ? workOutAlert(data) : data.kind === "eyes" ? workOutEyes(data) : workOutSight(data)) };
}
// The eye check looks back two normals: its yellow line weighs the check before against the normal of its own day.
const earlierThan = (kind: Kind, at: Date, except?: string) =>
  listChecks(kind === "pulse" || kind === "eyes" ? { kind, fromDay: addDays(localDay(at), -(kind === "eyes" ? 2 : 1) * NORMAL_DAYS) } : { kind }).filter(c => c.id !== except && c.taken_at < at.toISOString());

/** Work out a check the phone sent, keep it with what was sent, and say what it means. */
export function takeCheck(input: unknown, now = new Date()): BodyCheck {
  const worked = workOut(input as CheckInput);
  const kind = worked.data.kind;
  const check: BodyCheck = { id: newId("body"), kind, taken_at: now.toISOString(), local_day: localDay(now), quality: worked.quality, values: worked.values, words: "" };
  check.words = wordsFor(kind, worked.quality, worked.values, now, earlierThan(kind, now));
  return saveCheck(check, worked.data);
}

/** Work a kept check out again from its recording (after a fix to the working-out), against the checks before it. */
export function reworkCheck(id: string): BodyCheck {
  const old = getCheck(id), raw = readRaw(id);
  if (old?.kind === "skin") return reworkSkin(id);
  if (old?.kind === "face") return reworkFace(id);
  if (!old || !raw) throw new Error("That check or its recording is no longer here.");
  const worked = workOut(raw as CheckInput), at = new Date(old.taken_at);
  const check: BodyCheck = { ...old, quality: worked.quality, values: worked.values, words: wordsFor(old.kind, worked.quality, worked.values, at, earlierThan(old.kind, at, id)) };
  rewriteCheck(check);
  return check;
}

export function checksScreen(now = new Date()): ChecksScreen {
  const today = localDay(now);
  const pulse = listChecks({ kind: "pulse", limit: HISTORY }), alert = listChecks({ kind: "alert", limit: HISTORY });
  const normal = pulseNormal(pulseDays(listChecks({ kind: "pulse", fromDay: addDays(today, -NORMAL_DAYS) })), today);
  const usual = alertUsual(listChecks({ kind: "alert" }));
  const eyes = listChecks({ kind: "eyes", limit: HISTORY }), sight = listChecks({ kind: "sight", limit: HISTORY });
  const eyesUsual = eyesNormal(eyesDays(listChecks({ kind: "eyes", fromDay: addDays(today, -NORMAL_DAYS) })), today);
  const sightUsualNow = sightUsual(listChecks({ kind: "sight", limit: SIGHT.usualTests * 2 }));
  // A test a month: the next one about 30 days after the last.
  const next = sight[0] ? new Date(Date.parse(sight[0].taken_at) + SIGHT.everyDays * 86_400_000).toLocaleDateString("en-AU", { timeZone: zone(), day: "numeric", month: "long" }) : undefined;
  return {
    zone: zone(),
    pulse: { last: pulse[0] ?? null, history: pulse, normal, normal_words: say.normalLine(normal) },
    alert: { last: alert[0] ?? null, history: alert, usual, usual_words: say.usualLine(usual) },
    eyes: { last: eyes[0] ?? null, history: eyes, normal: eyesUsual, normal_words: eyesNormalForBot(eyesUsual).words },
    sight: { last: sight[0] ?? null, history: sight, usual: { ...sightUsualNow, ...(next ? { next } : {}) }, usual_words: say.sightUsualLine({ ...sightUsualNow, next }) },
    skin: skinScreen(now),
    face: faceScreen(now),
  };
}

export function listFor(kind: Kind | undefined, limit = HISTORY) { return listChecks({ kind, limit: Math.max(1, Math.min(200, limit)) }); }
export function oneCheck(id: string) { const c = getCheck(id); if (!c) throw new Error("That check is no longer here."); return c; }
export function removeCheck(id: string) {
  if (getCheck(id)?.kind === "skin") return removeSkinSession(id);
  if (!deleteCheck(id)) throw new Error("That check is no longer here.");
  return { deleted: id };
}

/** A check's figures for a bot: numbers only, and none at all from a reading that could not be read. */
function figures(c: BodyCheck) {
  if (c.kind === "skin") return skinFigures(c);
  if (c.quality === "poor") return {};
  if (c.kind === "eyes") return eyesFigures(c.values as EyesValues);
  if (c.kind === "face") return faceFigures(c.values as FaceValues);
  if (c.kind === "sight") return sightFigures(c.values as SightValues);
  if (c.kind === "pulse") {
    const v = c.values as PulseValues;
    return { pulse: v.pulse, clean_beats: v.beats, clean_share: v.clean_share, ...(c.quality === "good" ? { recovery_measure_ms: Math.round(v.rmssd!), recovery_log: v.ln_rmssd } : {}) };
  }
  const v = c.values as AlertValues;
  return { median_ms: v.median_ms, slowest_tenth_ms: v.slowest_ms, lapses: v.lapses, false_starts: v.false_starts, taps: v.valid };
}

/** What read_body_checks gives a bot: recent checks and where his normal stands. Never a recording. */
export function readForBot(kind: Kind | undefined, days = 14, now = new Date()) {
  const today = localDay(now), from = addDays(today, -(Math.max(1, Math.min(90, days)) - 1));
  const checks = listChecks({ kind, fromDay: from, limit: 200 }).map(c => ({
    kind: c.kind, check: NAMES[c.kind], taken_at: c.taken_at, local_day: c.local_day,
    reading: c.quality === "poor" ? "could not be read" : c.quality === "pulse_only" ? "pulse only" : "good",
    figures: figures(c), words: c.words,
  }));
  const screen = checksScreen(now), n = screen.pulse.normal, u = screen.alert.usual, s = screen.sight.usual;
  const wants = (k: Kind) => !kind || kind === k;
  return {
    checks,
    ...(wants("skin") ? { skin_spots: skinSpotsForBot(now) } : {}),
    normal: {
      ...(wants("pulse") ? { morning_check: { words: screen.pulse.normal_words, ready: n.ready, days_with_readings: n.days, days_needed: n.needed,
        ...(n.ready ? { usual_pulse: n.pulse!.mean, pulse_spread: n.pulse!.sd, usual_recovery_measure_ms: Math.round(n.rmssd!), usual_recovery_log: n.ln_rmssd!.mean, recovery_log_spread: n.ln_rmssd!.sd } : {}),
        ...(n.recent ? { last_7_days: { days_with_readings: n.recent.days, pulse: n.recent.pulse, recovery_measure_ms: Math.round(n.recent.rmssd) } } : {}) } } : {}),
      ...(wants("alert") ? { alertness_test: { words: screen.alert.usual_words, ready: u.ready, good_tests: u.tests, tests_needed: u.needed,
        ...(u.ready ? { usual_median_ms: Math.round(u.median_ms!), usual_lapses: u.lapses } : {}) } } : {}),
      ...(wants("eyes") ? { eye_check: eyesNormalForBot(screen.eyes.normal) } : {}),
      ...(wants("face") ? { face_check: faceNormalForBot(screen.face.normal) } : {}),
      ...(wants("sight") ? { vision_test: { words: screen.sight.usual_words, tests: s.tests,
        ...(s.tests ? { usual_right_logmar: s.right, usual_left_logmar: s.left, next_about: s.next } : {}) } } : {}),
    },
    days, zone: screen.zone,
  };
}
