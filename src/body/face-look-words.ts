// What the face check says about its one photo, read by Claude (face-look.ts): the signs it grades, the fixed words for
// each grade, the everyday reasons and what usually helps, and the lines about where the photo goes. Every sentence
// here is made in code from fixed words; the model only gives grades, how sure it is and where on the face, each from
// a fixed list. No imports, so the phone and the PC share them. Never a condition, never an age, never a word about
// how attractive anyone is, never that he is well or not.

/** The signs read from the photo, in the order they are weighed when two are graded the same. */
export const SIGNS = ["puffy_eyes", "dark_circles", "puffy_face", "red_eyes", "red_skin", "heavy_lids", "uneven", "dry_skin", "shiny_skin"] as const;
export type Sign = (typeof SIGNS)[number];
export const GRADES = ["none", "mild", "moderate", "strong"] as const;
export type Grade = (typeof GRADES)[number];
export const SURE = ["sure", "fairly_sure", "not_sure"] as const;
export type Sure = (typeof SURE)[number];
/** Where on the face, in his own left and right (the diary photo is shown as in a mirror: his right side on the right). */
export const AREAS = [
  "forehead", "nose", "cheeks", "left cheek", "right cheek", "chin", "around the mouth", "jaw", "whole face",
  "under-eyes", "under the left eye", "under the right eye", "eyelids", "left eyelid", "right eyelid",
  "eyes", "left eye", "right eye", "brows", "mouth",
] as const;
export type Area = (typeof AREAS)[number];
/** What spoils the photo for reading: the first three stop it; filtered stops the skin signs; covered is said. */
export const PHOTO_PROBLEMS = ["blurry", "too_dark", "not_a_face", "filtered", "covered"] as const;
export type PhotoProblem = (typeof PHOTO_PROBLEMS)[number];
/** Signs read from colour: left "not sure" when the light check failed. */
export const COLOUR_SIGNS: readonly Sign[] = ["dark_circles", "red_skin", "red_eyes"];
/** Signs a smoothed or filtered photo hides. */
export const SKIN_SIGNS: readonly Sign[] = ["dark_circles", "red_skin", "dry_skin", "shiny_skin"];

/** One sign as the three readings settled it, or why it couldn't be told this time. score: dark circles on the
 * published 0 to 9 scale (Gibson et al. 2021), the middle of the readings. */
export type SignSeen = { grade: Grade; sure: Sure; where: Area[]; score?: number } | { grade: null; why: "spread" | "few" | "hidden" | "photo" };
/** What Claude saw in one check's photo, kept with the check so the same photo is never asked about again. */
export type FaceLook = { at: string; model: string; readings: number; photo?: PhotoProblem; signs: Record<Sign, SignSeen> };
/** Why a good check has no reading of its photo (yet): being read now, to be read later (Claude couldn't be reached,
 * or the plan's limit), photo reading off, or no photo taken. */
export type LookWhy = "waiting" | "later" | "limit" | "off" | "no_photo";
/** The setting body.face_look: ask before the first check (the default), on, or off. */
export const LOOK_SETTINGS = ["ask", "on", "off"] as const;
export type LookSetting = (typeof LOOK_SETTINGS)[number];

/** The published dark circle descriptors, 0 to 9 (Gibson et al. 2021, https://pmc.ncbi.nlm.nih.gov/articles/PMC7898348/). */
export const DARK_SCALE = ["none", "barely perceptible", "slight", "mild", "mild to moderate, noticeable", "moderate, obvious", "moderate to pronounced", "pronounced, distinct", "pronounced, significant dark discoloration", "extensive, severe"] as const;
/** The 0 to 9 score as one of the four grades: 0 to 1 none, 2 to 3 mild, 4 to 5 moderate, 6 to 9 strong. */
export const darkGrade = (score: number): Grade => score <= 1 ? "none" : score <= 3 ? "mild" : score <= 5 ? "moderate" : "strong";
export const RANK: Record<Grade, number> = { none: 0, mild: 1, moderate: 2, strong: 3 };

/* ---------- where the photo goes ---------- */

