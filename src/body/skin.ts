// The skin spot diary's fixed words and rules, made here in code and never by a model, in one place so they are easy to
// review. It never judges a spot. It says how wide the spot is, against the last photo of the same spot; when the spot
// has grown by more than photo measuring could explain, or he answered yes to one of the questions, it adds the one
// fixed line about seeing a GP or a skin clinic. Nothing here knows any figure for other people's skin. No imports:
// the phone's pages use these words too.

/** What he can put beside a spot: Australian coins, by their size across in mm, or something else he measures. */
export const COINS = {
  "5c": { name: "5 cent coin", mm: 19.41 },
  "10c": { name: "10 cent coin", mm: 23.6 },
  "20c": { name: "20 cent coin", mm: 28.65 },
  "$1": { name: "$1 coin", mm: 25 },
  "$2": { name: "$2 coin", mm: 20.5 },
} as const;
export type CoinKind = keyof typeof COINS;
export const SCALE_KINDS = ["5c", "10c", "20c", "$1", "$2", "other"] as const;
export type ScaleKind = (typeof SCALE_KINDS)[number];
export type Scale = { kind: ScaleKind; mm: number };
export const DEFAULT_SCALE: Scale = { kind: "10c", mm: COINS["10c"].mm };
export const scaleName = (s: Scale) => s.kind === "other" ? `something ${s.mm} mm across` : COINS[s.kind].name;

/** Where on him a spot is: a short fixed list, and a side. */
export const AREAS = ["head", "face", "neck", "shoulder", "chest", "belly", "back", "upper arm", "forearm", "hand", "hip", "thigh", "lower leg", "foot", "other"] as const;
export type Area = (typeof AREAS)[number];
export const SIDES = ["left", "right", "middle", ""] as const;
export type Side = (typeof SIDES)[number];
/** "Forearm, left": the area and side as a short line under the name he gave. */
export const placeWords = (area: string, side: string) => `${area.charAt(0).toUpperCase()}${area.slice(1)}${side ? `, ${side}` : ""}`;

/** The three questions, yes or no, each optional. */
export const QUESTIONS = [
  { key: "changed", text: "Has it changed since last time?" },
  { key: "itch_bleed", text: "Does it itch or bleed?" },
  { key: "raised", text: "Is it raised or firm?" },
] as const;
export type Answers = { changed?: boolean; itch_bleed?: boolean; raised?: boolean };

export const CHANGE_LINE = "A spot that changes is a reason to see your GP or a skin clinic soon. Show them these photos.";
export const FIRST_PHOTO = "First photo saved. Take the next one in a month.";
export const DUE = "Photos due";
export const NO_PHOTO = "No photo yet";
export const SKIN_NAME = "Skin spot photos";
export const SKIN_WHAT = "A photo a month of each spot you keep an eye on, with a coin beside it. Sizes in mm, side by side over time.";
export const NEVER_JUDGES = "It measures each spot and keeps the photos. It never says what a spot is: any change, or any spot that worries you, is for your GP or a skin clinic.";
export const STAY_HERE = "The photos stay on your PC. They are never sent to a bot or anywhere else.";
export const PHOTOS_ON_THE_PHONE = "Photos are taken on the phone: open Health there, then Checks.";
export const SAME_SCALE = "Each photo is shown at the same scale, so sizes compare truly.";
// The steps on the phone, one short line each.
export const STEP_SPOT = "Choose the spot, or add a new one.";
export const STEP_SCALE = "What will you put beside the spot?";
export const PHOTO_STEPS = "Hold the phone flat over the spot, about a hand's width away. Coin beside the spot, touching the skin, not covering it.";
export const STEP_COIN = "Tap the middle of the coin.";
export const STEP_COIN_FIX = "Drag the dots if the circle is off the coin's edge.";
export const STEP_SPOT_TAP = "Tap the middle of the spot.";
export const STEP_DRAW = "Trace the spot's edge with your finger.";
export const STEP_QUESTIONS = "Three quick questions. Answer any you like.";
export const TILTED = "The phone was tilted. Hold it flat for a truer size.";
export const COIN_EDGE = "Couldn't find the coin's edge. Tap the middle of the coin again, or drag the dots to its edge.";
export const SPOT_EDGE = "Couldn't find the spot's edge. Tap the middle of the spot again, or draw it yourself.";

/** A change counts only past what photo measuring could explain: more than the larger of 0.5 mm and a tenth of the earlier width. */
export const CHANGE_MM = 0.5, CHANGE_SHARE = 0.1;
const tenth = (n: number) => Math.round(n * 10) / 10;
export function change(now: number, before: number): "wider" | "narrower" | "same" {
  const margin = Math.max(CHANGE_MM, CHANGE_SHARE * before), diff = tenth(now - before);
  return diff > margin ? "wider" : diff < -margin ? "narrower" : "same";
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** When the earlier photo was: "in March", "in March 2025" from another year, or "on 3 December" in the same month. */
export function whenWords(earlierDay: string, day: string) {
  const [y, m, d] = earlierDay.split("-").map(Number), [ty, tm] = day.split("-").map(Number);
  if (y === ty && m === tm) return `on ${d} ${MONTHS[m - 1]}`;
  return y === ty ? `in ${MONTHS[m - 1]}` : `in ${MONTHS[m - 1]} ${y}`;
}
const mm = (n: number) => `${n.toFixed(1)} mm`;
/**
 * A photo session's words: "6.1 mm across. 5.4 mm in March: 0.7 mm wider." against the last photo of the same spot
 * (or "First photo saved…"), and the fixed line when it grew past the margin or he answered yes to a question.
 */
export function sessionWords(o: { width: number; day: string; earlier?: { width: number; day: string } | null; answers?: Answers }) {
  const parts = [`${mm(o.width)} across.`];
  let grew = false;
  if (!o.earlier) parts.push(FIRST_PHOTO);
  else {
    const c = change(o.width, o.earlier.width), then = `${mm(o.earlier.width)} ${whenWords(o.earlier.day, o.day)}`;
    parts.push(c === "same" ? `${then}: about the same.` : `${then}: ${mm(Math.abs(tenth(o.width - o.earlier.width)))} ${c}.`);
    grew = c === "wider";
  }
  if (grew || anyYes(o.answers)) parts.push(CHANGE_LINE);
  return parts.join(" ");
}
export const anyYes = (a?: Answers) => !!a && (a.changed === true || a.itch_bleed === true || a.raised === true);

/** Photos are due on a spot whose last photo is more than 30 days old, by his local days. */
export const DUE_DAYS = 30;
const dayNumber = (ymd: string) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) / 86_400_000;
export const isDue = (lastDay: string | null, today: string) => lastDay === null || dayNumber(today) - dayNumber(lastDay) > DUE_DAYS;

/** The photos: the longest side at most 2000 px, as taken; a square thumbnail 480 px, 30 mm of skin across or three spot widths. */
export const PHOTO_PX = 2000, THUMB_PX = 480, THUMB_FIELD_MM = 30;
export const thumbField = (width_mm: number) => Math.max(THUMB_FIELD_MM, Math.ceil(3 * width_mm / 10) * 10);

/** Words a skin sentence must never use, checked by the tests over every sentence above. */
export const SKIN_NEVER = [/\bfine\b/i, /\bhealthy\b/i, /benign/i, /harmless/i, /nothing to worry/i, /\bnormal\b/i, /\blooks?\b/i, /cancer/i, /melanoma/i, /malignan/i, /\brisk\b/i, /diagnos/i, /\btreat/i, /\bsafe\b/i, /detect/i];
