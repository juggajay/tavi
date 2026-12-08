// Key names for pc_keys, read strictly: a name that is not on the list is refused, never guessed at. The screen helper
// has the same list (hands.cs, KeyCode) and refuses anything else too; a test keeps the two lists the same.

export const MODIFIERS = ["ctrl", "alt", "shift", "win"] as const;
/** Every key name the helper knows, in its own spelling. */
export const KEY_NAMES: readonly string[] = [
  ...MODIFIERS,
  "enter", "tab", "esc", "space", "backspace", "delete", "insert", "home", "end", "pageup", "pagedown", "up", "down", "left", "right", "menu",
  ..."abcdefghijklmnopqrstuvwxyz".split(""),
  ..."0123456789".split(""),
  ...Array.from({ length: 24 }, (_, i) => `f${i + 1}`),
  "minus", "plus", "comma", "period", "slash", "semicolon", "quote", "backquote", "leftbracket", "rightbracket", "backslash",
];

/** Other everyday spellings of the same keys. */
const ALIASES: Record<string, string> = {
  control: "ctrl", ctl: "ctrl", windows: "win", escape: "esc", return: "enter", del: "delete", ins: "insert",
  pgup: "pageup", pgdn: "pagedown", spacebar: "space",
  arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right", apps: "menu", contextmenu: "menu",
  "-": "minus", "=": "plus", equals: "plus", ",": "comma", ".": "period", "/": "slash", ";": "semicolon", "'": "quote",
  "`": "backquote", "[": "leftbracket", "]": "rightbracket", "\\": "backslash",
};
const known = new Set(KEY_NAMES);
const isModifier = (k: string) => (MODIFIERS as readonly string[]).includes(k);
export const MAX_COMBOS = 20;

const EXAMPLES = "Use names like ctrl+s, alt+tab, win+r, enter, tab, esc, f5, up, pagedown, several separated by spaces (ctrl+a ctrl+c).";

/** One key name in its own spelling, or null. */
function keyName(raw: string): string | null {
  const k = raw.trim().toLowerCase();
  if (!k) return null;
  const name = ALIASES[k] ?? k;
  return known.has(name) ? name : null;
}

/** "ctrl+s" as ["ctrl", "s"]: modifiers first in a fixed order, then the one key. */
function parseCombo(raw: string): string[] | string {
  const lower = raw.toLowerCase();
  // A "+" key on its own, or at the end ("ctrl++"), is the plus key.
  const parts = lower === "+" ? ["plus"] : lower.endsWith("++") ? [...lower.slice(0, -2).split("+"), "plus"] : lower.split("+");
  if (parts.some((p) => !p.trim())) return `"${raw}" is not a key or shortcut. ${EXAMPLES} Nothing was pressed.`;
  const names: string[] = [];
  for (const p of parts) {
    const name = keyName(p);
    if (!name) return `I don't know the key "${p.trim().slice(0, 30)}". ${EXAMPLES} Nothing was pressed.`;
    if (names.includes(name)) return `"${raw}" names ${name} twice. ${EXAMPLES} Nothing was pressed.`;
    names.push(name);
  }
  const mods = names.filter(isModifier), keys = names.filter((n) => !isModifier(n));
  if (keys.length > 1) return `"${raw}" presses more than one ordinary key at once. Give one key with any of ctrl, alt, shift and win, for example ctrl+shift+s. Nothing was pressed.`;
  if (keys.length === 1 && names[names.length - 1] !== keys[0]) return `In "${raw}" the ordinary key goes last, after ctrl, alt, shift or win (for example ctrl+s). Nothing was pressed.`;
  if (!keys.length && mods.length > 1) return `"${raw}" has no ordinary key. ${EXAMPLES} Nothing was pressed.`;
  if (mods.includes("ctrl") && mods.includes("alt") && (keys[0] === "delete")) return "Only he can press ctrl+alt+delete. Nothing was pressed.";
  return [...MODIFIERS.filter((m) => mods.includes(m)), ...keys];
}

/** "ctrl+a ctrl+c" as [["ctrl","a"],["ctrl","c"]], or plain words saying what is wrong. */
export function parseKeys(raw: string): string[][] | string {
  if (typeof raw !== "string" || !raw.trim()) return `Say which keys to press. ${EXAMPLES} Nothing was pressed.`;
  // Spaces separate shortcuts; a comma after one ("ctrl+a, ctrl+c") is a separator too, but not the comma key itself.
  const tokens = raw.trim().split(/\s+/).map((t) => (t.length > 1 && t.endsWith(",") && !t.endsWith("+,") ? t.slice(0, -1) : t)).filter(Boolean);
  if (tokens.length > MAX_COMBOS) return `That is more than ${MAX_COMBOS} shortcuts at once. Press them in smaller groups. Nothing was pressed.`;
  const combos: string[][] = [];
  for (const t of tokens) {
    const c = parseCombo(t);
    if (typeof c === "string") return c;
    combos.push(c);
  }
  return combos;
}

/** "ctrl+s alt+tab", for the record and the answer. */
export const keysWords = (combos: string[][]) => combos.map((c) => c.join("+")).join(" ");