/** Asked once on the phone before the first check while the setting is "ask". */
export const LOOK_QUESTION = "To tell you what it sees, Tavi sends this one photo to Claude each time. Skin and body photos never leave your PC.";
export const LOOK_YES = "OK";
export const LOOK_NO = "Keep it on my PC";
export const LOOK_CHANGE = "Change";
/** Under the face check, true in each setting ("ask" sends nothing until he says OK). */
export const FACE_KEPT_BY: Record<LookSetting, string> = {
  ask: "One still photo goes to your face diary on your PC and stays there.",
  off: "One still photo goes to your face diary on your PC and stays there.",
  on: "One still photo goes to your face diary on your PC, and once to Claude to say what it sees. It never goes to a bot or into a conversation.",
};
/** The face diary's line: on; off with none ever read; off with some read while it was on. */
export const DIARY_STAYS = {
  on: "The photos are kept on your PC. Each one goes once to Claude to be read, never to a bot.",
  never: "The photos stay on your PC. They are never sent to a bot.",
  some: "The photos are kept on your PC. Those taken while photo reading was on went once to Claude to be read; none goes to a bot.",
} as const;
export const diaryStays = (setting: LookSetting, anyRead: boolean) => setting === "on" ? DIARY_STAYS.on : anyRead ? DIARY_STAYS.some : DIARY_STAYS.never;

/* ---------- the result's words ---------- */

export const LOOKING = "Looking at your photo…";
export const LOOK_NOW = "Look at it now";
/** The phone lost the PC while the photo was being read (the PC carries on). */
export const LOOK_ON_CHECKS = "Saved. What your photo shows will be on the Checks page.";
export const LOOK_LATER: Record<"later" | "limit", string> = {
  later: "Saved. Claude couldn't be reached just now, so your photo will be looked at later.",
  limit: "Saved. Your Claude plan is at its limit, so your photo will be looked at once it resets.",
};
export const LOOK_OFF = "Photo reading is off, so this is the measured part only.";
export const NO_PHOTO = "No photo was taken this time, so this is the measured part only.";
export const NOTHING_STANDS_OUT = "Nothing stands out: no puffiness or redness to speak of.";
/** Not one sign could be told (the readings disagreed on all of them, or too few came back right). */
export const LOOK_FAILED = "Couldn't make out the photo this time. Take it again in good light, looking at the lens.";
export const PHOTO_WORDS: Record<PhotoProblem, string> = {
  blurry: "The photo was too blurry to read. Hold the phone still and take it again.",
  too_dark: "The photo was too dark to read. Face a window or a lamp and take it again.",
  not_a_face: "No face could be made out in the photo. Take it again, looking at the lens.",
  filtered: "The photo looked smoothed, so skin couldn't be judged. Turn off any portrait mode or filter.",
  covered: "Part of your face was covered, so some of it couldn't be seen.",
};
/** Said once on the first checks when puffiness stands out. */
export const SHAPE_CAVEAT = "This early on, it can't tell whether some of that puffiness is just the shape of your face. Your next few checks will show.";
/** The one line for one side of the face suddenly changing (face.ts says when: the photo and the measured figures both). */
export const CALL_000 = "If one side of your face has suddenly changed, or your speech or an arm feels wrong, call 000 now.";
export const LOOK_LIMITS = "What it sees is graded on a fixed scale from your first check. Colour depends on the light; the face pulse is experimental.";

