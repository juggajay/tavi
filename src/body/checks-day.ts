// The body checks' part of the day summary: the day's last morning check, alertness test, eye check and vision test,
// and the skin spots photographed that day, read from their own table (body_checks is their record; they are not
// copied into the facts). A reading that could not be read shows no number. A skin spot shows its width only, never a
// photo; the eye check its blinks, never the whites' indexes (comparisons with his own earlier checks only); the face
// check only that it was taken and its words (its figures are comparisons with his own earlier checks), never its photo.
import { registerDayPart, type DayFigure } from "./day.js";
import { listChecks } from "./store.js";
import { getSpot } from "./skin-store.js";
import type { AlertValues, BodyCheck, EyesValues, PulseValues, SightValues } from "./shape.js";
import type { SkinValues } from "./skin-shape.js";

registerDayPart("checks", day => {
  const that = listChecks({ fromDay: day }).filter(c => c.local_day === day);
  if (!that.length) return null;
  const figures: DayFigure[] = [], words: string[] = [];
  const pulse = that.find(c => c.kind === "pulse"), alert = that.find(c => c.kind === "alert");
  const eyes = that.find(c => c.kind === "eyes"), sight = that.find(c => c.kind === "sight"), face = that.find(c => c.kind === "face");
  if (pulse) {
    const v = pulse.values as PulseValues;
    if (pulse.quality === "poor") words.push("Morning check: couldn't be read.");
    else {
      figures.push({ label: "Pulse", value: v.pulse!, unit: "a minute" });
      if (pulse.quality === "good" && v.rmssd !== undefined) figures.push({ label: "Recovery measure", value: Math.round(v.rmssd), unit: "ms" });
      words.push(pulse.quality === "good" && v.rmssd !== undefined ? `Morning check: pulse ${v.pulse}, recovery measure ${Math.round(v.rmssd)}.` : `Morning check: pulse ${v.pulse}.`);
    }
  }
  if (alert) {
    const v = alert.values as AlertValues;
    if (alert.quality === "poor") words.push("Alertness test: didn't count.");
    else {
      figures.push({ label: "Alertness median", value: v.median_ms!, unit: "ms" }, { label: "Lapses", value: v.lapses!, unit: "" });
      words.push(`Alertness test: median ${v.median_ms} ms, ${v.lapses} ${v.lapses === 1 ? "lapse" : "lapses"}.`);
    }
  }
  if (eyes) {
    const v = eyes.values as EyesValues;
    if (eyes.quality === "poor") words.push("Eye check: couldn't be read.");
    else {
      figures.push({ label: "Blinks", value: v.blinks_per_min!, unit: "a minute" });
      if (v.median_ms !== undefined) figures.push({ label: "Blink length", value: v.median_ms, unit: "ms" });
      words.push(`Eye check: ${Math.round(v.blinks_per_min!)} blinks a minute.`);
    }
  }
  if (face) words.push(face.quality === "poor" ? "Face check: couldn't be read." : "Face check: taken.");
  if (sight) {
    const v = sight.values as SightValues;
    if (sight.quality === "poor") words.push("Vision test: didn't finish.");
    else {
      figures.push({ label: "Vision, right eye", value: v.right!.score, unit: "logMAR" }, { label: "Vision, left eye", value: v.left!.score, unit: "logMAR" });
      const line = (side: string, e: NonNullable<SightValues["right"]>) => e.passed > 0 ? `${side} eye line ${e.passed} of ${e.of}` : `${side} eye no line passed`;
      words.push(`Vision test: ${line("right", v.right!)}, ${line("left", v.left!)}.`);
    }
  }
  // Skin spot photos: each spot's last photo that day, its width as a figure (the session's own words, with the fixed
  // line when it has one, are among the lines).
  const spot = (c: BodyCheck) => (c.values as SkinValues).spot, skin: BodyCheck[] = [];
  for (const c of that) if (c.kind === "skin" && !skin.some(s => spot(s) === spot(c))) skin.push(c);
  if (skin.length) {
    for (const s of skin) figures.push({ label: getSpot(spot(s))?.name ?? "A spot", value: (s.values as SkinValues).width_mm, unit: "mm" });
    words.push(`Skin spot photos: ${skin.length} ${skin.length === 1 ? "spot" : "spots"}.`);
  }
  return { title: "Checks", figures, words: words.join(" "), lines: that.map(c => c.words) };
});
