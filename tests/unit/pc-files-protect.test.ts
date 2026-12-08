// The protected places: what stays closed even with access open, what can be looked at but never changed, what can't be
// changed as a whole; built only from environment variables, Tavi's folders and well-known names (no user name in it);
// and the forms of path refused before anything is touched. No file is touched here except this test's own folder and
// the source files of the pc tools (read to check no user name is written in them).
import "../isolate.js";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { ENV, fs, HOME, REPO, TAVI, TMP } from "./pc-files-kit.js";
import { pcProtect } from "../../src/hq/pc/contract.js";
import { pcFileTools, taviPlaces, TAVI_ROOT } from "../../src/hq/pc/files/index.js";
import { askedPath } from "../../src/hq/pc/files/paths.js";
import { plainReal, PROTECTED_NAMES, protectedPlaces, protectFor } from "../../src/hq/pc/files/protect.js";
import { DATA_DIR } from "../../src/store/db.js";

const protect = protectFor(ENV, TAVI);
const at = (...p: string[]) => path.join(HOME, ...p);
const closed = (p: string, words: RegExp) => {
  for (const write of [false, true]) {
    const why = protect(p, write);
    assert.ok(why, `${p} is closed (${write ? "change" : "look"})`);
    assert.match(why, words, p);
  }
};
const readOnly = (p: string, words: RegExp) => {
  assert.equal(protect(p, false), null, `${p} can be looked at`);
  assert.match(protect(p, true) ?? "", words, `${p} is never changed`);
};
const open = (p: string) => { assert.equal(protect(p, false), null, p); assert.equal(protect(p, true), null, p); };

