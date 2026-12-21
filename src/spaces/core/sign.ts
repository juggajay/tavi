// Who is who in a shared workspace: each person's Tavi (or guest) has one Ed25519 signing key, made with Node's own
// crypto. Their id in every workspace is drawn from the public half, so a message's folder, its sender and the key that
// must have signed it all tell the same story. Everything a person writes into a workspace is signed over a canonical
// form (keys in order, no spaces), so a file changed by anyone else no longer checks. Nothing here opens Tavi's data.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

/** A person's signing identity. key: the public key (32 bytes, base64url); secret: the private half (base64url),
 *  kept only in Tavi's secrets (or the guest's own file). */
export type Identity = { id: string; key: string; secret: string; name: string };

export const personIdOf = (key: string) => createHash("sha256").update(Buffer.from(key, "base64url")).digest("hex").slice(0, 20);

export function makeIdentity(name: string): Identity {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" }) as { d: string; x: string };
  return { id: personIdOf(jwk.x), key: jwk.x, secret: jwk.d, name };
}

/** The same JSON whoever writes it: object keys in order, no spaces. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}

const signed = (kind: string, doc: Record<string, unknown>) => {
  const rest = { ...doc };
  delete rest.sig;
  return Buffer.from(`tavi-spaces/1 ${kind}\n${canonical(rest)}`, "utf8");
};

/** The document with its signature (sig) added. */
export function signDoc<T extends Record<string, unknown>>(kind: string, doc: T, me: Identity): T & { sig: string } {
  const key = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: me.secret, x: me.key }, format: "jwk" });
  return { ...doc, sig: sign(null, signed(kind, doc), key).toString("base64url") };
}

/** Whether the document was signed, as this kind, by the holder of this public key. Never throws. */
export function verifyDoc(kind: string, doc: unknown, key: string): boolean {
  try {
    if (!doc || typeof doc !== "object" || typeof (doc as { sig?: unknown }).sig !== "string") return false;
    const raw = Buffer.from(key, "base64url");
    if (raw.length !== 32) return false;
    const pub = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key }, format: "jwk" });
    return verify(null, signed(kind, doc as Record<string, unknown>), pub, Buffer.from((doc as { sig: string }).sig, "base64url"));
  } catch { return false; }
}
