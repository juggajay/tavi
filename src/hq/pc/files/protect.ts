// Places that stay closed even while he has opened access to his PC. Built only from environment variables, Tavi's own
// folders and well-known folder and file names: never from anyone's user name. The path given is the real one (Windows
// has already resolved junctions, links and 8.3 short names); anything that is still not a plain path on a drive (a
// network place, a device, a hidden stream, a short name) is refused as well, in case a caller did not resolve it.
//
// Three strengths: closed (never looked at or changed), looked at but never changed (Windows, Program Files, Tavi's own
// program, the Startup folder), and never changed as a whole (a drive, the Users folder, his user folder and its usual
// folders themselves; what is inside them may change).
import path from "node:path";
import type { Protect } from "../contract.js";
import { earlier } from "../../../shared/earlier.js";
import type { Env } from "./drivers.js";

/** Tavi's own folders on this PC: its data (closed) and its program (looked at, never changed). */
export type TaviPlaces = { data: string[]; program: string[] };
type Rule = { at: string; words: string };

const AFTER = "so it stays closed, even with access open.";
export const PROTECT_WORDS = {
  tavi: "Tavi's own data (its settings, keys and the safety switch) stays closed, even with access open.",
  browser: (n: string) => `${n} holds a browser's saved passwords, cookies or sign-ins, ${AFTER} He can open the browser himself.`,
  vault: (n: string) => `${n} is a password store, ${AFTER}`,
  keys: (n: string) => `${n} holds keys or sign-ins, ${AFTER}`,
  ai: (n: string) => `${n} holds the AI apps' sign-ins, ${AFTER}`,
  windows: (n: string) => `${n} holds Windows' saved passwords and keys, ${AFTER}`,
  readOnly: (n: string) => `${n} can be looked at but never changed, even with access open.`,
  whole: (n: string) => `${n} can't be changed as a whole (moved, deleted or written over). Name what inside it should change.`,
  plain: "That is not a plain place on this PC's drives (a network place, a device, a hidden stream or a short name), so it stays closed. Give the full path, like C:\\Users\\...\\Documents\\Quote.docx.",
};

/* ---------------- well-known names, matched anywhere in a path ---------------- */

const BROWSER_NAMES = ["user data", "login data", "login data for account", "web data", "local state", "logins.json", "key3.db", "key4.db", "signons.sqlite", "cookies.sqlite", "formhistory.sqlite"];
const BROWSER_PAIRS: [string, string][] = [["mozilla", "firefox"], ["firefox", "profiles"], ["thunderbird", "profiles"], ["librewolf", "profiles"], ["waterfox", "profiles"], ["opera software", "opera stable"], ["opera software", "opera gx stable"]];
const BROWSER_PATTERNS = [/\.default(-[a-z-]+)?$/]; // a Firefox or Thunderbird profile folder
const VAULT_NAMES = ["keepass", "keepassxc", "bitwarden", "1password"];
const VAULT_PATTERNS = [/\.(kdbx|kdb|psafe3|opvault|agilekeychain|1pux|1pif|keychain)$/];
const KEY_NAMES = [".ssh", ".aws", ".azure", ".kube", ".docker", ".gnupg", "gnupg", ".git-credentials", ".netrc", "_netrc", ".npmrc", ".pypirc", ".vault-token", "credentials.json", "secret-local", "secret-relay"];
const KEY_PAIRS: [string, string][] = [[".config", "gcloud"]];
const KEY_PATTERNS = [/^\.env(\..*)?$/, /\.env$/, /^id_(rsa|dsa|ecdsa|ed25519)/, /\.(pem|key|pfx|p12|ppk|jks|keystore|ovpn)$/, /^client_secret.*\.json$/];
const AI_NAMES = [".codex", ".claude", ".claude.json", "anthropicclaude"];
const WINDOWS_PAIRS: [string, string][] = [["microsoft", "credentials"], ["microsoft", "protect"], ["microsoft", "vault"], ["system32", "config"]];
const WINDOWS_PATTERNS = [/^ntuser\.(dat|ini|pol)/, /^usrclass\.dat/];
const TAVI_NAMES = ["data-v3"];

/** Every name and pattern above, for the command deny list and for tests (no user name can be among them). */
export const PROTECTED_NAMES = [...BROWSER_NAMES, ...VAULT_NAMES, ...KEY_NAMES, ...AI_NAMES, ...TAVI_NAMES, ...[...BROWSER_PAIRS, ...KEY_PAIRS, ...WINDOWS_PAIRS].map((p) => p.join("\\"))];

const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$|clock\$)(\..*)?$/i;
/**
 * One part of a path: a plain name Windows would not quietly change, not a device, not a stream, and (unless shortOk,
 * for a path as asked, before Windows resolves it) not an 8.3 short name.
 */
