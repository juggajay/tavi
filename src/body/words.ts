// Every sentence a body check says, in one place so it is easy to review. They are made in code from these fixed words,
// never by a model. They compare him only with his own normal or usual; they never judge his health, never say he is
// fine or safe to drive, and never give a number from a reading that could not be read.

export const POOR_PULSE = "Couldn't get a good reading. Rest the fingertip lightly and keep still.";
export const POOR_PULSE_WHY: Record<string, string> = {
  gap: "The camera paused part way through.",
  frame_rate: "The camera ran too slowly.",
  bright: "The light was too strong for the camera.",
};
export const NO_RECOVERY = "The recovery measure couldn't be read this time. Keep still for the whole minute.";
export const UNUSUAL = "That is an unusual resting reading. Sit quietly for five minutes and take it again. If it stays there, or you feel unwell, talk to a doctor.";
export const POOR_ALERT = "That one didn't count. Try again when you can give it three minutes.";
export const PRACTICE = "This was a practice run.";
export const SLOW_SCREEN = "The screen was running slow (Low Power Mode does this). Turn it off for a truer time.";
export const NOT_MEDICAL = "These checks compare you with your own normal. They are not medical advice.";
export const SAME_TIME = "Any time works. The same time each day, on waking and sitting, compares best.";
export const PULSE_STEPS = "Sit still. Rest a fingertip lightly over the back camera and its light.";
export const ALERT_STEPS = "Tap the screen the moment the counter starts. 3 minutes.";
export const TORCH_BY_HAND = "Turn the torch on from Control Centre, or do this in bright light.";
export const ON_THE_PHONE = "Checks are taken on the phone: open Health there, then Checks.";

import { LAPSE_GUIDE, RESTING_BLINKS, RESTING_PULSE } from "./ranges.js";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const lapses = (n: number) => plural(n, "lapse", "lapses");

/** Where a reading sits against his normal, from how many of his usual day-to-day spreads it is away. */
export function against(spreads: number) {
  const side = spreads > 0 ? "above" : "below", size = Math.abs(spreads);
  return size <= 1 ? "about your normal" : size <= 2 ? `a little ${side} your normal` : `well ${side} your normal`;
}
export const building = (n: number, of: number, what: "days" | "tests") =>
  `Building your ${what === "days" ? "normal" : "usual"}: ${n} of ${of} ${what}.`;
export const USUAL_SET = "Your usual is set. The next test is compared with it.";
export const runDownWords = (days: number) =>
  `Pulse up and recovery measure down ${days} days running. That pattern can go with a heavy week, short sleep, drinks or something coming on. An easier day is worth thinking about.`;

/** Where a resting pulse sits against the published adult range (ranges.ts), said while his own normal is building. */
export function pulseRange(pulse: number) {
  const range = `the adult resting range of ${RESTING_PULSE.low} to ${RESTING_PULSE.high}`;
  if (pulse < RESTING_PULSE.low) return `That's under ${range}; a lower resting pulse is common in people who exercise a lot.`;
  return pulse > RESTING_PULSE.high ? `That's over ${range}.` : `That's within ${range}.`;
}
/** The morning check's words for a good reading. spreads: the recovery measure against his normal; null while building.
 * range: say where the pulse sits against the adult range (while his normal is building). */
export function pulseSentence(o: { pulse: number; rmssd?: number; spreads?: number | null; days?: number; needed?: number; unusual?: boolean; runDown?: number; range?: boolean }) {
  const parts = [`Pulse ${o.pulse}.`];
  if (o.range) parts.push(pulseRange(o.pulse));
  if (o.rmssd === undefined) parts.push(NO_RECOVERY);
  else if (o.spreads === null || o.spreads === undefined) parts.push(`Recovery measure ${Math.round(o.rmssd)}.`, building(o.days ?? 0, o.needed ?? 7, "days"));
  else parts.push(`Recovery measure ${Math.round(o.rmssd)}, ${against(o.spreads)}.`);
  if (o.runDown) parts.push(runDownWords(o.runDown));
  if (o.unusual) parts.push(UNUSUAL);
  return parts.join(" ");
}
export const poorPulse = (why?: string) => [POOR_PULSE, why ? POOR_PULSE_WHY[why] : undefined].filter(Boolean).join(" ");