/** Common everyday reasons and what usually helps, one line a sign, said for the sign that stands out most. */
export const REASONS: Record<Sign, string> = {
  puffy_eyes: "Short sleep, salt or alcohol the night before, allergies, crying and lying flat all do this; a cool compress, water and a higher pillow usually help.",
  dark_circles: "Short sleep, rubbing your eyes, allergies and sun all darken under-eyes; sleep, sunscreen and not rubbing usually help, though some darkness is just your skin.",
  puffy_face: "Salt, alcohol, short sleep and lying flat all puff a face up, mostly in the morning; water, moving about and a few hours usually settle it.",
  red_eyes: "Short sleep, dust, wind, sun, long screen time and rubbing all redden the whites; rest, sunglasses outside and lubricating eye drops usually help.",
  red_skin: "Sun, wind, heat, a hot shower, alcohol and rubbing all redden skin; shade, sunscreen, cool water and a gentle wash usually help.",
  heavy_lids: "Short sleep, a long day or alcohol the night before all make eyelids heavy; sleep and a break from screens usually help.",
  uneven: "Sleeping on one side, the light or a tilt of the head can make one side look different; a level photo in even light shows it truly.",
  dry_skin: "Wind, sun, air-con, hot showers and harsh soap all dry skin out; a moisturiser, a gentle wash and cooler showers usually help.",
  shiny_skin: "Heat, sweat and the skin's own oil cause shine; a gentle wash and blotting usually help.",
};
/** Each sign's name, for "couldn't tell" and for a bot. */
export const SIGN_NAMES: Record<Sign, string> = {
  puffy_eyes: "under-eye puffiness", dark_circles: "dark circles", puffy_face: "puffiness of the face", red_eyes: "redness of the whites",
  red_skin: "redness of the skin", heavy_lids: "heavy eyelids", uneven: "left-right evenness", dry_skin: "dryness", shiny_skin: "shine",
};
/** What each grade looks like, mild, moderate and strong. */
const SAYS: Record<Sign, [string, string, string]> = {
  puffy_eyes: ["a little puffy", "puffy", "very puffy"],
  dark_circles: ["a bit dark", "dark", "very dark"],
  puffy_face: ["a little puffy", "puffy", "very puffy"],
  red_eyes: ["a little red", "red", "very red"],
  red_skin: ["slightly red", "red", "very red"],
  heavy_lids: ["a little heavy", "heavy", "very heavy"],
  uneven: ["a little uneven left to right", "uneven left to right", "clearly uneven left to right"],
  dry_skin: ["a little dry", "dry", "very dry"],
  shiny_skin: ["a little shiny", "shiny", "very shiny"],
};
/** Changes since the last check: less, more. */
const CHANGES: Record<Sign, [string, string]> = {
  puffy_eyes: ["under-eyes less puffy", "under-eyes puffier"], dark_circles: ["under-eyes less dark", "under-eyes darker"],
  puffy_face: ["face less puffy", "face puffier"], red_eyes: ["whites less red", "whites redder"], red_skin: ["skin less red", "skin redder"],
  heavy_lids: ["eyelids less heavy", "eyelids heavier"], uneven: ["sides more even", "sides less even"], dry_skin: ["skin less dry", "skin drier"],
  shiny_skin: ["less shine", "more shine"],
};
export const SAME_AS_LAST = "About the same as your last check.";

const list = (parts: string[]) => parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
type Graded = Extract<SignSeen, { grade: Grade }>;
const graded = (s: SignSeen | undefined): s is Graded => !!s && s.grade !== null;
/** Stands out: mild or more, unless only mild and not sure. */
export const standsOut = (s: SignSeen | undefined): s is Graded => graded(s) && RANK[s.grade] >= 1 && !(s.grade === "mild" && s.sure === "not_sure");
const label = (s: Graded) => {
  const parts = [s.grade === "moderate" || s.grade === "strong" ? s.grade : "", s.sure === "not_sure" ? "not sure" : ""].filter(Boolean);
  return parts.length ? ` (${parts.join(", ")})` : "";
};
const says = (sign: Sign, s: Graded) => `${SAYS[sign][RANK[s.grade] - 1]}${label(s)}`;
/** Only one side named: on the left or on the right. */
function side(where: readonly Area[]) {
  const left = where.some(a => a.includes("left")), right = where.some(a => a.includes("right"));
  const both = where.some(a => ["under-eyes", "eyelids", "eyes", "cheeks", "brows"].includes(a));
  return left && !right && !both ? ", on the left" : right && !left && !both ? ", on the right" : "";
}
const PLACES: Partial<Record<Area, string>> = { forehead: "forehead", nose: "nose", cheeks: "cheeks", "left cheek": "left cheek", "right cheek": "right cheek", chin: "chin", jaw: "jaw" };
/** The skin signs' sentence: where it is, as the subject, or "your skin" with a place after. */
function skinSentence(sign: Sign, s: Graded) {
  let where = [...s.where];
  if (where.includes("left cheek") && where.includes("right cheek")) where = [...where.filter(a => a !== "left cheek" && a !== "right cheek"), "cheeks"];
  if (where.includes("cheeks")) where = where.filter(a => a !== "left cheek" && a !== "right cheek");
  const nouns = where.map(a => PLACES[a]).filter((x): x is string => !!x), mouth = where.includes("around the mouth");
  if (!nouns.length || where.includes("whole face")) return `Your skin looks ${says(sign, s)}${mouth && !where.includes("whole face") ? " around your mouth" : ""}.`;
  const plural = nouns.length > 1 || nouns[0] === "cheeks";
  return `Your ${list(nouns)} ${plural ? "look" : "looks"} ${says(sign, s)}${mouth ? ", and around your mouth" : ""}.`;
}
const FEATURES: Partial<Record<Area, string>> = { eyes: "eyes", "left eye": "eyes", "right eye": "eyes", eyelids: "eyes", "left eyelid": "eyes", "right eyelid": "eyes", brows: "brows", mouth: "mouth", "around the mouth": "mouth", cheeks: "cheeks", "left cheek": "cheeks", "right cheek": "cheeks", jaw: "jaw", chin: "jaw" };
function sentence(sign: Sign, s: Graded, other?: Graded): string {
  switch (sign) {
    case "puffy_eyes": case "dark_circles": {
      // Under-eye puffiness and dark circles are one sentence when both stand out.
      const parts = [says(sign, s), ...(other ? [says(sign === "puffy_eyes" ? "dark_circles" : "puffy_eyes", other)] : [])];
      return `Your under-eyes look ${parts.join(" and ")}${side([...s.where, ...(other?.where ?? [])])}.`;
    }
    case "puffy_face": return `Your face looks ${says(sign, s)}.`;
    case "red_eyes": return `The whites of your eyes look ${says(sign, s)}${side(s.where)}.`;
    case "heavy_lids": return `Your eyelids look ${says(sign, s)}${side(s.where)}.`;
    case "uneven": {
      const at = [...new Set(s.where.map(a => FEATURES[a]).filter((x): x is string => !!x))];
      return `Your face looks ${says(sign, s)}${at.length ? `, at the ${list(at)}` : ""}.`;
    }
    default: return skinSentence(sign, s);
  }
}