export function plainName(s: string, shortOk = false): boolean {
  if (!s || s.length > 255 || s === "." || s === "..") return false;
  if (/[\u0000-\u001f<>:"/\\|?*]/.test(s)) return false;
  if (/[. ]$/.test(s)) return false;
  if (DEVICE.test(s.trim())) return false;
  if (!shortOk && /~\d+(\.[^.]*)?$/.test(s)) return false; // NAME~1 or NAME~1.EXT: an 8.3 short name
  return true;
}

/** A drive path ("D:\\Jobs\\file.txt") in Windows' own form, no trailing backslash (but "D:\\"), or null if it is not plain. */
export function plainReal(real: string): string | null {
  if (typeof real !== "string" || !/^[a-zA-Z]:[\\/]/.test(real)) return null;
  const p = path.win32.resolve(real);
  if (!/^[a-zA-Z]:\\/.test(p)) return null;
  const parts = p.slice(3).split("\\").filter(Boolean);
  if (!parts.every((s) => plainName(s))) return null;
  return p.length > 3 ? p.replace(/\\+$/, "") : p;
}

const lower = (p: string) => (p.length > 3 ? p.replace(/\\+$/, "") : p).toLowerCase();
const under = (p: string, at: string) => p === at || p.startsWith(at.endsWith("\\") ? at : at + "\\");
/** An absolute folder from an environment variable or Tavi, in the form the check compares; null when unusable. */
function folder(p: string | undefined, ...more: string[]): string | null {
  if (!p || !/^[a-zA-Z]:[\\/]/.test(p)) return null;
  return lower(path.win32.resolve(p, ...more));
}

/** The places, worked out from these environment variables and Tavi's folders. Exposed for tests and the notes. */
export function protectedPlaces(env: Env, tavi: TaviPlaces) {
  const home = env.USERPROFILE;
  const appData = env.APPDATA, local = env.LOCALAPPDATA, programData = env.ProgramData ?? env.PROGRAMDATA;
  const closed: Rule[] = [];
  const add = (list: Rule[], at: string | null, words: string) => { if (at && !list.some((r) => r.at === at)) list.push({ at, words }); };
  for (const d of tavi.data) add(closed, folder(d), PROTECT_WORDS.tavi);
  add(closed, folder(local, "Tavi"), PROTECT_WORDS.tavi);
  add(closed, folder(local, earlier.folder), PROTECT_WORDS.tavi);
  add(closed, folder(appData, "Claude"), PROTECT_WORDS.ai("The Claude app's folder"));
  add(closed, folder(appData, "Mozilla"), PROTECT_WORDS.browser("Mozilla's folder"));
  add(closed, folder(local, "Mozilla"), PROTECT_WORDS.browser("Mozilla's folder"));
  const readOnly: Rule[] = [];
  for (const w of [env.SystemRoot, env.windir]) add(readOnly, folder(w), PROTECT_WORDS.readOnly("Windows' own folder"));
  for (const p of [env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432]) add(readOnly, folder(p), PROTECT_WORDS.readOnly("Program Files"));
  for (const d of tavi.program) add(readOnly, folder(d), PROTECT_WORDS.readOnly("Tavi's own program"));
  add(readOnly, folder(local, "Programs", "Tavi"), PROTECT_WORDS.readOnly("Tavi's own program"));
  add(readOnly, folder(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup"), PROTECT_WORDS.readOnly("The Startup folder"));
  add(readOnly, folder(programData, "Microsoft", "Windows", "Start Menu", "Programs", "StartUp"), PROTECT_WORDS.readOnly("The Startup folder"));
  const whole: Rule[] = [];
  if (home) {
    add(whole, folder(path.win32.dirname(home)), PROTECT_WORDS.whole("The Users folder"));
    add(whole, folder(home), PROTECT_WORDS.whole("His whole user folder"));
    for (const n of ["AppData", "Desktop", "Documents", "Downloads", "Pictures", "Music", "Videos", "OneDrive"]) add(whole, folder(home, n), PROTECT_WORDS.whole(`His ${n} folder`));
  }
  for (const w of [appData, local, env.OneDrive]) add(whole, folder(w), PROTECT_WORDS.whole(`The folder ${w ? path.win32.basename(w) : ""}`));
  return { closed, readOnly, whole };
}

/** The first well-known protected name in these parts (original capitals kept for the words), or null. */
function byName(parts: string[]): string | null {
  const low = parts.map((p) => p.toLowerCase());
  for (let i = 0; i < low.length; i++) {
    const n = low[i], shown = parts[i], next = low[i + 1];
    const pair = (pairs: [string, string][]) => next !== undefined && pairs.some(([a, b]) => a === n && b === next);
    if (BROWSER_NAMES.includes(n) || BROWSER_PATTERNS.some((re) => re.test(n))) return PROTECT_WORDS.browser(shown);
    if (pair(BROWSER_PAIRS)) return PROTECT_WORDS.browser(`${shown}\\${parts[i + 1]}`);
    if (VAULT_NAMES.includes(n) || VAULT_PATTERNS.some((re) => re.test(n))) return PROTECT_WORDS.vault(shown);
    if (KEY_NAMES.includes(n) || KEY_PATTERNS.some((re) => re.test(n))) return PROTECT_WORDS.keys(shown);
    if (pair(KEY_PAIRS)) return PROTECT_WORDS.keys(`${shown}\\${parts[i + 1]}`);
    if (AI_NAMES.includes(n)) return PROTECT_WORDS.ai(shown);
    if (pair(WINDOWS_PAIRS)) return PROTECT_WORDS.windows(`${shown}\\${parts[i + 1]}`);
    if (WINDOWS_PATTERNS.some((re) => re.test(n))) return PROTECT_WORDS.windows(shown);
    if (TAVI_NAMES.includes(n)) return PROTECT_WORDS.tavi;
  }
  return null;
}

/** The check every pc tool asks (through pcProtect) before it looks at or changes anything. */
export function protectFor(env: Env, tavi: TaviPlaces): Protect {
  const { closed, readOnly, whole } = protectedPlaces(env, tavi);
  return (real, write) => {
    const p = plainReal(real);
    if (!p) return PROTECT_WORDS.plain;
    const low = lower(p);
    for (const r of closed) if (under(low, r.at)) return r.words;
    const named = byName(p.slice(3).split("\\").filter(Boolean));
    if (named) return named;
    if (!write) return null;
    for (const r of readOnly) if (under(low, r.at)) return r.words;
    if (low.length <= 3) return PROTECT_WORDS.whole("A whole drive");
    for (const r of whole) if (low === r.at) return r.words;
    return null;
  };
}