const signed = (ms: number) => `${ms >= 0 ? "+" : "-"}${Math.abs(ms)} ms`;
/**
 * The alertness test's comparison with his usual: difference in median ms and lapses over his usual lapses. With a
 * lapse at 425 ms and about 60 trials, a rested test has a few lapses and its count wanders by one or two from day to
 * day, so two over the usual is still about the usual; three over is a little slower and five over well slower.
 */
export function alertAgainst(diff: number, lapsesNow: number, extraLapses: number) {
  if (diff >= 60 || extraLapses >= 5) return `Well slower than your usual (${signed(diff)}, ${lapses(lapsesNow)}). That pattern goes with short sleep. Before a long drive, a break or a 20 minute nap is worth it.`;
  if (diff > 25 || extraLapses >= 3) return `A little slower than your usual (${signed(diff)}, ${lapses(lapsesNow)}).`;
  if (diff < -25) return `Faster than your usual (${Math.abs(diff)} ms quicker, ${lapses(lapsesNow)}).`;
  return "About your usual.";
}
/** What the lapse count means, said while his usual is building: what a lapse is, what brings them on, and whether this
 * many is few for a test this long by the app's own rough guide (ranges.ts), never as a medical cut-off. */
export function lapseMeaning(n: number, answers: number, lapseMs: number) {
  const share = answers > 0 ? n / answers : 0;
  const size = share <= LAPSE_GUIDE.few ? "few" : share <= LAPSE_GUIDE.fair ? "a fair number" : "a lot";
  const count = n === 0 ? `None of your ${answers} answers was that slow.` : `${n} of ${answers} answers is ${size} for a 3 minute test, by this app's rough guide.`;
  return `A lapse is an answer slower than ${lapseMs} ms; short sleep is what brings them on. ${count}`;
}
export function alertSentence(o: { median: number; lapses: number; practice: boolean; compare?: { diff: number; extra: number } | null; tests: number; set: boolean; slow?: boolean; meaning?: { answers: number; lapseMs: number } }) {
  const parts = [`Median ${o.median} ms, ${lapses(o.lapses)}.`];
  if (o.practice) parts.push(PRACTICE);
  if (o.compare) parts.push(alertAgainst(o.compare.diff, o.lapses, o.compare.extra));
  else {
    if (o.meaning) parts.push(lapseMeaning(o.lapses, o.meaning.answers, o.meaning.lapseMs));
    parts.push(o.set ? USUAL_SET : building(o.tests, 3, "tests"));
  }
  if (o.slow) parts.push(SLOW_SCREEN);
  return parts.join(" ");
}
export const alertPoor = (practice: boolean, slow = false) => [POOR_ALERT, practice ? PRACTICE : "", slow ? SLOW_SCREEN : ""].filter(Boolean).join(" ");

/** For the Checks page and the bots: where his normal stands. */
export function normalLine(n: { ready: boolean; days: number; needed: number; pulse?: { mean: number }; rmssd?: number; recent?: { days: number; pulse: number; rmssd: number } }) {
  if (!n.ready) return building(n.days, n.needed, "days");
  const usual = `Your normal: pulse ${Math.round(n.pulse!.mean)}, recovery measure ${Math.round(n.rmssd!)} (${plural(n.days, "day", "days")} in the last 28).`;
  return n.recent ? `${usual} Last 7 days: pulse ${Math.round(n.recent.pulse)}, recovery measure ${Math.round(n.recent.rmssd)}.` : usual;
}
export function usualLine(u: { ready: boolean; tests: number; needed: number; median_ms?: number; lapses?: number }) {
  return u.ready ? `Your usual: median ${Math.round(u.median_ms!)} ms, ${lapses(Math.round(u.lapses!))} (from ${plural(u.tests, "test", "tests")}).` : building(u.tests, u.needed, "tests");
}