export type LeadInput = {
  look?: FaceLook | null; why?: LookWhy;
  /** The most recent earlier check's reading, when there is one. */
  previous?: FaceLook | null;
  /** Fewer than 7 days of checks with a reading before this one. */
  firstChecks?: boolean;
  /** One side of the face suddenly changed (face.ts decides, from the photo and the measured figures together). */
  call000?: boolean;
};
/** The order the signs stand out in: strongest first, then the list's own order. */
export function ranked(look: FaceLook): Sign[] {
  return SIGNS.filter(k => standsOut(look.signs[k])).sort((a, b) => RANK[(look.signs[b] as Graded).grade] - RANK[(look.signs[a] as Graded).grade] || SIGNS.indexOf(a) - SIGNS.indexOf(b));
}
/** Up to three of the signs that stand out, as sentences (the under-eyes' two signs make one). */
export function signSentences(look: FaceLook): { sentences: string[]; top: Sign | null; rest: Sign[] } {
  const order = ranked(look), sentences: string[] = [], used = new Set<Sign>();
  for (const k of order) {
    if (used.has(k) || sentences.length >= 3) continue;
    used.add(k);
    const pair = k === "puffy_eyes" ? "dark_circles" : k === "dark_circles" ? "puffy_eyes" : null;
    const other = pair && order.includes(pair) ? look.signs[pair] as Graded : undefined;
    if (pair && other) used.add(pair);
    sentences.push(sentence(k, look.signs[k] as Graded, other));
  }
  return { sentences, top: order[0] ?? null, rest: order.filter(k => !used.has(k)) };
}
/** What changed since the last check's reading: a step or more on a sign both read (two steps when either was not sure). */
export function changeLine(now: FaceLook, before: FaceLook): string | null {
  const steps = SIGNS.flatMap(k => {
    const a = before.signs[k], b = now.signs[k];
    if (!graded(a) || !graded(b)) return [];
    const d = RANK[b.grade] - RANK[a.grade], least = a.sure === "not_sure" || b.sure === "not_sure" ? 2 : 1;
    return Math.abs(d) >= least ? [{ k, d }] : [];
  }).sort((x, y) => Math.abs(y.d) - Math.abs(x.d) || SIGNS.indexOf(x.k) - SIGNS.indexOf(y.k)).slice(0, 3);
  const both = SIGNS.filter(k => graded(before.signs[k]) && graded(now.signs[k])).length;
  if (!steps.length) return both >= 3 ? SAME_AS_LAST : null;
  return `Since your last check: ${list(steps.map(s => CHANGES[s.k][s.d > 0 ? 1 : 0]))}.`;
}
/** The signs that couldn't be told this time (not those a spoilt photo already explains). */
export const cantTell = (look: FaceLook) => SIGNS.filter(k => { const s = look.signs[k]; return s.grade === null && (s.why === "spread" || s.why === "few"); });

