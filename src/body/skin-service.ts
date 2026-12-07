// The skin spot diary on the PC: his spots, saving a photo session the phone measured (the mm worked out again here
// from the pixels and the scale, the photo and thumbnail kept as files), its words, the Checks page's part, a spot's
// own page, and what a bot may read: figures, dates and the fixed words, never a photo or an outline.
import { pictureKind } from "../gateway/picture-kind.js";
import { newId } from "../store/db.js";
import { getSetting, setSetting } from "../store/proactive.js";
import { localDay, zone } from "../time.js";
import { flatness, spotFigures } from "./skin-figures.js";
import { COINS, DEFAULT_SCALE, anyYes, isDue, placeWords, sessionWords, PHOTO_PX, SCALE_KINDS, type Scale } from "./skin.js";
import { SKIN_INPUT, SPOT_CHANGE, SPOT_INPUT, type SkinScreen, type SkinValues, type Spot, type SpotPage, type SpotSummary } from "./skin-shape.js";
import { addSpot, changeSpot, getSpot, listSpots, photoName, removePhotos, removeSpotRow, spotSessions, writePhotos } from "./skin-store.js";
import { deleteCheck, getCheck, rewriteCheck, saveCheck } from "./store.js";
import type { BodyCheck } from "./shape.js";

const SCALE_SETTING = "body.skin_scale";
const fail = (words: string): never => { throw new Error(words); };

/** The scale he used last time, kept with his settings on the PC (10 cent coin until he has used one). */
export function lastScale(): Scale {
  try {
    const s = JSON.parse(getSetting(SCALE_SETTING) || "null") as Scale | null;
    if (s && SCALE_KINDS.includes(s.kind) && Number.isFinite(s.mm) && s.mm >= 3 && s.mm <= 100) return s.kind === "other" ? s : { kind: s.kind, mm: COINS[s.kind].mm };
  } catch { /* the default */ }
  return DEFAULT_SCALE;
}

