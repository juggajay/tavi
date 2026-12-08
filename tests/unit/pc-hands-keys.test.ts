// Key names for pc_keys, read strictly: known names and everyday spellings pass, anything else is refused with words
// that say what will work. The screen helper's own table (hands.cs KeyCode) knows exactly the same names.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { KEY_NAMES, keysWords, MAX_COMBOS, MODIFIERS, parseKeys } from "../../src/hq/pc/hands/keys.js";
import { HANDS_DIR } from "../../src/hq/pc/hands/helper.js";

const ok = (raw: string, want: string[][]) => assert.deepEqual(parseKeys(raw), want, raw);
const no = (raw: string, words: RegExp) => {
  const got = parseKeys(raw);
  assert.equal(typeof got, "string", `refused: ${raw}`);
  assert.match(got as string, words, raw);
  assert.match(got as string, /Nothing was pressed\.$/, `${raw}: says nothing was done`);
};

/* ---------------- the shortcuts a bot needs ---------------- */
ok("ctrl+s", [["ctrl", "s"]]);
ok("alt+tab", [["alt", "tab"]]);
ok("win+r", [["win", "r"]]);
ok("f5", [["f5"]]);
ok("F12", [["f12"]]);
ok("f24", [["f24"]]);
ok("enter", [["enter"]]);
ok("Return", [["enter"]]);
ok("esc", [["esc"]]);
ok("Escape", [["esc"]]);
ok("ctrl+shift+s", [["ctrl", "shift", "s"]]);
ok("shift+ctrl+s", [["ctrl", "shift", "s"]], );
ok("Control+Alt+T", [["ctrl", "alt", "t"]]);
ok("windows+e", [["win", "e"]]);
ok("win", [["win"]]);
ok("alt", [["alt"]]);
ok("ctrl+a ctrl+c", [["ctrl", "a"], ["ctrl", "c"]]);
ok("ctrl+a, ctrl+c", [["ctrl", "a"], ["ctrl", "c"]]);
ok("tab tab tab", [["tab"], ["tab"], ["tab"]]);
ok("pgdn pgup del ins", [["pagedown"], ["pageup"], ["delete"], ["insert"]]);
ok("arrowdown up left right home end", [["down"], ["up"], ["left"], ["right"], ["home"], ["end"]]);
ok("ctrl++", [["ctrl", "plus"]]);
ok("ctrl+-", [["ctrl", "minus"]]);
ok("ctrl+=", [["ctrl", "plus"]]);
ok("ctrl+,", [["ctrl", "comma"]]);
ok(",", [["comma"]]);
ok("+", [["plus"]]);
ok("ctrl+/ ctrl+. ctrl+; ctrl+' ctrl+` ctrl+[ ctrl+] ctrl+\\", [["ctrl", "slash"], ["ctrl", "period"], ["ctrl", "semicolon"], ["ctrl", "quote"], ["ctrl", "backquote"], ["ctrl", "leftbracket"], ["ctrl", "rightbracket"], ["ctrl", "backslash"]]);
ok("shift+f10 apps", [["shift", "f10"], ["menu"]]);
ok("  space  backspace ", [["space"], ["backspace"]]);
assert.equal(keysWords([["ctrl", "s"], ["alt", "tab"]]), "ctrl+s alt+tab");

/* ---------------- anything else is refused, never guessed ---------------- */
no("ctrl+foo", /I don't know the key "foo"\. Use names like ctrl\+s, alt\+tab, win\+r/);
no("f25", /I don't know the key "f25"/);
no("f0", /I don't know the key "f0"/);
no("f01", /I don't know the key "f01"/);
no("numlock", /I don't know the key "numlock"/);
no("capslock", /I don't know the key "capslock"/);
no("printscreen", /I don't know the key "printscreen"/);
no("cmd+s", /I don't know the key "cmd"/);
no("ctrl+é", /I don't know the key "é"/);
no("ctrl+s+", /is not a key or shortcut/);
no("ctrl++s", /is not a key or shortcut/);
no("+s", /is not a key or shortcut/);
no("ctrl+ctrl+s", /names ctrl twice/);
no("ctrl+a+b", /more than one ordinary key/);
no("s+ctrl", /the ordinary key goes last/);
no("ctrl+shift", /has no ordinary key/);
no("ctrl+alt+delete", /^Only he can press ctrl\+alt\+delete\./);
no("ctrl+alt+del", /^Only he can press ctrl\+alt\+delete\./);
no("alt+ctrl+delete", /^Only he can press ctrl\+alt\+delete\./);
no("", /Say which keys to press/);
no("   ", /Say which keys to press/);
no(Array(MAX_COMBOS + 1).fill("tab").join(" "), /more than 20 shortcuts at once/);
ok(Array(MAX_COMBOS).fill("tab").join(" "), Array(MAX_COMBOS).fill(["tab"]));
// The refusal names only a short piece of what was sent.
assert.ok((parseKeys(`ctrl+${"x".repeat(200)}`) as string).length < 300);

/* ---------------- the helper knows exactly the same names ---------------- */
const cs = readFileSync(path.join(HANDS_DIR, "hands.cs"), "utf8");
const keyCode = /public static int KeyCode\(string name\)\s*\{([\s\S]*?)\n        \}\n/.exec(cs)?.[1] ?? "";
assert.ok(keyCode.includes("switch (name)"), "found the helper's KeyCode table");
const helperNames = [...keyCode.matchAll(/case "([^"]+)":/g)].map((m) => m[1]).sort();
const ranged = (n: string) => /^[a-z0-9]$/.test(n) || /^f([1-9]|1[0-9]|2[0-4])$/.test(n);
assert.deepEqual(helperNames, KEY_NAMES.filter((n) => !ranged(n)).sort(), "the named keys match, one for one");
assert.match(keyCode, /name\[0\] >= 'a' && name\[0\] <= 'z'\) return 0x41/, "letters a to z");
assert.match(keyCode, /name\[0\] >= '0' && name\[0\] <= '9'\) return 0x30/, "digits 0 to 9");
assert.match(keyCode, /n >= 1 && n <= 24/, "f1 to f24");
assert.equal(KEY_NAMES.filter(ranged).length, 26 + 10 + 24);
assert.equal(new Set(KEY_NAMES).size, KEY_NAMES.length, "no name twice");
for (const m of MODIFIERS) assert.ok(helperNames.includes(m), `the helper knows ${m}`);

console.log("pc-hands-keys: ok");