/* ---------- the eye check (src/body/eyes.ts) ---------- */
export const EYES_STEPS = "Hold the phone at arm's length, face the light, look at the dot. 25 seconds.";
export const EYES_NOTHING_KEPT = "No picture is kept or sent: only numbers go to your PC.";
export const SEE_SOMEONE = "A red eye that hurts, a sudden change in what you see, flashes, a curtain or shadow across your sight, or an eye injury: see an optometrist or GP the same day, or go to emergency.";
export const POOR_EYES = "Couldn't get a good look. Face the light and try again.";
export const POOR_EYES_WHY: Record<string, string> = {
  face_lost: "Your face was out of view for too long.",
  looking_away: "Your head was turned away from the dot for too long.",
  too_dark: "It was too dark.",
  few_frames: "The camera ran too slowly.",
};
export const SLOW_CAMERA = "The camera ran slowly, so blink lengths aren't given this time.";
export const EYES_NORMAL_SET = "Your normal is set. The next check is compared with it.";
export const WHITES_USUAL = "Whites about your usual.";
export const REDDER = "Eyes redder than your usual. Dust, wind, sun and short sleep all do that.";
export const YELLOW_TWICE = "The whites look more yellow than your usual on two checks. Light and the camera can do that; if you can see it in a mirror in daylight, see your GP.";
export const WHITES_NOT_READ: Record<string, string> = {
  dim: "The whites couldn't be read this time: the light was too dim.",
  coloured: "The whites couldn't be read this time: the light was too coloured.",
  few: "The whites couldn't be read this time: too little of them showed.",
  none: "The whites couldn't be read this time.",
};
export const blinksLonger = (ms: number, usual: number) => `Longer blinks than your normal today (median ${ms} ms against ${usual}). That goes with tiredness.`;
export const moreShut = (share: number, usual: number, tired: boolean) =>
  `More of the time with your eyes mostly shut than your normal (${share}% against ${usual}%).${tired ? " That goes with tiredness." : ""}`;

/** Where a blink rate sits against the published resting range (ranges.ts), said while his normal is building. */
export function blinkRange(blinks: number) {
  const range = `the ${RESTING_BLINKS.low} to ${RESTING_BLINKS.high} a minute typical when quietly looking ahead`;
  if (blinks > RESTING_BLINKS.high) return `That's over ${range}, though looking at a screen, as in this check, usually lowers it.`;
  return `That's ${blinks < RESTING_BLINKS.low ? "under" : "within"} ${range}; looking at a screen, as in this check, usually lowers it.`;
}
/** The eye check's words for a good reading. spreads: blinks a minute against his normal; null while it is building. */
export function eyesSentence(o: {
  blinks: number; spreads: number | null; days: number; needed: number; medianMs?: number;
  longer?: { ms: number; usual: number }; shut?: { share: number; usual: number }; slow?: boolean;
  whites: "usual" | "redder" | "building" | keyof typeof WHITES_NOT_READ; yellowTwice?: boolean;
}) {
  const parts: string[] = [];
  if (o.spreads === null) {
    parts.push(`${o.blinks} ${o.blinks === 1 ? "blink" : "blinks"} a minute.`, blinkRange(o.blinks));
    if (o.medianMs !== undefined) parts.push(`Median blink ${o.medianMs} ms.`);
    parts.push(o.days >= o.needed ? EYES_NORMAL_SET : building(o.days, o.needed, "days"));
  } else parts.push(`${o.blinks} ${o.blinks === 1 ? "blink" : "blinks"} a minute, ${against(o.spreads)}.`);
  if (o.longer) parts.push(blinksLonger(o.longer.ms, o.longer.usual));
  if (o.shut) parts.push(moreShut(o.shut.share, o.shut.usual, !o.longer));
  if (o.slow) parts.push(SLOW_CAMERA);
  if (o.whites === "usual") parts.push(WHITES_USUAL);
  else if (o.whites === "redder") parts.push(REDDER);
  else if (o.whites !== "building") parts.push(WHITES_NOT_READ[o.whites]);
  if (o.yellowTwice) parts.push(YELLOW_TWICE);
  return parts.join(" ");
}
export const poorEyes = (why?: string) => [POOR_EYES, why ? POOR_EYES_WHY[why] : undefined].filter(Boolean).join(" ");
/** For the Checks page and the bots: where his eye check normal stands. */
export function eyesNormalLine(n: { ready: boolean; days: number; needed: number; blinks?: number; median_ms?: number }) {
  if (!n.ready) return building(n.days, n.needed, "days");
  return `Your normal: ${Math.round(n.blinks!)} blinks a minute${n.median_ms === undefined ? "" : `, median blink ${Math.round(n.median_ms)} ms`} (${plural(n.days, "day", "days")} in the last 28).`;
}

