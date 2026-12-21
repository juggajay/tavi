// The invite code and the hello it opens (src/spaces, 21 December 2026). The code is 26 characters, 130 random bits,
// from an alphabet with no 0, O, 1 or I, shown in groups; case, spaces and dashes are ignored when it is read back. It
// is a bearer secret: whoever holds it can answer the invite, once, for 24 hours. From it come (HKDF) a mailbox topic and
// a key; the offer and the answer are sealed with that key (AES-256-GCM), so the mailbox only ever sees sealed bytes and
// a wrong code learns nothing. When the mailbox cannot be reached, the same sealed offer and answer are carried by the
// people themselves as a long invite code and a reply code. Nothing here opens Tavi's data.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { cleanFirstName, cleanSpaceName, DEVICE_ID, PERSON_ID, SPACE_ID } from "./names.js";
import { personIdOf } from "./sign.js";

export const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const CODE_LENGTH = 26;
export const INVITE_HOURS = 24;
const LONG = "TVI1.";
const REPLY = "TVR1.";

/** A new invite code: 130 bits from crypto.randomBytes, 26 characters. */
export function makeCode(): string {
  const bytes = randomBytes(17);
  let bits = 0n;
  for (const b of bytes) bits = (bits << 8n) | BigInt(b);
  bits >>= 6n; // 136 bits drawn, 130 kept
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i++) { out = ALPHABET[Number(bits & 31n)] + out; bits >>= 5n; }
  return out;
}
/** The code as shown to him: groups of five and four, joined by dashes. */
export const showCode = (code: string) => [code.slice(0, 5), code.slice(5, 10), code.slice(10, 14), code.slice(14, 18), code.slice(18, 22), code.slice(22)].join("-");
/** The code as given back, case, spaces and dashes ignored; null when it is not a code. */
export function readCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.toUpperCase().replace(/[\s-]+/g, "");
  return code.length === CODE_LENGTH && [...code].every((c) => ALPHABET.includes(c)) ? code : null;
}
/** Whether his own words hold this code (or long code): spaces, line breaks and dashes ignored, case too for a short code. */
export function codeIn(said: string | undefined, given: string): boolean {
  if (!said) return false;
  const flat = said.replace(/[\s​]+/g, "");
  if (given.startsWith(LONG) || given.startsWith(REPLY)) return flat.includes(given.replace(/\s+/g, ""));
  const code = readCode(given);
  return !!code && flat.toUpperCase().replace(/-/g, "").includes(code);
}

/** What a code opens: its mailbox topic, the key that seals the hello, and the hash kept on the inviter's side. */
export function fromCode(code: string): { topic: string; key: Buffer; hash: string } {
  const ikm = Buffer.from(code, "utf8");
  const salt = Buffer.from("tavi-spaces/1", "utf8");
  return {
    topic: Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("mailbox topic", "utf8"), 20)).toString("hex"),
    key: Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("seal key", "utf8"), 32)),
    hash: createHash("sha256").update(ikm).digest("hex"),
  };
}

type Kind = "offer" | "answer";
/** Sealed text: base64url of iv, tag and the sealed JSON, bound to its kind. */
export function seal(kind: Kind, value: unknown, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(`tavi-spaces/1 ${kind}`, "utf8"));
  const body = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
}
/** The sealed value, or null when it is not one of this kind sealed with this key. Never throws. */
export function open(kind: Kind, text: unknown, key: Buffer): unknown {
  try {
    if (typeof text !== "string" || text.length > 8000) return null;
    const raw = Buffer.from(text.trim(), "base64url");
    if (raw.length < 29) return null;
    const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(`tavi-spaces/1 ${kind}`, "utf8"));
    d.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8"));
  } catch { return null; }
}

/** What the inviter offers: the workspace, and how to reach and know him. */
export type Offer = { t: "offer"; v: 1; invite: string; workspace: { id: string; name: string }; from: { id: string; name: string; device: string; key: string }; expires_at: string };
/** What the person invited answers: how to reach and know him. */
export type Answer = { t: "answer"; v: 1; invite: string; workspace: string; from: { id: string; name: string; device: string; key: string } };

const person = (p: unknown) => {
  const o = p as { id?: unknown; name?: unknown; device?: unknown; key?: unknown } | null;
  if (!o || typeof o.key !== "string" || typeof o.device !== "string" || !DEVICE_ID.test(o.device)) return null;
  const name = cleanFirstName(o.name);
  if (!name || Buffer.from(o.key, "base64url").length !== 32 || o.id !== personIdOf(o.key) || !PERSON_ID.test(o.id)) return null;
  return { id: o.id, name, device: o.device, key: o.key };
};
/** An offer that checks (its parts well formed, its name cleaned), or null. */
export function checkOffer(v: unknown): Offer | null {
  const o = v as Partial<Offer> | null;
  if (!o || o.t !== "offer" || o.v !== 1 || typeof o.invite !== "string" || !/^[a-f0-9]{16}$/.test(o.invite)) return null;
  const from = person(o.from);
  const name = cleanSpaceName(o.workspace?.name);
  if (!from || !name || typeof o.workspace?.id !== "string" || !SPACE_ID.test(o.workspace.id) || typeof o.expires_at !== "string" || Number.isNaN(Date.parse(o.expires_at))) return null;
  return { t: "offer", v: 1, invite: o.invite, workspace: { id: o.workspace.id, name }, from, expires_at: o.expires_at };
}
/** An answer that checks, or null. */
export function checkAnswer(v: unknown): Answer | null {
  const o = v as Partial<Answer> | null;
  if (!o || o.t !== "answer" || o.v !== 1 || typeof o.invite !== "string" || !/^[a-f0-9]{16}$/.test(o.invite) || typeof o.workspace !== "string" || !SPACE_ID.test(o.workspace)) return null;
  const from = person(o.from);
  return from ? { t: "answer", v: 1, invite: o.invite, workspace: o.workspace, from } : null;
}

/** The long invite code: the code itself and the sealed offer, for when the mailbox cannot be reached. */
export const longCode = (code: string, sealedOffer: string) => `${LONG}${code}.${sealedOffer}`;
/** The code and sealed offer inside a long invite code, or null. */
export function readLongCode(raw: string): { code: string; sealed: string } | null {
  const flat = raw.replace(/\s+/g, "");
  if (!flat.startsWith(LONG)) return null;
  const [code, sealed] = flat.slice(LONG.length).split(".");
  return readCode(code) && sealed ? { code: readCode(code)!, sealed } : null;
}
/** The reply code the person invited sends back by hand: the sealed answer. */
export const replyCode = (sealedAnswer: string) => `${REPLY}${sealedAnswer}`;
export const readReplyCode = (raw: string) => { const flat = raw.replace(/\s+/g, ""); return flat.startsWith(REPLY) && flat.length > REPLY.length ? flat.slice(REPLY.length) : null; };
export const isLongCode = (raw: string) => raw.replace(/\s+/g, "").startsWith(LONG);
export const isReplyCode = (raw: string) => raw.replace(/\s+/g, "").startsWith(REPLY);
