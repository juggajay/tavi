// Every sentence the face check's measured part says, and the few fixed sizes the phone and the PC share (the light
// check's limits and the diary photo's template). Kept apart from face.ts so the phone's page can load them without zod
// or the working-out. They are fixed words made in code, never by a model. The measured figures compare him only with
// his own earlier checks; what the photo shows is said first, in face-look-words.ts. Never a diagnosis, never a
// condition, never an age or a word about how attractive anyone is.
import { building } from "./words.js";
import { FACE_KEPT_BY, LOOK_LIMITS, type LookSetting } from "./face-look-words.js";

export const FACE_NAME = "Face check";
export const FACE_SECONDS = 30;
export const FACE_WHAT = "A still, relaxed face to the front camera, the same way each time. 30 seconds.";
export const FACE_STEPS = "Hold the phone straight out at eye level. Face the light, keep your face still and relaxed, and look at the lens. 30 seconds.";
/** Where the photo goes, true in each setting of body.face_look (face-look-words.ts): FACE_KEPT while nothing is sent. */
export const FACE_KEPT = FACE_KEPT_BY.ask;
export const faceKept = (setting: LookSetting) => FACE_KEPT_BY[setting];
/** What the result rests on: with photo reading on, a fixed scale from the first check; off, his own earlier checks. */
export const FACE_LIMITS = LOOK_LIMITS;
export const FACE_LIMITS_OFF = "The measured figures are compared with your own earlier checks. Colour depends on the light; the face pulse is experimental.";
export const faceLimits = (setting: LookSetting) => setting === "on" ? FACE_LIMITS : FACE_LIMITS_OFF;
export const FACE_ON_THE_PHONE = "Face checks are taken on the phone: open Health there, then Checks.";

/** The light check before recording: the face's brightness (0 to 255) under which it is too dim, the share one side of
 * the face may be darker than the other, how much brighter the background may be than the face, and how far the
 * picture's mean colour may be from grey (a*, b*). The PC leaves colour out past the same limits. */
export const FACE_LIGHT = { dim: 70, uneven: 0.25, backlight: 1.6, colour: 25 } as const;
/** The diary photo: every one the same size, with the eyes at the same place and scale (shares of its width and
 * height), shown as in a mirror (his right eye on the right). 720 x 900 since the photo is read for puffiness (the
 * first ones were 360 x 450, the same shares, and still show in the diary). */
export const FACE_STILL = { w: 720, h: 900, eyeY: 0.4, eyeX: [0.35, 0.65] } as const;

/** Guidance before and during recording, one short line at a time. */
export const FACE_GUIDE = {
  none: "Bring your face into the outline",
  far: "Come closer",
  near: "Move back a little",
  turned: "Look straight at the lens",
  tilted: "Keep your head level",
  still: "Hold still",
  relax: "Relax your face and keep your mouth still",
  back: "Look back at the lens",
} as const;
/** What to change about the light, said plainly. dim and backlight hold the start until fixed; uneven and coloured
 * give a few seconds to fix, then it goes ahead without reading colour. */
export const FACE_LIGHT_WORDS: Record<"dim" | "backlight" | "uneven" | "coloured", string> = {
  dim: "Too dim. Face a window or a lamp.",
  backlight: "There's a bright light behind you. Turn so the light is in front of you.",
  uneven: "One side of your face is in shadow. Turn so the light falls on both sides.",
  coloured: "The light is coloured. Daylight or a white lamp is best.",
};
export const COLOUR_SKIPPED = "Going ahead: colour won't be read in this light.";

export const POOR_FACE = "Couldn't get a good look. Face the light, keep still and try again.";
export const POOR_FACE_WHY: Record<string, string> = {
  few_frames: "The camera ran too slowly.",
  unsteady: "The camera's frames came unevenly.",
  too_dark: "It was too dark.",
  face_lost: "Your face was out of view for too long.",
  too_small: "Your face was too far away. Hold the phone a little closer.",
  too_close: "Your face was too close. Hold the phone a little further away.",
  turned: "Your head was turned or tilted for too long. Keep it level and look at the lens.",
  talking: "Your mouth was moving for much of it. Keep your face still and relaxed.",
  smiling: "You were smiling for much of it. Keep a relaxed face.",
  few_usable: "Too little of it was still and relaxed.",
};
export const poorFace = (why?: string) => [POOR_FACE, why ? POOR_FACE_WHY[why] : undefined].filter(Boolean).join(" ");

export const SAVED = "Saved to your face diary.";
export const NORMAL_SET = "Your normal is set. The next check is compared with it.";
export const NO_FACE_PULSE = "Couldn't read a pulse from the face this time.";
export const SYMMETRY_NOT_READ = "Left-right differences weren't read: your head wasn't level for long enough.";
export const COLOUR_NOT_READ: Record<string, string> = {
  dim: "Colour wasn't read this time: the light was too dim.",
  coloured: "Colour wasn't read this time: the light was coloured.",
  uneven: "Colour wasn't read this time: the light was uneven.",
  backlight: "Colour wasn't read this time: the light was behind you.",
  few: "Colour wasn't read this time: too little skin showed.",
  none: "Colour wasn't read this time.",
};

