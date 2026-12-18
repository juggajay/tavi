// Marking a photo (18 December 2026). He sent two photos on a call, asked his lead bot to find a small thing he had
// dropped in one, and said "just mark it on the photo if you think you found it". The bot had the photo in front of it
// and no way to draw on it: it tried a command on its own computer (the photo is not there), described the spot in
// vague words three times, then said it had no tool for it. Now any bot that can show things marks the photo itself:
// it says where and what, and the app draws (drawings/engine.py mark_photo).
//
// Two steps, so a mark is checked before he sees it. A draft goes to the bot only: the whole marked photo and up to
// three close-ups round the marks (four pictures, the most one result can carry: toolbox/calls.ts fourPictures), with
// light rulers in their margins numbered in fractions of the whole photo, so the bot can see whether each mark is on
// the thing and read off a better place. Then show: that draft, without the rulers, at the photo's own size, goes up
// in the conversation as a picture, the way send_screenshot's does (his phone and desktop, and on a call), and a copy is
// kept in Made as a picture he can open, save or share. The photo itself is never changed. Label words are drawn as
// plain text; nothing a bot writes is run or read as markup. Health pictures are never reached: they are not in the
// files library, and a reference to one is refused by name.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { DATA_DIR, db } from "../store/db.js";
import { getDoc, MODELS_DIR, readOneFile, type DocRow } from "../files/library.js";
import { drawMarks, type DrawMark, type MarkColour } from "../drawings/engine.js";
import { fileAccess } from "../hq/ownership.js";
import { createItem, publishItem } from "../store/items.js";
import { keepPicture } from "../hq/pc/pictures.js";
import { BODY_DIR } from "../body/store.js";
import { audit } from "../store/log.js";
import { formatLocal, partsIn } from "../time.js";
import type { TurnCtx, TurnInfo } from "./turn.js";

/** The picture engine. Tests put a made-up one here; nothing else does. */
export const markEngine = { draw: drawMarks };

export const MARKS_AT_MOST = 12;
export const LABEL_AT_MOST = 40;
export const DRAFTS_PER_PHOTO = 4;
export const DRAFT_MINUTES = 10;
/** The bot's copies: the whole photo's long side at most, and how many close-ups (one picture is the whole photo). */
export const BOT_LONGEST = 1568;
export const CLOSE_UPS = 3;
const WORK_DIR = () => path.join(DATA_DIR, "files-cache", "marks");
const SHOWN_AT_MOST = 15 * 1024 * 1024; // under the kept pictures' 16 MB (hq/pc/pictures.ts)
const COLOURS = ["red", "yellow", "blue", "green", "white", "black"] as const;

type Draft = { id: string; turn: TurnInfo; bot: string | null; photo: string; title: string; marks: DrawMark[]; at: number; shown?: boolean };
const drafts = new Map<string, Draft>();
const counts = new WeakMap<TurnInfo, Map<string, number>>();

