// What Claude sees in a face check's one photo. The photo (its bytes, handed over by face-service.ts, which alone knows
// where it is kept) goes to Claude for this reading only, as one picture, through the Agent SDK the same way the
// drawings' title block reader does (src/drawings/titleblock.ts): an image block, a JSON schema for the answer, no
// tools, no settings, no saved session, a time limit. Only Claude: there is no other reader to fall back to.
//
// Claude grades what can be seen, each sign none, mild, moderate or strong, with how sure it is and where on the face
// from a fixed list, against the fixed descriptions below so it grades the same way each time; dark circles on the
// published 0 to 9 scale (Gibson et al. 2021, PMC7898348), turned into the four grades in code. Three readings are
// asked for at once and settled here, in code (settle): the middle grade is used; a sign whose readings are two or
// more steps apart, or that one or none of them could read, is "couldn't tell this time". The light's readings go in
// as plain facts, and the colour signs are left "not sure" when the light check failed. Every sentence he sees is made
// from the grades in code (face-look-words.ts); nothing the model writes is shown to him.
//
// Nothing here logs the photo, keeps it, or passes it anywhere but the one request.
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { limitIn } from "../brain/limit.js";
import { AREAS, COLOUR_SIGNS, DARK_SCALE, darkGrade, GRADES, PHOTO_PROBLEMS, RANK, SIGNS, SKIN_SIGNS, SURE, type Area, type FaceLook, type Grade, type PhotoProblem, type Sign, type SignSeen, type Sure } from "./face-look-words.js";

/** The model, behind one override. */
export const LOOK_MODEL = () => process.env.FACE_LOOK_MODEL || "claude-opus-5-5";
export const LOOK = { readings: 3, timeoutMs: 120_000 } as const;

/** The light, as the check measured it (face.ts), said to Claude as plain facts. */
export type LookFacts = { luma?: number; uneven?: number; backlight?: number; cast?: number; lightFailed?: string | null };

/** What one reading must give back. */
const SIGN = z.object({ grade: z.enum([...GRADES, "cannot_see"]), sure: z.enum(SURE), where: z.array(z.enum(AREAS)).max(6) }).strict();
const DARK = z.object({ score: z.number().int().min(-1).max(9), sure: z.enum(SURE), where: z.array(z.enum(AREAS)).max(6) }).strict();
export const READING = z.object({
  photo: z.enum(["usable", ...PHOTO_PROBLEMS]),
  signs: z.object(Object.fromEntries(SIGNS.map(k => [k, k === "dark_circles" ? DARK : SIGN])) as Record<Sign, typeof SIGN>).strict(),
}).strict();
export type Reading = { photo: "usable" | PhotoProblem; signs: Record<Exclude<Sign, "dark_circles">, z.infer<typeof SIGN>> & { dark_circles: z.infer<typeof DARK> } };

const areaList = { type: "array", maxItems: 6, items: { type: "string", enum: [...AREAS] }, description: "Where on the face, in the person's OWN left and right. Empty when the grade is none." };
const sure = { type: "string", enum: [...SURE] };
const signSchema = { type: "object", additionalProperties: false, required: ["grade", "sure", "where"], properties: { grade: { type: "string", enum: [...GRADES, "cannot_see"] }, sure, where: areaList } };
const SCHEMA = {
  type: "object", additionalProperties: false, required: ["photo", "signs"],
  properties: {
    photo: { type: "string", enum: ["usable", ...PHOTO_PROBLEMS], description: "usable, or the main thing that spoils the photo for this reading" },
    signs: {
      type: "object", additionalProperties: false, required: [...SIGNS],
      properties: Object.fromEntries(SIGNS.map(k => [k, k === "dark_circles"
        ? { type: "object", additionalProperties: false, required: ["score", "sure", "where"], properties: { score: { type: "integer", minimum: -1, maximum: 9, description: "0 to 9 on the scale given; -1 if the under-eyes can't be seen" }, sure, where: areaList } }
        : signSchema])),
    },
  },
};