/** One figure against his usual: null while his normal for it is building (or it wasn't read). */
export type Compare = "higher" | "lower" | "usual" | null;
export type FaceWords = {
  saved: boolean; days: number; needed: number; ready: boolean;
  brow: Compare; mouth: Compare; eyes: Compare;
  /** null: not read (his head wasn't level for long enough). */
  symmetry: { eye: Compare; brow: Compare; mouth: Compare } | null;
  /** why: not read, and why; otherwise each against his usual. */
  colour: { why: string } | { redness: Compare; evenness: Compare };
  /** null: no pulse could be read from the face. finger: his fingertip pulse within 15 minutes (minutes: face minus finger). */
  pulse: { bpm: number; compare: Compare; finger?: { bpm: number; minutes: number } } | null;
};
const RESTING = { brow: "Brow tension", mouth: "Jaw and mouth tension" } as const;
const SIDES = { eye: "eye opening", brow: "brow height", mouth: "mouth corners" } as const;
const list = (parts: string[]) => parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
const minutes = (n: number) => `${n} ${n === 1 ? "minute" : "minutes"}`;

/** The measured part of a good check, said smaller below what the photo shows: nothing is compared until his normal
 * is ready (7 days in the last 28), and where his normal stands comes last. */
export function faceSentence(o: FaceWords): string {
  const parts: string[] = [];
  if (o.ready) {
    // Resting expression: one line when all three are about his usual, else the ones that are not.
    const resting = [o.brow, o.mouth, o.eyes];
    if (resting.every(c => c === "usual" || c === null)) parts.push("Resting expression about your usual.");
    else {
      for (const key of ["brow", "mouth"] as const) if (o[key] === "higher" || o[key] === "lower") parts.push(`${RESTING[key]} ${o[key]} than your usual.`);
      if (o.eyes === "higher" || o.eyes === "lower") parts.push(`Eyes ${o.eyes === "higher" ? "more" : "less"} open at rest than your usual.`);
    }
    if (!o.symmetry) parts.push(SYMMETRY_NOT_READ);
    else {
      const changed = (["eye", "brow", "mouth"] as const).filter(k => o.symmetry![k] === "higher" || o.symmetry![k] === "lower").map(k => SIDES[k]);
      parts.push(changed.length ? `Left-right difference changed from your usual: ${list(changed)}.` : "Left-right differences about your usual.");
    }
  }
  if ("why" in o.colour) parts.push(COLOUR_NOT_READ[o.colour.why] ?? COLOUR_NOT_READ.none);
  else if (o.ready) {
    const c = o.colour, said: string[] = [];
    if (c.redness === "higher") said.push("redder than your usual"); else if (c.redness === "lower") said.push("less red than your usual");
    if (c.evenness === "higher") said.push("less even than your usual"); else if (c.evenness === "lower") said.push("more even than your usual");
    parts.push(said.length ? `Colour (low confidence, it depends on the light): ${list(said)}.` : "Colour about your usual (low confidence, it depends on the light).");
  }
  if (!o.pulse) parts.push(NO_FACE_PULSE);
  else {
    const p = o.pulse, against = p.compare === "usual" ? ", about your usual" : p.compare ? `, ${p.compare} than your usual` : "";
    const finger = p.finger ? ` Your fingertip pulse ${p.finger.minutes === 0 ? "at the same time" : `${minutes(Math.abs(p.finger.minutes))} ${p.finger.minutes > 0 ? "earlier" : "later"}`} read ${p.finger.bpm}.` : "";
    parts.push(`Face pulse ${p.bpm} a minute (experimental)${against}.${finger}`);
  }
  if (!o.ready) parts.push(o.days >= o.needed ? NORMAL_SET : building(o.days, o.needed, "days"));
  if (o.saved) parts.push(SAVED);
  return parts.join(" ");
}

/** For the Checks page and the bots: where his face check normal stands. */
export const faceNormalLine = (n: { ready: boolean; days: number; needed: number }) =>
  n.ready ? `Your normal: ${n.days} ${n.days === 1 ? "day" : "days"} in the last 28.` : building(n.days, n.needed, "days");

/** Words the face check must never use, over and above the body checks' own list (words.ts NEVER): no age, no
 * tiredness verdict, nothing about how he looks, no condition. */
export const FACE_NEVER = [/\bage\b/i, /\byears? old\b/i, /tired/i, /fatigue/i, /attractive/i, /beaut/i, /ugly/i, /\blook(s|ing)? (better|worse|older|younger|good|bad|great|well)\b/i, /young/i, /\bold\b/i, /stroke/i, /palsy/i, /droop/i, /disease/i, /\bsigns? of\b/i, /stress(ed)?\b/i, /\bsick\b/i, /\bill\b/i];