const reply = (value: unknown, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const refuse = (error: string) => reply({ error }, true);

/* ---------- the words ---------- */

export const DESCRIPTION =
  "Mark a photo and show it to him: a ring, box, arrow, numbered pins or words drawn where something is. Use it when he asks you to mark, " +
  "circle or point to something on a photo, or asks where something is in one and words alone would be vague. Two steps, so a mark is " +
  "checked before he sees it. 1. A draft: file (the photo's id, like doc_…), marks (1 to 12) and title (a few words he sees). You get " +
  "back the whole marked photo and close-ups round the marks, for you only, with rulers in the margins. Look at every mark; if one is " +
  "off, send a new draft with better positions. 2. Show: show with the draft id and nothing else puts the marked photo on his screen, " +
  "his phone too and on a call, and keeps a copy in Made. Positions are fractions of the upright photo from its top left, 0 to 1, as " +
  "[x, y]. circle: at (the thing's centre) and size (how wide the thing is, as a fraction of the photo's width); the ring goes round it. " +
  "box: box [x0, y0, x1, y1] round the thing; it is drawn just outside. arrow: from (the tail) and to (the tip, touching the thing). " +
  "pin: at, numbered 1, 2, 3 in order, for 'it could be one of these'; its point stops just short of the spot. label: at, words alone. " +
  "label on any mark: up to 40 characters beside it. colour: red unless he asks for another. A draft lasts for this request; four drafts " +
  "of one photo at most.";

export const WORDS = {
  needs: "A draft needs file (the photo's id, like doc_…), marks (1 to 12) and title (a few words he will see). To show a draft made in this request, send show with its draft id and nothing else.",
  showAlone: (id: string) => `Send show on its own: mark_photo with only show: "${id}". To change the marks, make a new draft first (file, marks and title, without show).`,
  noPhoto: (ref: string) => `There is no photo "${ref.slice(0, 60)}" to mark. Use the id of a photo he sent (it comes with his message, like [doc_…]) or of a photo in his folders.`,
  notPhoto: (name: string) => `${name} is not a photo, so it cannot be marked. mark_photo takes photos only: one he sent, or one in his folders.`,
  health: "Health pictures (face checks, skin photos, body photos and scans) stay in Health: they are never marked or shown here, so nothing was drawn. Mark a photo he sent or one from his folders instead.",
  tooMany: (n: number) => `That is ${n} marks; ${MARKS_AT_MOST} at most fit on one photo and stay readable. Keep the ones that matter, or mark it in two goes.`,
  noMarks: "A draft needs at least one mark. Say where the thing is with a circle, box, arrow, pin or label.",
  titleLong: (n: number) => `The title is ${n} characters; keep it to a few words (80 at most), as he reads it above the picture. Shorten it and send the draft again.`,
  labelLong: (i: number, n: number) => `Mark ${i}'s label is ${n} characters; ${LABEL_AT_MOST} at most, so it stays readable on a phone. Shorten it and send the draft again.`,
  outside: (i: number, v: number) => `Mark ${i}: positions are fractions of the photo from its top left, from 0 to 1, and ${v} is outside that. Read the place off the rulers on a draft, or off the photo, and send it again.`,
  circle: (i: number) => `Mark ${i} is a circle, so it needs at (the thing's centre, [x, y]) and size (how wide the thing is, as a fraction of the photo's width, more than 0).`,
  box: (i: number) => `Mark ${i} is a box, so it needs box: [x0, y0, x1, y1], the thing's left and top, then its right and bottom.`,
  arrow: (i: number) => `Mark ${i} is an arrow, so it needs from (its tail, [x, y]) and to (its tip, touching the thing, [x, y]), apart from each other.`,
  pin: (i: number) => `Mark ${i} is a pin, so it needs at: the spot, [x, y].`,
  label: (i: number) => `Mark ${i} is words alone, so it needs at (where the words go, [x, y]) and label (the words).`,
  limit: `This would be the fifth draft of this photo in this request, and ${DRAFTS_PER_PHOTO} is the most, so no new draft was made. Show the best one so far (mark_photo with show and its draft id) and say honestly how sure you are, or tell him plainly you could not find it.`,
  noDraft: (id: string) => `There is no draft "${id.slice(0, 40)}", so nothing was shown. Make a draft with file, marks and title, look at it, then show it with the id it gives you.`,
  otherDraft: "That draft was not made in this request, so nothing was shown. A draft lasts only for the request it was made in, ten minutes at most, and only for the bot that made it. Make a new draft, look at it, then show it.",
  oldDraft: `That draft is more than ${DRAFT_MINUTES} minutes old, so nothing was shown. Make a new draft from the photo, look at it, then show it.`,
  shownAlready: "That draft is already on his screen. Say a sentence about it; to change it, make a new draft and show that.",
  practice: "This is a practice turn, so nothing was shown. In his own request it shows him the marked photo.",
  photoGone: "That photo is no longer in his files, so nothing was shown. Say so; he can send it again.",
  failed: "The marked photo could not be made just now, so nothing was drawn or shown. Try once more; if it fails again, tell him plainly you could not mark it this time.",
  say: "Say one short sentence with it. If it is a best guess, say so. Do not describe the spot again, and do not mention drafts or tools.",
};

/* ---------- reading what the bot sent ---------- */

const point = z.array(z.number()).length(2);
const MARK = z.object({
  shape: z.enum(["circle", "box", "arrow", "pin", "label"]).describe("circle (a ring round it), box, arrow, pin (numbered, for 'one of these') or label (words alone)"),
  at: point.optional().describe("[x, y]: a circle's centre, a pin's spot, or where words alone go"),
  size: z.number().optional().describe("circle only: how wide the thing is, as a fraction of the photo's width"),
  box: z.array(z.number()).length(4).optional().describe("box only: [x0, y0, x1, y1] round the thing"),
  from: point.optional().describe("arrow only: its tail, [x, y]"),
  to: point.optional().describe("arrow only: its tip, touching the thing, [x, y]"),
  label: z.string().max(400).optional().describe("Short words beside the mark, 40 characters at most"),
  colour: z.enum(COLOURS).optional().describe("red unless he asks for another"),
});
type MarkInput = z.infer<typeof MARK>;
export const MARK_PHOTO_INPUT = {
  file: z.string().max(300).optional().describe("The photo's id, like doc_…: one he sent, or one in his folders"),
  marks: z.array(MARK).max(60).optional().describe("1 to 12 marks"),
  title: z.string().max(400).optional().describe("A few words he sees with the picture"),
  show: z.string().max(100).optional().describe("A draft id from this request: shows him that draft. Send it on its own."),
};

/** Words drawn as plain text: one line, no control or direction characters. */
export const plainWords = (s: string) => s.normalize("NFC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();

/** The marks as the engine draws them, or plain words on what to fix. */
export function readMarks(marks: MarkInput[]): DrawMark[] | string {
  if (!marks.length) return WORDS.noMarks;
  if (marks.length > MARKS_AT_MOST) return WORDS.tooMany(marks.length);
  const out: DrawMark[] = [];
  let pins = 0;
  for (const [k, m] of marks.entries()) {
    const i = k + 1;
    const label = m.label === undefined ? "" : plainWords(m.label);
    if (label.length > LABEL_AT_MOST) return WORDS.labelLong(i, label.length);
    const values = [m.at, m.box, m.from, m.to].flatMap((v) => v ?? []);
    const bad = values.find((v) => !(v >= 0 && v <= 1));
    if (bad !== undefined) return WORDS.outside(i, bad);
    const colour: MarkColour = m.colour ?? "red";
    const words = label ? { label } : {};
    if (m.shape === "circle") {
      if (!m.at || m.size === undefined || !(m.size > 0 && m.size <= 1)) return WORDS.circle(i);
      out.push({ shape: "circle", at: [m.at[0], m.at[1]], size: m.size, colour, ...words });
    } else if (m.shape === "box") {
      if (!m.box || !(m.box[2] > m.box[0] && m.box[3] > m.box[1])) return WORDS.box(i);
      out.push({ shape: "box", box: [m.box[0], m.box[1], m.box[2], m.box[3]], colour, ...words });
    } else if (m.shape === "arrow") {
      if (!m.from || !m.to || Math.hypot(m.to[0] - m.from[0], m.to[1] - m.from[1]) < 0.01) return WORDS.arrow(i);
      out.push({ shape: "arrow", from: [m.from[0], m.from[1]], to: [m.to[0], m.to[1]], colour, ...words });
    } else if (m.shape === "pin") {
      if (!m.at) return WORDS.pin(i);
      out.push({ shape: "pin", at: [m.at[0], m.at[1]], n: ++pins, colour, ...words });
    } else {
      if (!m.at || !label) return WORDS.label(i);
      out.push({ shape: "label", at: [m.at[0], m.at[1]], colour, label });
    }
  }
  return out;
}

/* ---------- the photo ---------- */

/** A health picture by its own id or file name (a face check's still, a skin check's photo or thumbnail, a skin spot, a
 *  body scan: src/body), or a file kept in Health's own folders. A photo of his own called "scan_0001.jpg" is not one. */
export const HEALTH_REF = /^(body|spot|scan)_[a-f0-9]{16}(\.(face|thumb))?(\.jpe?g)?$/i;
const under = (file: string, dir: string) => {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
};
export const inHealth = (d: Pick<DocRow, "path" | "name">) => under(d.path, BODY_DIR) || under(d.path, path.join(MODELS_DIR, "health")) || HEALTH_REF.test(d.name);

function findPhoto(ref: string): DocRow | null {
  return getDoc(ref) ?? (db.prepare("SELECT * FROM docs WHERE name = ? COLLATE NOCASE ORDER BY indexed_at DESC LIMIT 1").get(ref) as DocRow | undefined) ?? null;
}

/** The photo this turn may use, or why not. */
function usablePhoto(ctx: TurnCtx, ref: string): DocRow | string {
  if (HEALTH_REF.test(ref.trim())) return WORDS.health;
  const d = findPhoto(ref.trim());
  if (!d) return WORDS.noPhoto(ref);
  if (inHealth(d)) return WORDS.health;
  const refusal = fileAccess(ctx.turn, d, true);
  if (refusal) return refusal;
  if (d.type !== "image") return WORDS.notPhoto(d.name);
  if (!existsSync(d.path)) return WORDS.photoGone;
  return d;
}

const listed = (marks: number[]) => (marks.length === 1 ? `mark ${marks[0]}` : `marks ${marks.slice(0, -1).join(", ")} and ${marks.at(-1)}`);
/** A title as a file name: plain letters only (the file reader cannot open some names), at most 60 characters. */
const plainName = (s: string) => s.normalize("NFKD").replace(/[^A-Za-z0-9 ,'()-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).replace(/^[ -]+|[ -]+$/g, "") || "Marked photo";
const forget = (files: string[]) => Promise.all(files.map((f) => unlink(f).catch(() => undefined)));

function tidyDrafts(now: number) {
  for (const [id, d] of drafts) if (now - d.at > DRAFT_MINUTES * 60_000) drafts.delete(id);
  while (drafts.size > 200) drafts.delete(drafts.keys().next().value!);
}

/* ---------- the two steps ---------- */

async function makeDraft(ctx: TurnCtx, a: { file: string; marks: MarkInput[]; title: string }) {
  const title = plainWords(a.title);
  if (!title) return refuse(WORDS.needs);
  if (title.length > 80) return refuse(WORDS.titleLong(title.length));
  const photo = usablePhoto(ctx, a.file);
  if (typeof photo === "string") return refuse(photo);
  const marks = readMarks(a.marks);
  if (typeof marks === "string") return refuse(marks);
  const made = counts.get(ctx.turn) ?? new Map<string, number>();
  const before = made.get(photo.id) ?? 0;
  if (before >= DRAFTS_PER_PHOTO) return refuse(WORDS.limit);
  const id = `mark_${randomBytes(6).toString("hex")}`;
  await mkdir(WORK_DIR(), { recursive: true });
  const whole = path.join(WORK_DIR(), `${id}.jpg`);
  const close = Array.from({ length: CLOSE_UPS }, (_, i) => path.join(WORK_DIR(), `${id}-${i + 1}.jpg`));
  let drawn;
  try {
    drawn = await markEngine.draw({ src: photo.path, out: whole, marks, rulers: true, longest: BOT_LONGEST, closeups: close });
  } catch {
    await forget([whole, ...close]);
    return refuse(WORDS.failed);
  }
  let pictures: string[];
  try {
    pictures = [(await readFile(whole)).toString("base64"), ...(await Promise.all(drawn.closeups.map(async (c) => (await readFile(c.out)).toString("base64"))))];
  } catch {
    return refuse(WORDS.failed);
  } finally {
    await forget([whole, ...close]);
  }
  made.set(photo.id, before + 1);
  counts.set(ctx.turn, made);
  const now = Date.now();
  tidyDrafts(now);
  drafts.set(id, { id, turn: ctx.turn, bot: ctx.bot ?? null, photo: photo.id, title, marks, at: now });
  const closeWords = drawn.closeups.map((c, i) => `picture ${i + 2} is a close-up round ${listed(c.marks.map((m) => m + 1))}`);
  const left = DRAFTS_PER_PHOTO - before - 1;
  const without = drawn.without.map((m) => m + 1);
  return {
    content: [
      { type: "text" as const, text: JSON.stringify({
        draft: id,
        photo: photo.id,
        pictures: `Picture 1 is the whole photo with your marks${closeWords.length ? `; ${closeWords.join("; ")}` : ""}. Only you see these.`,
        rulers: "The numbers in the margins are fractions of the whole photo from its top left, in the close-ups too: read a better position straight off them. His copy has no rulers.",
        look: `Look at each mark. If one is not on the thing, call mark_photo again with better positions: that makes a new draft (${left === 0 ? "this was the last one of this photo in this request" : `${left} more of this photo in this request`}). When every mark is right, show it: mark_photo with show: "${id}" and nothing else. Nothing is on his screen yet.`,
        ...(without.length ? { without_close_up: `${without.length === 1 ? `Mark ${without[0]} has` : `Marks ${without.slice(0, -1).join(", ")} and ${without.at(-1)} have`} no close-up: four pictures at most come back at once. Check ${without.length === 1 ? "it" : "them"} in the whole photo, or make a draft with just ${without.length === 1 ? "that mark" : "those marks"} to see ${without.length === 1 ? "it" : "them"} close.` } : {}),
      }) },
      ...pictures.map((data) => ({ type: "image" as const, data, mimeType: "image/jpeg" })),
    ],
  };
}

async function showDraft(ctx: TurnCtx, id: string) {
  if (ctx.test || !ctx.turn.persist) return refuse(WORDS.practice);
  const now = Date.now();
  const draft = drafts.get(id.trim());
  if (!draft) return refuse(WORDS.noDraft(id));
  if (draft.turn !== ctx.turn || draft.bot !== (ctx.bot ?? null)) return refuse(WORDS.otherDraft);
  if (now - draft.at > DRAFT_MINUTES * 60_000) return refuse(WORDS.oldDraft);
  if (draft.shown) return refuse(WORDS.shownAlready);
  const photo = usablePhoto(ctx, draft.photo);
  if (typeof photo === "string") return refuse(photo);
  await mkdir(WORK_DIR(), { recursive: true });
  const out = path.join(WORK_DIR(), `${draft.id}-shown.jpg`);
  let bytes: Buffer;
  try {
    await markEngine.draw({ src: photo.path, out, marks: draft.marks, max_bytes: SHOWN_AT_MOST });
    bytes = await readFile(out);
  } catch {
    return refuse(WORDS.failed);
  } finally {
    await forget([out]);
  }
  const kept = keepPicture(bytes);
  if (typeof kept === "string") return refuse(kept);
  draft.shown = true;
  const meta = JSON.parse(photo.meta_json ?? "{}") as { by?: string };
  const at = formatLocal(new Date(now), { hour: "numeric", minute: "2-digit" });
  const n = draft.marks.length;
  const item = createItem(ctx.turn, {
    kind: "image", title: draft.title, source: `${meta.by === "owner" ? "Your photo" : photo.name.slice(0, 120)}, marked ${at}`,
    payload: { src: kept.src, w: kept.w, h: kept.h, alt: `${draft.title.slice(0, 200)}: the photo with ${n === 1 ? "a mark" : `${n} marks`} drawn on it` },
  });
  publishItem(item, ctx.turn);
  // A copy in Made, to open, save or share later (the picture in the conversation is kept as a screenshot is: 14
  // days). Kept the way a picture of a model is (gateway/api-v2.ts): the day's folder of made things, a plain name.
  let file: string | null = null;
  try {
    const dir = path.join(MODELS_DIR, partsIn(new Date(now)).ymd);
    await mkdir(dir, { recursive: true });
    const stem = plainName(draft.title);
    for (let k = 1; !file && k < 100; k++) {
      const target = path.join(dir, k === 1 ? `${stem}.jpg` : `${stem} (${k}).jpg`);
      try {
        await writeFile(target, bytes, { flag: "wx" });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw e;
      }
      file = (await readOneFile(target, { by: "assistant", kind: "marked-photo", over: photo.id, item: item.id, ...(ctx.bot ? { made_by_bot: ctx.bot } : {}) })).id;
    }
  } catch { /* it is on his screen either way; the answer says it was not kept */ }
  audit("system", "photo.marked", item.id, { bot: ctx.bot ?? null, photo: photo.id, marks: n, file, w: kept.w, h: kept.h });
  return reply({
    status: "shown",
    shown: file
      ? `"${draft.title}": the marked photo is on his screen now, his phone too, and kept in Made as a picture he can save or share.`
      : `"${draft.title}": the marked photo is on his screen now, his phone too. A copy could not be kept in Made this time.`,
    say: WORDS.say,
  });
}

export function markPhotoTools(ctx: TurnCtx) {
  return [
    tool("mark_photo", DESCRIPTION, MARK_PHOTO_INPUT, async (a) => {
      if (a.show !== undefined) {
        if (a.file !== undefined || a.marks !== undefined || a.title !== undefined) return refuse(WORDS.showAlone(a.show));
        return showDraft(ctx, a.show);
      }
      if (!a.file?.trim() || !a.marks || a.title === undefined) return refuse(a.marks && !a.marks.length ? WORDS.noMarks : WORDS.needs);
      return makeDraft(ctx, { file: a.file, marks: a.marks, title: a.title });
    }),
  ];
}

/** Tests only: forget every draft. */
export const _forgetDrafts = () => drafts.clear();