/** The fixed descriptions of each grade, the same every time. */
export const GUIDE = `Grade only what you can see in this one photo. Use these fixed descriptions, the same way every time.

puffy_eyes (puffiness under the eyes):
- none: the skin under the eyes lies flat; no bulge or bag below the lower lid.
- mild: a slight soft fullness just below the lower lid, seen on a close look.
- moderate: a clear bulge or bag below the lower lid, often casting a small shadow; noticeable at a glance.
- strong: a large swollen bag below the lower lid; the lower lid looks pushed out or the eye looks narrowed by it.

dark_circles (darkness of the skin under the eyes, against the cheek skin just below it; a shadow from a bag counts only if the skin itself looks darker), scored 0 to 9:
${DARK_SCALE.map((d, i) => `- ${i}: ${d}`).join("\n")}

puffy_face (puffiness of the whole face):
- none: the face's contours (cheekbones, jawline, the hollows under the cheekbones) are clear.
- mild: the face looks slightly full or soft; contours a little less clear.
- moderate: clearly full or swollen-looking; cheekbones and jawline softened; eyelids look full.
- strong: markedly swollen; contours largely lost; the eyes look smaller for it.

red_skin (redness of the skin: cheeks, nose, forehead, chin):
- none: no redness beyond the skin's own even tone.
- mild: faint pink or red, seen on a close look.
- moderate: clearly red or pink, noticeable at a glance.
- strong: deep or intense red over an area, or red over most of the face.

red_eyes (redness of the whites of the eyes):
- none: the whites look white, at most a few fine vessels.
- mild: a few visible red vessels or a faint pink tinge.
- moderate: many visible vessels, or a clear pink or red tinge over part of the white.
- strong: the whites look red over most of their area.

heavy_lids (how heavy the upper eyelids look, the eyes looking at the lens):
- none: the upper lids sit at the top edge of the iris or just over it; the eyes look open.
- mild: the upper lids are slightly low, covering a little of the upper iris.
- moderate: the upper lids are clearly low, covering a good part of the upper iris; the eyes look half closed.
- strong: the upper lids are very low, near the pupil.

dry_skin (dryness):
- none: the skin looks smooth, with no flaking or dull rough patches.
- mild: slight dullness, or a few fine flakes or rough patches on a close look.
- moderate: clear flaking, roughness or tight-looking patches.
- strong: widespread flaking, cracking or rough patches.

shiny_skin (oily shine):
- none: matte, no oily highlights.
- mild: a slight sheen on the forehead or nose.
- moderate: clear shine on the forehead, nose or cheeks.
- strong: a strong oily gloss over much of the face.

uneven (anything uneven between the left and right of the face):
- none: the two sides match apart from small natural differences.
- mild: a small difference in eye opening, brow height or mouth corner, of the kind most faces have.
- moderate: a clear difference between the sides, seen at a glance (one eye clearly more closed, one mouth corner clearly lower, one side clearly puffier or redder).
- strong: a large difference: one side of the face looks lowered or slack against the other.

How sure: sure = clearly visible, you would give the same grade on another look; fairly_sure = visible, but it could be a step either way; not_sure = hard to judge in this photo (light, angle, blur, size). Use cannot_see (or -1 for dark circles) when that part of the face can't be seen (glasses, hair, a hand, shadow). A head that is turned or tilted, or light falling more on one side, can make one side look different: grade uneven not_sure then.
The photo is shown as in a mirror: the person's own RIGHT side is on the RIGHT of the picture. Give left and right as the person's own.
photo: usable unless it is blurry, too dark, not a face, smoothed or filtered (a portrait, smoothing or studio light effect), or partly covered.
Describe only what is visible. Do not guess age, do not judge looks, do not name any condition.`;

