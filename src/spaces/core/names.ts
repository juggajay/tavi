// Names in a shared workspace (src/spaces, 21 December 2026): a person's first name, a workspace's name, and the folder a
// workspace's name becomes on his disk. A workspace's name and a person's name can come from the other person's PC (in
// the invite, in the members record), so every one is cleaned and checked here before it is shown, kept or made into a
// folder. Nothing is imported: the guest script (scripts/tavi-spaces.mjs) loads this without opening any Tavi's data.

/** A person's first name: letters (and space, full stop, apostrophe, dash), up to 40, as the company line's store has. */
export const FIRST_NAME = /^\p{L}[\p{L} .'-]{0,39}$/u;
/** A workspace's name: letters and numbers with a little punctuation, up to 60. */
const SPACE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .,'&()+-]{0,59}$/u;
/** Folder names Windows keeps for devices, with or without an extension. */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

const tidy = (raw: string) => raw.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();

/** His first name as given, tidied, or null when it is not a first name. */
export function cleanFirstName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = tidy(raw);
  return FIRST_NAME.test(name) ? name : null;
}

/** A workspace's name as he gave it (or as it came in an invite), tidied: characters a name cannot have are dropped,
 *  trailing dots and spaces go, and it is cut to 60. Null when nothing usable is left. */
export function cleanSpaceName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let name = tidy(raw).replace(/[^\p{L}\p{N} .,'&()+-]/gu, " ").replace(/\s+/g, " ").trim();
  name = name.replace(/^[^\p{L}\p{N}]+/u, "").slice(0, 60).replace(/[. ]+$/, "");
  return SPACE_NAME.test(name) ? name : null;
}

/** The folder a workspace's name becomes: its cleaned name, never a name Windows keeps for itself. */
export function folderNameFor(name: string): string {
  const clean = cleanSpaceName(name) ?? "Shared workspace";
  const base = clean.replace(/[. ]+$/, "");
  return RESERVED.test(base) ? `${base} workspace` : base;
}

/** A person's id in a workspace: the first 20 hex of the sha256 of their public signing key (sign.ts personIdOf). */
export const PERSON_ID = /^[a-f0-9]{20}$/;
/** A workspace's id, which is also its folder's id in the sync program. */
export const SPACE_ID = /^ws-[a-f0-9]{20}$/;
/** A message's id: the same form as the company line's, so the loop and reply_to need no change. */
export const MESSAGE_ID = /^msg_[a-f0-9]{16}$/;
/** A sync program device id: eight groups of seven capital letters and numbers. */
export const DEVICE_ID = /^[A-Z0-9]{7}(?:-[A-Z0-9]{7}){7}$/;
/** The most words one message carries. */
export const MAX_WORDS = 4000;
/** The most people in one workspace, him included. */
export const MAX_PEOPLE = 8;
