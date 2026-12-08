// Words a command may not contain. A speed bump, not a wall: it stops an honest mistake or a careless copy of planted
// text, and it says why. It cannot stop a command that builds these words while it runs (see docs/v3/NOTES.md).
// Tavi's own addresses (its ports, the gateway's real one included, and this PC's own Tailscale name and addresses) are
// asked of ../own.ts, the one place that knows them.
import { PROTECTED_NAMES } from "../files/protect.js";
import { taviMention } from "../own.js";

type Deny = { re: RegExp; what: string; why: string };
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A name standing on its own: not part of a longer word, with either slash between its parts. */
const word = (name: string) => new RegExp(`(^|[^\\w.-])${name.split("\\").map(escape).join("[\\\\/]")}($|[^\\w-])`, "i");

export const DENY: Deny[] = [
  ...PROTECTED_NAMES.map((n) => ({ re: word(n), what: n, why: "a protected place (keys, passwords, sign-ins or Tavi's own data)" })),
  { re: /(^|[^\w.$-])\.env($|[^\w-]|\.)/i, what: ".env", why: "a file of keys" },
  { re: /\.(kdbx|kdb)\b/i, what: "a password store file", why: "a protected place" },
  { re: /(^|[^\w-])id_(rsa|dsa|ecdsa|ed25519)/i, what: "a key file", why: "a protected place" },
  { re: /pin\.json/i, what: "pin.json", why: "the safety switch's PIN" },
  { re: /npm(\.cmd)?\s+(run\s+)?guard\b|src[\\/]guard\b/i, what: "the safety switch", why: "the safety switch, which only he works" },
  { re: /(^|[^\w-])wsl(\.exe)?($|[^\w-])|\\\\wsl(\$|\.localhost)/i, what: "wsl", why: "the bots' own Linux space" },
  { re: /(^|[^\w-])cmdkey(\.exe)?($|[^\w-])/i, what: "cmdkey", why: "Windows' saved passwords" },
  { re: /(^|\s)[-/](e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)(\s|:|$)/i, what: "-EncodedCommand", why: "a hidden command, which can't be checked" },
  { re: /frombase64string/i, what: "FromBase64String", why: "hidden text, which can't be checked" },
  { re: /(^|[^\w-])iex($|[^\w-])|invoke-expression/i, what: "Invoke-Expression (iex)", why: "running text as a command, which can't be checked" },
];

/** The first thing in a command it may not contain, or null. */
export function denied(command: string): { what: string; why: string } | null {
  for (const d of DENY) if (d.re.test(command)) return { what: d.what, why: d.why };
  return taviMention(command);
}