/** The light, said plainly. */
export function factsText(f: LookFacts): string {
  const lines: string[] = [];
  if (f.luma !== undefined) lines.push(`Face brightness ${f.luma} of 255 (too dim under 70).`);
  if (f.uneven !== undefined) lines.push(`One side of the face ${Math.round(f.uneven * 100)}% darker than the other (uneven over 25%).`);
  if (f.backlight !== undefined) lines.push(`Background ${f.backlight} times as bright as the face (light behind over 1.6).`);
  if (f.cast !== undefined) lines.push(`The light's colour ${f.cast} from neutral grey (coloured over 25).`);
  lines.push(f.lightFailed ? `The light check FAILED (${f.lightFailed}): colours in this photo may be off, so grade redness and dark circles not_sure.` : "The light check passed.");
  return lines.join(" ");
}

/** One reading of one photo. Tests replace it (setFaceReader); the app's own is Claude's. */
export type FaceReader = (jpeg: Buffer, facts: LookFacts) => Promise<unknown>;
let reader: FaceReader | null = null;
/** For the tests: a made-up reader in place of Claude; null puts Claude back. */
export function setFaceReader(r: FaceReader | null) { reader = r; }

/** A reading failed because the plan's limit was reached, or Claude couldn't be reached. */
export class LookUnavailable extends Error {
  constructor(readonly limit: boolean, why: string) { super(why); }
}

async function claudeReads(jpeg: Buffer, facts: LookFacts): Promise<unknown> {
  // A test run never asks a model (tests/isolate.ts sets this; the tests use setFaceReader).
  if (process.env.LH_FAKE_BRAIN === "1") throw new LookUnavailable(false, "no model in a test run");
  const data = jpeg.toString("base64");
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    yield {
      type: "user",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data } },
          { type: "text", text: `${GUIDE}\n\nThis is one still from a 30 second face check on a phone's front camera, turned and scaled so the eyes sit at the same place each time. ${factsText(facts)}` },
        ],
      },
    } as SDKUserMessage;
  }
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), LOOK.timeoutMs);
  const q = query({
    prompt: prompt(),
    options: {
      abortController,
      model: LOOK_MODEL(),
      effort: "medium",
      tools: [],
      settingSources: [],
      permissionMode: "dontAsk",
      maxTurns: 3,
      persistSession: false,
      systemPrompt: "You grade visible signs in one face photo against fixed descriptions, the same way every time. You never guess age, judge looks or name a condition.",
      outputFormat: { type: "json_schema", schema: SCHEMA },
    },
  });
  try {
    for await (const m of q) {
      if (m.type !== "result") continue;
      const text = [("result" in m ? m.result : "") ?? "", ...("errors" in m ? m.errors ?? [] : [])].join("\n");
      if (m.subtype === "success" && m.structured_output) return m.structured_output;
      if (limitIn(text)) throw new LookUnavailable(true, "the plan's limit");
      throw new Error(`the face reading came back without an answer (${m.subtype})`);
    }
  } catch (err) {
    if (err instanceof LookUnavailable) throw err;
    if (abortController.signal.aborted) throw new LookUnavailable(false, "it took too long");
    const message = err instanceof Error ? err.message : String(err);
    if (limitIn(message)) throw new LookUnavailable(true, "the plan's limit");
    throw new LookUnavailable(false, message.slice(0, 200));
  } finally {
    clearTimeout(timer);
  }
  throw new LookUnavailable(false, "the face reading ended without an answer");
}

const SURE_RANK: Record<Sure, number> = { not_sure: 0, fairly_sure: 1, sure: 2 };
const BY_SURE: Sure[] = ["not_sure", "fairly_sure", "sure"];
/** The middle of three, or the lower of two. */
const middle = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length === 3 ? s[1] : s[0]; };

/**
 * Settle the readings that came back (two or three) into one look: a spoilt photo first (two readings agreeing on it),
 * then each sign's middle grade, or "couldn't tell this time" when its readings are two or more steps apart or one
 * or none of them could read it. How sure: the middle of theirs, a step less when they didn't all agree, and not sure
 * for a colour sign when the light check failed.
 */
