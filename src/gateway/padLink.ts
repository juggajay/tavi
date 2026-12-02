// Pictures of the sketch pad as the owner's own screen is drawing it.
//
// Two ways one is made, and one rule for both. A bot's read_pad or change_pad asks the device that has the pad open to
// paint its canvas to a picture and post it back, and waits a few seconds for it. The owner's Show button posts one
// without being asked, for the bot he is working with. The rule: a picture of the pad is his screen. It is held in
// memory only for as long as it takes to hand it to the bot, is never written to a file, never logged, and is dropped
// when it has been given, replaced or left waiting too long.
import { randomBytes } from "node:crypto";
import { bus } from "../events.js";

export type PadPicture = { kind: "screen" | "whole"; data: Buffer; mime: "image/png" | "image/jpeg" };
export type PadPictures = { session: string; revision: number; pictures: PadPicture[] };
type Waiter = { client: string; got: Map<number, PadPicture>; session: string; revision: number; done: (p: PadPictures | null) => void };
const waiting = new Map<string, Waiter>();

/** How long a tool waits for the device's picture before answering without one. */
export const PAD_PICTURE_WAIT_MS = 4000;
export const MAX_PAD_PICTURE_BYTES = 6 * 1024 * 1024;

/** Which kind of picture these bytes are, by their first bytes; anything else is refused. */
export function padPictureKind(b: Buffer): PadPicture["mime"] | null {
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  return null;
}

/** Ask the device with the pad open for its pictures. Null when it did not answer in time. */
export function askPadPictures(clientId: string, ms = PAD_PICTURE_WAIT_MS): Promise<PadPictures | null> {
  const req = `pad_${randomBytes(8).toString("hex")}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { waiting.delete(req); resolve(null); }, ms);
    waiting.set(req, { client: clientId, got: new Map(), session: "", revision: 0, done: (p) => { clearTimeout(timer); waiting.delete(req); resolve(p); } });
    bus.emit("surface", { client_id: clientId, cmd: { cmd: "pad_picture", req } });
  });
}

/** One picture arrived. False when nobody is waiting for it (too late, or made up). */
export function deliverPadPicture(req: string, o: { n: number; of: number; kind: string; session: string; revision: number }, data: Buffer): boolean {
  const w = waiting.get(req), mime = padPictureKind(data);
  if (!w || !mime || !Number.isInteger(o.n) || !Number.isInteger(o.of) || o.of < 1 || o.of > 2 || o.n < 0 || o.n >= o.of || !Number.isInteger(o.revision) || o.revision < 0) return false;
  if (o.kind !== "screen" && o.kind !== "whole") return false;
  w.got.set(o.n, { kind: o.kind, data, mime }); w.session = o.session.slice(0, 64); w.revision = o.revision;
  if (w.got.size === o.of) w.done({ session: w.session, revision: w.revision, pictures: [...w.got.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]) });
  return true;
}

/* ---------- Show: his screen, sent by him ---------- */

type Shown = { id: string; data: Buffer; mime: PadPicture["mime"]; at: number };
/** Only the newest one waits: showing again replaces the last. */
let shown: Shown | null = null;
/** A shown picture nobody has collected goes after this long. */
export const SHOWN_KEPT_MS = 10 * 60_000;

export function keepShown(data: Buffer, now = Date.now()): { id: string } | null {
  const mime = padPictureKind(data);
  if (!mime) return null;
  shown = { id: `pad_${randomBytes(8).toString("hex")}`, data, mime, at: now };
  return { id: shown.id };
}
/** The picture he showed and no bot has had yet, if it is still fresh. */
export function shownWaiting(now = Date.now()): Shown | null {
  if (shown && now - shown.at > SHOWN_KEPT_MS) shown = null;
  return shown;
}
/** The bot has it (or the pad closed): let it go. */
export function forgetShown(id?: string) {
  if (!id || shown?.id === id) shown = null;
}