/** The face check's lead words: what the photo shows, first. */
export function lookSentence(o: LeadInput): string {
  const parts: string[] = [];
  if (o.call000) parts.push(CALL_000);
  const look = o.look;
  if (!look) {
    parts.push(o.why === "off" ? LOOK_OFF : o.why === "no_photo" ? NO_PHOTO : o.why === "later" || o.why === "limit" ? LOOK_LATER[o.why] : LOOKING);
    return parts.join(" ");
  }
  if (look.photo === "blurry" || look.photo === "too_dark" || look.photo === "not_a_face") { parts.push(PHOTO_WORDS[look.photo]); return parts.join(" "); }
  if (SIGNS.every(k => look.signs[k].grade === null)) { parts.push(LOOK_FAILED); return parts.join(" "); }
  const { sentences, top } = signSentences(look);
  if (sentences.length) parts.push(...sentences, REASONS[top!]); else parts.push(NOTHING_STANDS_OUT);
  if (o.firstChecks && (standsOut(look.signs.puffy_eyes) || standsOut(look.signs.puffy_face))) parts.push(SHAPE_CAVEAT);
  if (look.photo === "filtered" || look.photo === "covered") parts.push(PHOTO_WORDS[look.photo]);
  const unsure = cantTell(look);
  if (unsure.length) parts.push(`Couldn't tell this time: ${list(unsure.map(k => SIGN_NAMES[k]))}.`);
  if (o.previous) { const changed = changeLine(look, o.previous); if (changed) parts.push(changed); }
  return parts.join(" ");
}
/** The lead in two, for the phone: what stands out (said large), then the reasons, notes and changes (a size smaller),
 * cut where the first of those fixed lines begins. */
export function splitLead(words: string): [string, string] {
  const marks = [...Object.values(REASONS), SHAPE_CAVEAT, PHOTO_WORDS.filtered, PHOTO_WORDS.covered, "Couldn't tell this time:", "Since your last check:", SAME_AS_LAST];
  const at = Math.min(...marks.map(m => words.indexOf(m)).filter(i => i > 0));
  return Number.isFinite(at) ? [words.slice(0, at).trim(), words.slice(at)] : [words, ""];
}
/** Signs that stood out beyond the three said up top, for the smaller part below. */
export const alsoLine = (look: FaceLook) => {
  const { rest } = signSentences(look);
  return rest.length ? `Also a little: ${list(rest.map(k => SIGN_NAMES[k]))}.` : null;
};
/** For a bot: each sign as "moderate, sure", or why it wasn't told. */
export function lookForBot(look: FaceLook) {
  const out: Record<string, string | number> = {};
  for (const k of SIGNS) {
    const s = look.signs[k], name = `seen_${SIGN_NAMES[k].replace(/[^a-z]+/g, "_").replace(/^_|_$/g, "")}`;
    out[name] = s.grade === null ? `couldn't tell (${s.why === "spread" ? "the readings disagreed" : s.why === "hidden" ? "couldn't be seen" : s.why === "photo" ? "the photo" : "too few readings"})` : `${s.grade}, ${s.sure.replace("_", " ")}${s.where.length ? `, ${s.where.join(" and ")}` : ""}`;
    if (k === "dark_circles" && s.grade !== null && s.score !== undefined) out.seen_dark_circles_score_0_to_9 = s.score;
  }
  if (look.photo) out.photo_note = look.photo.replace("_", " ");
  return out;
}
/** Words the photo reading must never use, beyond the face check's own list: no condition named, nothing about looks. */
export const LOOK_NEVER = [/\brosacea\b/i, /\beczema\b/i, /\bacne\b/i, /\bdermatitis\b/i, /\ballerg(y|ic) reaction\b/i, /\bconjunctivitis\b/i, /\boedema\b/i, /\bedema\b/i, /\bthyroid\b/i, /\bkidney\b/i, /\bliver\b/i, /\bhealthy\b/i, /\bunhealthy\b/i, /\bpretty\b/i, /\bhandsome\b/i];