/** A JPEG's width and height from its frame header; null when it is not a JPEG that says. */
export function jpegSize(b: Buffer): { w: number; h: number } | null {
  if (pictureKind(b.subarray(0, 16)) !== "jpg") return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

const last = (sessions: BodyCheck[]) => sessions[sessions.length - 1] ?? null;
function summary(spot: Spot, today: string): SpotSummary {
  const sessions = spotSessions(spot.id), newest = last(sessions), v = newest?.values as SkinValues | undefined;
  return {
    ...spot, sessions: sessions.length, due: !spot.archived_at && isDue(newest?.local_day ?? null, today),
    last: newest && v ? { id: newest.id, taken_at: newest.taken_at, local_day: newest.local_day, width_mm: v.width_mm, across_mm: v.across_mm, words: newest.words } : null,
  };
}
/** The Checks page's part: his spots (put-away ones apart), each with its last photo's figures and whether photos are due. */
export function skinScreen(now = new Date()): SkinScreen {
  const today = localDay(now), all = listSpots().map(s => summary(s, today));
  return { spots: all.filter(s => !s.archived_at), archived: all.filter(s => s.archived_at), scale: lastScale() };
}
const spotOrFail = (id: string) => getSpot(id) ?? fail("That spot is no longer here.");
export function spotPage(id: string, now = new Date()): SpotPage {
  const spot = spotOrFail(id);
  return { spot: summary(spot, localDay(now)), sessions: spotSessions(spot.id), zone: zone() };
}
export function newSpot(input: unknown, now = new Date()) {
  const parsed = SPOT_INPUT.safeParse(input);
  if (!parsed.success) fail(parsed.error.issues[0]?.message.startsWith("Give") ? parsed.error.issues[0].message : "Give the spot a name and choose where it is.");
  return summary(addSpot(parsed.data!, now), localDay(now));
}
/** Rename, move, note or put away (archived true) or bring back (false) a spot. */
export function updateSpot(id: string, input: unknown, now = new Date()) {
  spotOrFail(id);
  const parsed = SPOT_CHANGE.safeParse(input);
  if (!parsed.success) fail("That change to the spot could not be read.");
  const { archived, ...rest } = parsed.data!;
  const changed = changeSpot(id, { ...rest, ...(archived === undefined ? {} : { archived_at: archived ? now.toISOString() : null }) })!;
  return summary(changed, localDay(now));
}
/** A spot gone for good, with every photo session of it and their files. */
export function deleteSpot(id: string) {
  spotOrFail(id);
  const sessions = spotSessions(id);
  for (const s of sessions) deleteCheck(s.id);
  removeSpotRow(id);
  return { deleted: id, photos: sessions.length };
}

/** The words of every session of a spot again, each against the one before (after one is deleted or worked out again). */
export function rewordSpot(spot: string) {
  let before: BodyCheck | null = null;
  for (const s of spotSessions(spot)) {
    const v = s.values as SkinValues, b = before?.values as SkinValues | undefined;
    const words = sessionWords({ width: v.width_mm, day: s.local_day, earlier: before && b ? { width: b.width_mm, day: before.local_day } : null, answers: v.answers });
    if (words !== s.words) rewriteCheck({ ...s, words });
    before = s;
  }
}
/** A skin session deleted: its row and files, and the next session's words no longer compare with it. */
export function removeSkinSession(id: string) {
  const c = getCheck(id);
  if (!c || c.kind !== "skin" || !deleteCheck(id)) fail("That photo is no longer here.");
  rewordSpot((c!.values as SkinValues).spot);
  return { deleted: id };
}

const decode = (b64: string) => Buffer.from(b64, "base64");
/**
 * Save a photo session the phone measured. The PC checks the photo and thumbnail are JPEGs of the sizes said, takes
 * the coin's size from its own table, works the mm out again from the outline, the coin and the scale (refusing when
 * the phone's figures differ by more than rounding), keeps the files, the row with its words, and what the phone sent
 * apart from the pictures, and remembers the scale for next time.
 */
export function takeSkin(input: unknown, now = new Date()): BodyCheck {
  const parsed = SKIN_INPUT.safeParse(input);
  if (!parsed.success) fail("That photo could not be read. Take it again.");
  const data = parsed.data!, spot = spotOrFail(data.spot);
  if (spot.archived_at) fail("That spot is put away. Bring it back first.");
  const scale: Scale = data.scale.kind === "other" ? { kind: "other", mm: Math.round(data.scale.mm * 100) / 100 } : { kind: data.scale.kind, mm: COINS[data.scale.kind].mm };
  const photo = decode(data.photo.jpeg), thumb = decode(data.thumb.jpeg), size = jpegSize(photo), thumbSize = jpegSize(thumb);
  if (!size || size.w !== data.photo.w || size.h !== data.photo.h || Math.max(size.w, size.h) > PHOTO_PX) fail("That photo could not be read. Take it again.");
  if (!thumbSize || thumbSize.w !== data.thumb.px || thumbSize.h !== data.thumb.px) fail("That photo could not be read. Take it again.");
  if (data.outline.some(p => p[0] < -1 || p[1] < -1 || p[0] > data.photo.w + 1 || p[1] > data.photo.h + 1)) fail("That outline is off the photo. Mark the spot again.");
  const { made: coinMade, ...coin } = data.coin;
  const f = spotFigures(data.outline, coin, scale.mm), sent = data.figures;
  const off = (a: number, b: number, within: number) => !(Math.abs(a - b) <= within);
  if (off(f.width_mm, sent.width_mm, 0.15) || off(f.across_mm, sent.across_mm, 0.15) || off(f.area_mm2, sent.area_mm2, Math.max(0.3, 0.02 * f.area_mm2)) || off(f.px_per_mm, sent.px_per_mm, 0.01 * f.px_per_mm))
    fail("The measurements didn't add up. Take the photo again.");
  if (!(f.width_mm > 0)) fail("That spot has no width. Mark it again.");
  const id = newId("body");
  const values: SkinValues = {
    spot: spot.id, scale, px_per_mm: f.px_per_mm, coin: { ...coin, made: coinMade }, flat: Math.round(flatness(coin) * 1000) / 1000,
    outline: data.outline.map(p => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100]),
    width_mm: f.width_mm, across_mm: f.across_mm, area_mm2: f.area_mm2, long: f.long, short: f.short,
    made: data.made, answers: data.answers,
    photo: { file: photoName(id, "photo"), w: data.photo.w, h: data.photo.h },
    thumb: { file: photoName(id, "thumb"), x: data.thumb.x, y: data.thumb.y, side: data.thumb.side, px: data.thumb.px },
  };
  const day = localDay(now), before = last(spotSessions(spot.id).filter(s => s.taken_at < now.toISOString()));
  const words = sessionWords({ width: values.width_mm, day, earlier: before ? { width: (before.values as SkinValues).width_mm, day: before.local_day } : null, answers: values.answers });
  const check: BodyCheck = { id, kind: "skin", taken_at: now.toISOString(), local_day: day, quality: "good", values, words };
  writePhotos(id, photo, thumb);
  try { saveCheck(check, { ...data, photo: { w: data.photo.w, h: data.photo.h }, thumb: { x: data.thumb.x, y: data.thumb.y, side: data.thumb.side, px: data.thumb.px } }); }
  catch (error) { removePhotos(id); throw error; }
  setSetting(SCALE_SETTING, JSON.stringify(scale));
  return check;
}

