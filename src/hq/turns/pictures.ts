// A photo the owner sends reaches the bot he is talking to as a picture, whatever tools its job card grants.
import { readFile } from "node:fs/promises";
import { getDoc, recentPictures } from "../../files/library.js";
import { fileImage } from "../../brain/fileTools.js";
import { fileMeta, mayUseFile } from "../ownership.js";
import { newTurn } from "../../brain/turn.js";
import { forgetShown, shownWaiting } from "../../gateway/padLink.js";

/**
 * A bot used to be told only a photo's reference ("[doc_…] a photo") and had to open it with a file tool. A bot whose
 * job card did not grant that tool gave the reference to its engine's own picture tool, which wants a web address,
 * and told its owner three times that his photos "came through broken". So the picture itself now travels with his
 * next message to whichever bot he is talking to, once for each conversation.
 */
export const PICTURES_PER_TURN = 4;
/** photos: those he sent from his apps (not the pad as shown, nor a picture dropped in the PC's inbox folder), which his
 *  message then shows. */
export type SentPictures = { ids: string[]; images: string[]; words: string; photos: string[] };
const given = new Map<string, Set<string>>();

export async function sentPictures(bot: string, conversation: string, room = PICTURES_PER_TURN, now = Date.now()): Promise<SentPictures> {
  const seen = given.get(conversation);
  const turn = newTurn({ bot });
  // The sketch pad as it was on his screen when he tapped Show. It is held in memory only, so it has no file name:
  // it travels once, to the bot he speaks to next, and is let go when that bot has answered.
  const pad = room > 0 ? shownWaiting(now) : null;
  if (pad) room -= 1;
  const fresh = recentPictures(now)
    .filter((p) => !seen?.has(p.id))
    .map((p) => ({ p, doc: getDoc(p.id) }))
    .filter((x) => x.doc && mayUseFile(turn, x.doc))
    .slice(0, Math.max(0, Math.min(room, PICTURES_PER_TURN)))
    .reverse(); // in the order they were sent
  const ids: string[] = [], images: string[] = [], named: string[] = [], photos: string[] = [];
  for (const { p, doc } of fresh) {
    try {
      images.push(`data:image/jpeg;base64,${(await readFile(await fileImage(doc!, 1568))).toString("base64")}`);
      ids.push(p.id); named.push(`[${p.id}] ${p.kind === "sketch" ? "their sketch" : "a photo"}`);
      if (fileMeta(doc!).by === "owner") photos.push(p.id);
    } catch { /* A picture that cannot be prepared stays a reference; the bot can still say so. */ }
  }
  if (pad) {
    const ago = Math.max(0, Math.round((now - pad.at) / 1000));
    images.push(`data:${pad.mime};base64,${pad.data.toString("base64")}`); ids.push(pad.id);
    named.push(`the sketch pad exactly as his screen was drawing it when he tapped Show, ${ago < 90 ? `${ago} seconds` : `${Math.round(ago / 60)} minutes`} ago (to change the pad or get its list of things, use read_pad and change_pad)`);
  }
  return { ids, images, photos, words: ids.length ? `Attached to this message as ${ids.length === 1 ? "a picture" : "pictures, in the order sent"}: ${named.join("; ")}. ${ids.length === 1 ? "It is" : "They are"} in front of you now: look directly, with no tool.` : "" };
}

/** Called once the bot has answered, so a turn that failed part-way gets the pictures again. */
export function picturesGiven(conversation: string, ids: string[]) {
  if (!ids.length) return;
  const seen = given.get(conversation) ?? new Set<string>();
  for (const id of ids) { if (id.startsWith("pad_")) forgetShown(id); else seen.add(id); }
  given.delete(conversation); given.set(conversation, seen);
  // Conversations end; their lists need not be kept for ever.
  while (given.size > 200) given.delete(given.keys().next().value!);
}