export function settle(readings: readonly Reading[], lightFailed: boolean): Omit<FaceLook, "at" | "model"> {
  const n = readings.length, most = (p: string) => readings.filter(r => r.photo === p).length * 2 > n;
  const photo = PHOTO_PROBLEMS.find(p => most(p));
  const signs = {} as Record<Sign, SignSeen>;
  for (const k of SIGNS) {
    if (photo === "blurry" || photo === "too_dark" || photo === "not_a_face" || (photo === "filtered" && SKIN_SIGNS.includes(k))) { signs[k] = { grade: null, why: "photo" }; continue; }
    const each = readings.map(r => {
      if (k === "dark_circles") { const d = r.signs.dark_circles; return d.score < 0 ? null : { rank: RANK[darkGrade(d.score)], score: d.score, sure: d.sure, where: d.where }; }
      const s = r.signs[k]; return s.grade === "cannot_see" ? null : { rank: RANK[s.grade], score: undefined, sure: s.sure, where: s.where };
    });
    const ok = each.filter((x): x is NonNullable<typeof x> => !!x);
    if (ok.length <= 1) { signs[k] = { grade: null, why: each.length - ok.length > ok.length ? "hidden" : "few" }; continue; }
    const ranks = ok.map(x => x.rank), spread = Math.max(...ranks) - Math.min(...ranks);
    if (spread >= 2) { signs[k] = { grade: null, why: "spread" }; continue; }
    const score = k === "dark_circles" ? middle(ok.map(x => x.score!)) : undefined;
    const grade: Grade = score !== undefined ? darkGrade(score) : GRADES[middle(ranks)];
    let sureRank = middle(ok.map(x => SURE_RANK[x.sure]));
    if (spread === 1) sureRank = Math.max(0, sureRank - 1);
    if (lightFailed && COLOUR_SIGNS.includes(k)) sureRank = 0;
    // Where: places at least two readings named, else the first reading at the settled grade.
    const named = new Map<Area, number>();
    for (const x of ok) for (const a of new Set(x.where)) named.set(a, (named.get(a) ?? 0) + 1);
    const agreed = [...named].filter(([, c]) => c >= 2).map(([a]) => a);
    const where = grade === "none" ? [] : agreed.length ? agreed : ok.find(x => x.rank === RANK[grade])?.where ?? [];
    signs[k] = { grade, sure: BY_SURE[sureRank], where: [...where], ...(score !== undefined ? { score } : {}) };
  }
  return { readings: n, ...(photo ? { photo } : {}), signs };
}

/**
 * Read one photo: three readings at once, settled. Throws LookUnavailable when fewer than two came back because Claude
 * couldn't be reached or the plan's limit was reached (the check says the photo will be looked at later); readings
 * that came back in the wrong shape count as not read.
 */
export async function readFace(jpeg: Buffer, facts: LookFacts, now = new Date()): Promise<FaceLook> {
  const read = reader ?? claudeReads;
  const done = await Promise.allSettled(Array.from({ length: LOOK.readings }, () => read(jpeg, facts)));
  const good: Reading[] = [], failed: LookUnavailable[] = [];
  for (const d of done) {
    if (d.status === "fulfilled") { const parsed = READING.safeParse(d.value); if (parsed.success) good.push(parsed.data as unknown as Reading); }
    else failed.push(d.reason instanceof LookUnavailable ? d.reason : new LookUnavailable(false, "the reading failed"));
  }
  // Fewer than two readings because Claude couldn't answer: try later (the plan's limit, if any of them said so).
  if (good.length < 2 && failed.length) throw failed.find(f => f.limit) ?? failed[0];
  return { at: now.toISOString(), model: LOOK_MODEL(), ...settle(good, !!facts.lightFailed) };
}