/** A kept session worked out again from its own outline, coin and scale (after a fix to the arithmetic), and the spot's words again. */
export function reworkSkin(id: string): BodyCheck {
  const old = getCheck(id);
  if (!old || old.kind !== "skin") fail("That photo is no longer here.");
  const v = old!.values as SkinValues, { made: _made, ...coin } = v.coin, f = spotFigures(v.outline, coin, v.scale.mm);
  rewriteCheck({ ...old!, values: { ...v, px_per_mm: f.px_per_mm, width_mm: f.width_mm, across_mm: f.across_mm, area_mm2: f.area_mm2, long: f.long, short: f.short } });
  rewordSpot(v.spot);
  return getCheck(id)!;
}

const madeWords = { auto: "found by the app", adjusted: "found by the app, then made smaller or larger by him", drawn: "drawn by his finger" } as const;
const answerWords = (a: boolean | undefined) => a === undefined ? "not answered" : a ? "yes" : "no";
/** A skin session's figures for a bot: numbers and plain words only. Never the photo, its file, the outline or the coin's place. */
export function skinFigures(c: BodyCheck) {
  const v = c.values as SkinValues, spot = getSpot(v.spot);
  return {
    spot: spot?.name ?? "a spot since deleted", width_mm: v.width_mm, across_mm: v.across_mm, area_mm2: v.area_mm2,
    scale: v.scale.kind === "other" ? `something ${v.scale.mm} mm across` : COINS[v.scale.kind].name,
    marked: madeWords[v.made], phone_tilted: v.flat < 0.85,
    answers: { changed_since_last_time: answerWords(v.answers.changed), itches_or_bleeds: answerWords(v.answers.itch_bleed), raised_or_firm: answerWords(v.answers.raised) },
    any_yes: anyYes(v.answers),
  };
}
/** His spots for a bot: names, places, how many photos, the last width and day, and whether photos are due. */
export function skinSpotsForBot(now = new Date()) {
  const screen = skinScreen(now);
  return screen.spots.map(s => ({
    spot: s.name, where: placeWords(s.area, s.side), photos: s.sessions, photos_due: s.due,
    ...(s.last ? { last_photo_day: s.last.local_day, last_width_mm: s.last.width_mm, last_across_mm: s.last.across_mm, last_words: s.last.words } : {}),
  }));
}
