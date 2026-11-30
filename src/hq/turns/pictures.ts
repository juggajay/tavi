// A photo the owner sends reaches the bot he is talking to as a picture, whatever tools its job card grants.
import { readFile } from "node:fs/promises";
import { getDoc, recentPictures } from "../../files/library.js";
import { fileImage } from "../../brain/fileTools.js";
import { mayUseFile } from "../ownership.js";
import { newTurn } from "../../brain/turn.js";

/**
 * A bot used to be told only a photo's reference ("[doc_…] a photo") and had to open it with a file tool. A bot whose
 * job card did not grant that tool gave the reference to its engine's own picture tool, which wants a web address,
 * and told its owner three times that his photos "came through broken". So the picture itself now travels with his
 * next message to whichever bot he is talking to, once for each conversation.
 */
export const PICTURES_PER_TURN = 4;
export type SentPictures = { ids: string[]; images: string[]; words: string };
const given = new Map<string, Set<string>>();

export async function sentPictures(bot: string, conversation: string, room = PICTURES_PER_TURN, now = Date.now()): Promise<SentPictures> {
  const seen = given.get(conversation);
  const turn = newTurn({ bot });
  const fresh = recentPictures(now)
    .filter((p) => !seen?.has(p.id))
    .map((p) => ({ p, doc: getDoc(p.id) }))
    .filter((x) => x.doc && mayUseFile(turn, x.doc))
    .slice(0, Math.max(0, Math.min(room, PICTURES_PER_TURN)))
    .reverse(); // in the order they were sent
  const ids: string[] = [], images: string[] = [], named: string[] = [];
  for (const { p, doc } of fresh) {
    try {
      images.push(`data:image/jpeg;base64,${(await readFile(await fileImage(doc!, 1568))).toString("base64")}`);
      ids.push(p.id); named.push(`[${p.id}] ${p.kind === "sketch" ? "their sketch" : "a photo"}`);
    } catch { /* A picture that cannot be prepared stays a reference; the bot can still say so. */ }
  }
  return { ids, images, words: ids.length ? `Attached to this message as ${ids.length === 1 ? "a picture" : "pictures, in the order sent"}: ${named.join("; ")}. ${ids.length === 1 ? "It is" : "They are"} in front of you now: look directly, with no tool.` : "" };
}

/** Called once the bot has answered, so a turn that failed part-way gets the pictures again. */
export function picturesGiven(conversation: string, ids: string[]) {
  if (!ids.length) return;
  const seen = given.get(conversation) ?? new Set<string>();
  for (const id of ids) seen.add(id);
  given.delete(conversation); given.set(conversation, seen);
  // Conversations end; their lists need not be kept for ever.
  while (given.size > 200) given.delete(given.keys().next().value!);
}