// ---- closed, even with access open: and the words name the place ----
closed(path.join(TMP, "tavi", "data-v3", "guard", "pin.json"), /^Tavi's own data/);
closed(path.join(TMP, "tavi", "data", "harness.db"), /^Tavi's own data/);
closed(at("Old copy", "data-v3", "secrets"), /^Tavi's own data/);
closed(at("AppData", "Local", "Tavi", "settings.json"), /^Tavi's own data/);
closed(at("AppData", "Local", "Google", "Chrome", "User Data", "Default", "Login Data"), /^User Data holds a browser's saved passwords, cookies or sign-ins, so it stays closed, even with access open\. He can open the browser himself\.$/);
closed(at("AppData", "Local", "Microsoft", "Edge", "User Data"), /^User Data holds a browser's/);
closed(at("AppData", "Roaming", "Mozilla", "Firefox", "Profiles", "ab12cd.default-release", "logins.json"), /browser's saved passwords/);
closed(at("AppData", "Roaming", "Thunderbird", "Profiles", "x1.default"), /Thunderbird\\Profiles holds a browser's/);
closed(at("AppData", "Roaming", "Opera Software", "Opera Stable", "Cookies"), /Opera Software\\Opera Stable/);
closed(at("Backup", "Login Data"), /Login Data holds a browser's/);
closed(at("Documents", "Passwords.kdbx"), /^Passwords\.kdbx is a password store/);
closed(at("AppData", "Roaming", "KeePass", "KeePass.config.xml"), /^KeePass is a password store/);
closed(at("AppData", "Roaming", "Bitwarden", "data.json"), /^Bitwarden is a password store/);
closed(at("AppData", "Local", "1Password", "data"), /^1Password is a password store/);
closed(at(".ssh", "id_rsa"), /^\.ssh holds keys or sign-ins, so it stays closed, even with access open\.$/);
closed(at(".ssh"), /^\.ssh holds keys/);
for (const n of [".aws", ".azure", ".kube", ".docker", ".gnupg", ".git-credentials"]) closed(at(n), new RegExp(`^\\${n} holds keys`));
closed(at(".config", "gcloud", "credentials.db"), /^\.config\\gcloud holds keys/);
closed(at("Projects", "site", ".env"), /^\.env holds keys/);
closed(at("Projects", "site", ".env.local"), /^\.env\.local holds keys/);
closed(at("Projects", "prod.env"), /^prod\.env holds keys/);
closed(at("Documents", "id_ed25519"), /holds keys/);
closed(at("Documents", "server.pem"), /holds keys/);
closed(at(".codex", "auth.json"), /^\.codex holds the AI apps' sign-ins/);
closed(at(".claude", "settings.json"), /^\.claude holds the AI apps' sign-ins/);
closed(at(".claude.json"), /^\.claude\.json holds the AI apps'/);
closed(at("AppData", "Roaming", "Claude", "config.json"), /^The Claude app's folder holds the AI apps'/);
closed(at("AppData", "Local", "AnthropicClaude", "app.exe"), /AI apps' sign-ins/);
closed(at("AppData", "Roaming", "Microsoft", "Credentials", "ABC"), /^Microsoft\\Credentials holds Windows' saved passwords and keys/);
closed(at("AppData", "Roaming", "Microsoft", "Protect", "S-1-5"), /^Microsoft\\Protect holds Windows'/);
closed(at("AppData", "Local", "Microsoft", "Vault"), /^Microsoft\\Vault holds Windows'/);
closed(path.join(TMP, "Windows", "System32", "config", "SAM"), /^System32\\config holds Windows'/);
closed(at("NTUSER.DAT"), /NTUSER\.DAT holds Windows'/);

// ---- looked at, never changed ----
readOnly(path.join(TMP, "Windows", "notepad.exe"), /^Windows' own folder can be looked at but never changed/);
readOnly(path.join(TMP, "Program Files", "Example App", "app.exe"), /^Program Files can be looked at but never changed/);
readOnly(path.join(TMP, "Program Files (x86)", "Old App"), /^Program Files/);
readOnly(path.join(TMP, "tavi", "src", "gateway", "server.ts"), /^Tavi's own program can be looked at but never changed/);
readOnly(at("AppData", "Local", "Programs", "Tavi", "Tavi.exe"), /^Tavi's own program/);
readOnly(at("AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "run.lnk"), /^The Startup folder can be looked at but never changed/);
readOnly(path.join(TMP, "ProgramData", "Microsoft", "Windows", "Start Menu", "Programs", "StartUp"), /^The Startup folder/);

// ---- never changed as a whole, but what is inside them may change ----
readOnly("C:\\", /^A whole drive can't be changed as a whole/);
readOnly(HOME, /^His whole user folder can't be changed as a whole/);
readOnly(TMP, /^The Users folder can't be changed as a whole/);
for (const n of ["Documents", "Desktop", "Downloads", "Pictures", "AppData"]) readOnly(at(n), new RegExp(`^His ${n} folder can't be changed as a whole`));
for (const p of [at("Documents", "Quotes"), at("Documents", "Quote v2.docx"), at("Desktop", "photo.jpg"), at("AppData", "Roaming", "Example App", "settings.ini"), at("Projects", "environment.txt"), at("Projects", ".venv", "x")]) open(p);
open(path.join(TMP, "Windows-tools", "x.txt"));

// ---- forms that are never a plain place on a drive ----
for (const p of ["\\\\server\\share\\x.txt", "\\\\?\\C:\\Windows", "\\\\.\\PhysicalDrive0", "\\\\wsl$\\Ubuntu\\home", "//?/C:/x", "Documents\\x.txt", "x.txt", at("ok.txt:hidden"), at("ok.txt::$DATA"),
  at("CON"), at("nul.txt"), at("COM1"), at("LPT9.log"), at("CONIN$"), at("trailing."), at("trailing "), at("DOCUME~1", "x.txt"), at("Passwo~1.kdb"), at("a?b"), at("a*b"), at("a<b"), "C:relative", ""]) {
  assert.match(protect(p, false) ?? "", /^That is not a plain place on this PC's drives/, JSON.stringify(p));
}
assert.equal(plainReal("C:/Users/you/./Docs/../Docs/a.txt"), "C:\\Users\\you\\Docs\\a.txt");

// ---- a path as asked: full, ~, or inside his user folder; network, device, stream, drive-relative forms refused ----
assert.deepEqual(askedPath("Documents\\Quotes", HOME), { full: at("Documents", "Quotes") });
assert.deepEqual(askedPath("~/Documents/Quotes", HOME), { full: at("Documents", "Quotes") });
assert.deepEqual(askedPath("", HOME), { full: HOME });
assert.deepEqual(askedPath(`"${at("A b.txt")}"`, HOME), { full: at("A b.txt") });
assert.deepEqual(askedPath("DOCUME~1\\x.txt", HOME), { full: at("DOCUME~1", "x.txt") }, "a short name as asked is resolved by Windows, then checked");
for (const p of ["\\\\server\\share", "\\\\?\\C:\\Windows\\win.ini", "\\\\.\\C:", "//server/share", "C:Windows", "\\Windows\\win.ini", "/Windows", "Documents\\ok.txt:hidden", "Documents\\CON", "Documents\\nul.txt", "a<b", "a|b", "what?", "*.txt", "trailing.\\x", "x".repeat(1001)]) {
  const r = askedPath(p, HOME);
  assert.ok("why" in r, JSON.stringify(p).slice(0, 60));
}

// ---- built from environment variables and well-known names only: no user name anywhere ----
const me = [userInfo().username, process.env.USERNAME].filter((u): u is string => !!u && u.length > 2).map((u) => u.toLowerCase());
assert.ok(me.length, "this PC's user name is known, so it can be looked for");
for (const n of PROTECTED_NAMES) {
  assert.ok(!/users\\|c:\\/i.test(n), `no fixed folder: ${n}`);
  for (const u of me) assert.ok(!n.toLowerCase().includes(u), `no user name in ${n}`);
}
const fromEnv = [...Object.values(ENV), ...TAVI.data, ...TAVI.program].filter((v): v is string => !!v).map((v) => v.toLowerCase());
const places = protectedPlaces(ENV, TAVI);
for (const p of [...places.closed, ...places.readOnly, ...places.whole]) {
  assert.ok(fromEnv.some((v) => p.at === v || p.at.startsWith(v + "\\")) || p.at === path.dirname(HOME).toLowerCase(), `${p.at} comes from an environment variable or Tavi's folders`);
}
assert.deepEqual(protectedPlaces({}, { data: [], program: [] }), { closed: [], readOnly: [], whole: [] }, "with no settings there are no fixed places, only names");
const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : [path.join(dir, e.name)]));
for (const file of sources(path.join(REPO, "src", "hq", "pc"))) {
  const text = readFileSync(file, "utf8").toLowerCase();
  for (const u of me) assert.ok(!text.includes(u), `no user name written in ${path.relative(REPO, file)}`);
  assert.ok(!/c:[\\/]+users[\\/]+[a-z]/.test(text), `no one's user folder written in ${path.relative(REPO, file)}`);
}

// ---- the check installed for every pc tool (and the hands): Tavi's own real folders, worked out from where it runs ----
void pcFileTools;
const installed = pcProtect();
assert.match(installed(path.join(TAVI_ROOT, "data-v3", "guard", "pin.json"), false) ?? "", /^Tavi's own data/);
assert.match(installed(path.join(DATA_DIR, "harness.db"), false) ?? "", /^Tavi's own data/);
assert.match(installed(path.join(TAVI_ROOT, "src", "hq", "hq.ts"), true) ?? "", /^Tavi's own program/);
assert.equal(installed(path.join(TAVI_ROOT, "src", "hq", "hq.ts"), false), null, "its program can be looked at");
if (process.env.USERPROFILE) assert.match(installed(path.join(process.env.USERPROFILE, ".ssh"), false) ?? "", /^\.ssh holds keys/);
assert.ok(taviPlaces().data.includes(DATA_DIR));

// ---- the test fence: a call outside this test's folder throws before anything is touched ----
for (const p of ["C:\\Windows\\win.ini", process.env.USERPROFILE ?? "C:\\Users", path.join(TMP, "..", "elsewhere"), "\\\\server\\share\\x", "relative\\x"]) {
  await assert.rejects(fs.lstat(p), /test fence/, p);
  await assert.rejects(fs.realpath(p), /test fence/, p);
}
assert.throws(() => fs.names("C:\\"), /test fence/);
await assert.rejects(fs.move(at("a.txt"), "C:\\a.txt"), /test fence/);
console.log("pc-files-protect: closed, look-only and whole places, plain paths, no user names, the installed check, the fence: ok");