/* ---------- the vision test (src/body/sight.ts) ---------- */
export const SIGHT_LIMITS = "A home trend, not an eye test. Glasses on if you wear them for reading.";
export const SIGHT_STEPS = "Hold the phone at arm's length, elbow slightly bent, about 40 cm.";
export const SIGHT_ANSWER = "Swipe or tap the way the E's arms point. Guess if you're not sure.";
export const SIGHT_COVER = { right: "Cover your left eye with your hand. Your right eye reads first.", left: "Now cover your right eye with your hand. Your left eye reads." } as const;
export const SIGHT_CHANGE = "That is a change worth having checked. Book an optometrist.";
export const GRID_STEPS = "Cover one eye, look at the dot. Are any lines wavy, broken or missing?";
export const GRID_YES = "Wavy or missing lines should be checked by an optometrist soon.";
export const GRID_NO = "No wavy or missing lines.";
export const DISTANCE_NOT_CHECKED = "Distance not checked.";
export const SIGHT_FIRST = "Your first test: the next one is compared with it.";
export const SMALLEST_LINE = "That is the smallest line this screen can draw truly.";
export const POOR_SIGHT = "That test didn't finish, so it doesn't count. Try again when you have two minutes.";
export const CARD_STEPS = "Once for this phone: hold a bank card upright, flat against the screen, and drag the box's lower edge until it is exactly as long as the card.";
export const CAMERA_STEPS = "Once only: hold the phone 40 cm from your eyes, measured with a ruler or tape from the screen to the bridge of your nose, look at the screen and tap Measured.";
const LINES = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"];
const score = (v: number) => (Math.round(v * 100) / 100).toFixed(2);
/** One eye's result: the lines passed (4 of 5 letters) of the lines this screen draws, and the score by letters. */
export const eyeResult = (side: "Right" | "Left", passed: number, of: number, value: number) =>
  passed > 0 ? `${side} eye: line ${passed} of ${of} (${score(value)}).` : `${side} eye: no line passed (${score(value)}).`;
/** Against his last test, in whole lines (positive: worse). when: "last month" or "your last test". */
export function sightAgainst(right: number, left: number, when: string) {
  if (right === 0 && left === 0) return `The same as ${when}.`;
  return ([["right", right], ["left", left]] as const).filter(([, n]) => n !== 0)
    .map(([side, n]) => `${LINES[Math.min(8, Math.abs(n))]} ${Math.abs(n) === 1 ? "line" : "lines"} ${n > 0 ? "worse" : "better"} than ${when} in the ${side} eye.`).join(" ");
}
export function sightUsualLine(u: { tests: number; right?: number; left?: number; next?: string }) {
  if (!u.tests) return "Once a month is plenty.";
  const usual = `Your usual: right ${score(u.right!)}, left ${score(u.left!)} (from ${plural(u.tests, "test", "tests")}).`;
  return u.next ? `${usual} Next one about ${u.next}.` : usual;
}

/** Words a body check must never use, checked by the tests over every sentence above. */
export const NEVER = [/\bfine\b/i, /\bhealthy\b/i, /normal heart/i, /\bsafe\b/i, /diagnos/i, /\bfit\b/i, /impaired/i, /ok to drive/i, /monitor your condition/i, /\btreat/i, /detect disease/i];
