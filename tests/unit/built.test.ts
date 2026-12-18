// A page a bot built, put in Tavi (put_in_tavi, 18 December 2026):
//   - Tavi's own tar reader: what it takes, what it skips and names, and what it refuses outright;
//   - which files are kept, the page it opens at, and the warnings for what will not work inside Tavi;
//   - keeping a new copy beside the old, switching, letting the old go, and the page's saved values surviving it;
//   - the file route's headers (a sandbox of its own, only its own files, no outside site) and the stand-in for
//     localStorage put first on its page; the route its app saves the values by;
//   - the tool itself, through the real toolbox listener and the one-time address, with a made-up bot;
//   - getting to what he wants before making it: start_work holds his own request while the bot is still guessing.
// Made-up bots and pages only. The browser side (a hostile page in the phone's and PC's frames) is tests/ui/built.test.mjs.
import "../isolate.js";
import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { spawnSync } from "node:child_process";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fakeAccountProtection } from "../fake-hermes.js";
import { db } from "../../src/store/db.js";
import { bus } from "../../src/events.js";
import { createBot, getBot, toolboxToken } from "../../src/hq/bots.js";
import { beginBotTurn, endBotTurn, startToolbox } from "../../src/hq/toolbox/index.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { installBringIn } from "../../src/drawings/bringIn.js";
import { builtSource } from "../../src/hq/toolbox/ownComputer.js";
import { readTar, TAR_WORDS } from "../../src/hq/built/tar.js";
import { BUILT_DIR, BUILT_LIMITS, builtFile, builtPath, builtState, chooseFiles, CHOOSE_WORDS, getBuilt, keepBuilt, saveBuiltState, scanWarnings, warningWords } from "../../src/hq/built/store.js";
import { builtPolicy, builtRoute, storeScript, withStore } from "../../src/hq/built/route.js";
import { describeItem } from "../../src/gateway/surface.js";
import { getItem } from "../../src/store/items.js";
import { Refused } from "../../src/drawings/bringIn.js";
import type { Item } from "../../src/shared/protocol.js";
import { actionTools } from "../../src/brain/actionTools.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { buildSystemPrompt } from "../../src/brain/rules.js";

fakeAccountProtection();

/* ---------------- a small tar writer, as GNU tar writes (the bots' own tar) ---------------- */
function header(name: string, size: number, type: string, o: { link?: string; prefix?: string; posix?: boolean } = {}) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, "utf8");
  h.write("0000644\0", 100); h.write("0001750\0", 108); h.write("0001750\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write("15123456701\0", 136);
  h.fill(" ", 148, 156);
  h.write(type, 156, "latin1");
  if (o.link) h.write(o.link, 157, 100);
  if (o.posix) { h.write("ustar\0", 257, "latin1"); h.write("00", 263); } else h.write("ustar  \0", 257, "latin1");
  h.write("bot-drafter", 265); h.write("bot-drafter", 297);
  if (o.prefix) h.write(o.prefix, 345, 155);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "latin1");
  return h;
}
const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
function paxRecord(key: string, value: string) {
  const body = ` ${key}=${value}\n`;
  let n = Buffer.byteLength(body) + 1;
  while (String(n).length + Buffer.byteLength(body) !== n) n = String(n).length + Buffer.byteLength(body);
  return Buffer.from(n + body);
}
type Entry = { name: string; data?: Buffer | string; type?: string; link?: string; long?: "gnu" | "pax"; prefix?: string };
function tarOf(entries: Entry[], o: { end?: boolean } = {}) {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.from(e.data ?? "");
    let name = e.name;
    if (e.long === "gnu") { const n = Buffer.from(name + "\0"); parts.push(header("././@LongLink", n.length, "L"), pad(n)); name = name.slice(0, 99); }
    if (e.long === "pax") { const rec = paxRecord("path", name); parts.push(header("./PaxHeaders/x", rec.length, "x", { posix: true }), pad(rec)); name = name.slice(0, 99); }
    const plain = (e.type ?? "0") === "0";
    parts.push(header(name, plain ? data.length : 0, e.type ?? "0", { link: e.link, prefix: e.prefix, posix: !!e.prefix }), ...(plain ? [pad(data)] : []));
  }
  const all = Buffer.concat(parts);
  if (o.end === false) return all;
  const ended = Buffer.concat([all, Buffer.alloc(1024)]);
  return Buffer.concat([ended, Buffer.alloc((10240 - (ended.length % 10240)) % 10240)]);
}
const refused = (work: () => unknown, words: string | RegExp) => {
  try { work(); } catch (err) {
    assert.ok(err instanceof Refused, String(err));
    if (typeof words === "string") assert.equal(err.message, words); else assert.match(err.message, words);
    return;
  }
  assert.fail(`not refused: ${words}`);
};

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Score tracker</title>
<link rel="stylesheet" href="css/site.css">
<script src="app.js"></script>
</head>
<body><h1>Scores</h1></body>
</html>`;

/* ---------------- the tar reader ---------------- */
{
  const plain = readTar(tarOf([
    { name: "./", type: "5" }, { name: "./index.html", data: PAGE }, { name: "./css/", type: "5" }, { name: "./css/site.css", data: "body{margin:0}" },
    { name: "./app.js", data: "console.log(1)" }, { name: "./.gitignore", data: "node_modules\n" },
    { name: "./link.html", type: "2", link: "index.html" }, { name: "./hard.css", type: "1", link: "./css/site.css" }, { name: "./pipe", type: "6" },
    { name: `./${"deep/".repeat(25)}long.js`, data: "1", long: "gnu" }, { name: `./${"pax/".repeat(30)}pax.js`, data: "2", long: "pax" },
    { name: "split.css", data: "a{}", prefix: "./styles" },
  ]), { files: 300 });
  assert.deepEqual(plain.files.map((f) => f.name), ["index.html", "css/site.css", "app.js", ".gitignore", `${"deep/".repeat(25)}long.js`, `${"pax/".repeat(30)}pax.js`, "styles/split.css"],
    "plain files by their path inside the folder, long names (GNU and pax) and a POSIX prefix read whole; folders make no entry");
  assert.equal(plain.files[0].data.toString(), PAGE);
  assert.deepEqual(plain.skipped, [{ name: "link.html", why: "a link" }, { name: "hard.css", why: "a link" }, { name: "pipe", why: "not a plain file" }], "links and specials skipped and named, never followed");

  // refused outright: climbing out, from the top of the computer, a damaged header, squeezed, an early end, too many
  refused(() => readTar(tarOf([{ name: "./index.html", data: PAGE }, { name: "./../../.bashrc", data: "x" }]), { files: 300 }), TAR_WORDS.climbs("./../../.bashrc"));
  refused(() => readTar(tarOf([{ name: "css/../../x.js", data: "x" }]), { files: 300 }), /climbs out/);
  refused(() => readTar(tarOf([{ name: "/etc/cron.d/x", data: "x" }]), { files: 300 }), TAR_WORDS.absolute("/etc/cron.d/x"));
  refused(() => readTar(tarOf([{ name: "x", data: "a", long: "pax" }, { name: `${"a/".repeat(60)}../../../b`, data: "x", long: "gnu" }]), { files: 300 }), /climbs out/);
  const broken = tarOf([{ name: "./index.html", data: PAGE }]); broken[0] ^= 1;
  refused(() => readTar(broken, { files: 300 }), TAR_WORDS.damaged);
  refused(() => readTar(Buffer.from([0x1f, 0x8b, 8, 0, 0, 0]), { files: 300 }), TAR_WORDS.gzip);
  refused(() => readTar(tarOf([{ name: "./index.html", data: PAGE }], { end: false }), { files: 300 }), TAR_WORDS.early);
  const cut = tarOf([{ name: "./big.js", data: "x".repeat(5000) }]);
  refused(() => readTar(cut.subarray(0, 512 + 1024), { files: 300 }), TAR_WORDS.early);
  refused(() => readTar(Buffer.alloc(0), { files: 300 }), TAR_WORDS.early);
  refused(() => readTar(tarOf(Array.from({ length: 4 }, (_, i) => ({ name: `./f${i}.js`, data: "1" }))), { files: 3 }), TAR_WORDS.tooMany(3));

  // the real tars on this PC, when they are here (Git's GNU tar, as the bots have; Windows' own): their output reads the same
  const folder = path.join(TEST_DIR, "real-tar"); mkdirSync(path.join(folder, "css"), { recursive: true });
  writeFileSync(path.join(folder, "index.html"), PAGE); writeFileSync(path.join(folder, "css", "site.css"), "body{margin:0}");
  mkdirSync(path.join(folder, ".git"), { recursive: true }); writeFileSync(path.join(folder, ".git", "HEAD"), "ref: refs/heads/main\n");
  mkdirSync(path.join(folder, "node_modules", "x"), { recursive: true }); writeFileSync(path.join(folder, "node_modules", "x", "i.js"), "1");
  for (const tar of ["C:/Program Files/Git/usr/bin/tar.exe", "C:/Windows/System32/tar.exe"].filter(existsSync)) {
    const made = spawnSync(tar, ["-C", tar.includes("Git") ? "/" + folder.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d: string) => d.toLowerCase()) : folder, "--exclude=.git", "--exclude=node_modules", "-cf", "-", "."], { maxBuffer: 1 << 24 });
    assert.equal(made.status, 0, `${tar}: ${made.stderr}`);
    const got = readTar(made.stdout, { files: 300 });
    assert.deepEqual(got.files.map((f) => f.name).sort(), ["css/site.css", "index.html"], tar);
    assert.equal(got.files.find((f) => f.name === "index.html")!.data.toString(), PAGE);
    console.log(`  read ${path.basename(path.dirname(path.dirname(tar))) === "usr" ? "GNU tar (Git's)" : "Windows' own tar"}: ${got.files.length} files`);
  }
}

/* ---------------- which files are kept, and the page it opens at ---------------- */
{
  const big = Buffer.alloc(BUILT_LIMITS.fileBytes + 1, 0x61);
  const read = readTar(tarOf([
    { name: "./index.html", data: PAGE }, { name: "./css/site.css", data: "body{}" }, { name: "./app.js", data: "1" }, { name: "./.gitignore", data: "x" },
    { name: "./.cache/a.js", data: "1" }, { name: "./run.sh", data: "rm -rf /" }, { name: "./app.js.map", data: "{}" }, { name: "./con.html", data: "x" },
    { name: "./video.mp4", data: big }, { name: "./bad.js", data: Buffer.from([0x61, 0xff, 0xfe]) }, { name: "./App.JS", data: "2" }, { name: "./a:b.css", data: "x" },
    { name: "./pic.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
  ]), { files: 300 });
  const chosen = chooseFiles(read, null);
  assert.equal(chosen.entry, "index.html");
  assert.deepEqual(chosen.files.map((f) => f.name), ["index.html", "css/site.css", "app.js", "pic.png"]);
  assert.deepEqual(chosen.skipped.map((s) => `${s.name}: ${s.why}`), [".gitignore: hidden", ".cache/a.js: hidden", "run.sh: a kind Tavi does not hold", "app.js.map: a kind Tavi does not hold",
    "con.html: a name Tavi cannot keep", "video.mp4: over 10 MB", "bad.js: not plain text inside", "App.JS: the same name as another file but for capitals", "a:b.css: a name Tavi cannot keep"],
  "a stray .gitignore never stops it: hidden files, other kinds and odd names are left out and named");
  assert.equal(chosen.bytes, PAGE.length + 6 + 1 + 4);
  // the page it opens at: index.html, else the only page at the top; one page asked for by name
  assert.equal(chooseFiles(readTar(tarOf([{ name: "./scores.html", data: PAGE }, { name: "./more/b.html", data: PAGE }]), { files: 300 }), null).entry, "scores.html");
  refused(() => chooseFiles(readTar(tarOf([{ name: "./a.html", data: PAGE }, { name: "./b.html", data: PAGE }]), { files: 300 }), null), CHOOSE_WORDS.noEntry);
  refused(() => chooseFiles(readTar(tarOf([{ name: "./.hidden.html", data: PAGE }]), { files: 300 }), null), CHOOSE_WORDS.nothing);
  const one = chooseFiles(readTar(tarOf([{ name: "scores.html", data: PAGE }]), { files: 300 }), "scores.html");
  assert.deepEqual([one.entry, one.files.length], ["scores.html", 1]);
  refused(() => chooseFiles(readTar(tarOf([{ name: "other.html", data: PAGE }]), { files: 300 }), "scores.html"), CHOOSE_WORDS.noPage("scores.html"));

  // what will not work in Tavi: a warning each, with what to do instead (never a refusal)
  const file = (name: string, text: string) => ({ name, data: Buffer.from(text) });
  const warned = scanWarnings([
    file("index.html", `<script>if (confirm("Reset?")) reset(); window.alert("x")</script><script src="https://cdn.example.org/lib.js"></script><a href="https://example.org/">More</a><img src="/logo.png">`),
    file("app.js", `const db = indexedDB.open("x"); document.cookie = "a=1"; fetch("https://api.example.org/scores"); fetch("/api/hq/state");`),
    file("css/site.css", `@import url("https://fonts.example.org/css"); body{background:url(/bg.png)}`),
    file("clean.js", `const store = { ok: (x) => x }; store.confirm(1); localStorage.setItem("a", "1"); fetch("data.json"); const words = "from the top";`),
  ]);
  assert.deepEqual(warned.map((w) => `${w.file}: ${w.what}`), [
    "index.html: alert(), confirm() or prompt()", "index.html: a script, style, font or picture from another site", "index.html: a link to another site",
    "index.html: a file named from the top of the address (/...)",
    "app.js: IndexedDB", "app.js: cookies", "app.js: a file named from the top of the address (/...)", "app.js: fetching from another site",
    "css/site.css: a style or font from another site", "css/site.css: a file named from the top of the address (/...)",
  ], "a method of an object of its own called confirm, localStorage and its own files are fine");
  assert.match(warningWords(warned), /^ Will not work in Tavi: index\.html uses alert\(\), confirm\(\) or prompt\(\): those boxes do not open in Tavi; show the message, or ask the question with buttons, on the page itself\. /);
  assert.match(warningWords(warned), /Fix those and put it in again\.$/);
}

/* ---------------- keeping it, its copies, its saved values, and serving it ---------------- */
const files = (version: string) => chooseFiles(readTar(tarOf([
  { name: "./index.html", data: PAGE.replace("<h1>Scores</h1>", `<h1>Scores ${version}</h1>`) }, { name: "./css/site.css", data: "body{margin:0}" }, { name: "./app.js", data: "console.log(1)" },
  { name: "./img/dot.svg", data: "<svg xmlns='http://www.w3.org/2000/svg'/>" },
]), { files: 300 }), null);
createBot({ id: "drafter", name: "Drafter", computer: true });
createBot({ id: "talker", name: "Talker" });
db.prepare("UPDATE bots SET box = ? WHERE id = 'drafter'").run(JSON.stringify({ user: "bot-drafter", display: 1, vncPort: 5911, cdpPort: 9211 }));
{
  const first = await keepBuilt({ bot: "drafter", source: "projects/score-tracker", title: "Score tracker", chosen: files("one") });
  assert.equal(first.created, true);
  assert.match(first.row.id, /^bld_[a-f0-9]{16}$/);
  assert.deepEqual({ rev: first.row.rev, entry: first.row.entry, files: first.row.files }, { rev: 1, entry: "index.html", files: 4 });
  assert.deepEqual(readdirSync(path.join(BUILT_DIR, first.row.id)), ["r1"]);
  assert.equal(saveBuiltState(first.row.id, { best: "12", "who</script>": "Sam\u2028" }), null);
  const second = await keepBuilt({ bot: "drafter", source: "projects/score-tracker", title: "Score tracker v2", chosen: files("two") });
  assert.deepEqual({ created: second.created, id: second.row.id, rev: second.row.rev, title: second.row.title }, { created: false, id: first.row.id, rev: 2, title: "Score tracker v2" }, "the same folder again: the same thing, its next copy");
  assert.deepEqual(readdirSync(path.join(BUILT_DIR, first.row.id)), ["r2"], "the old copy is gone once the new one is in use");
  assert.deepEqual(builtState(first.row.id), { best: "12", "who</script>": "Sam\u2028" }, "what the page saved survives a new copy");
  const other = await keepBuilt({ bot: "talker", source: "projects/score-tracker", title: "Theirs", chosen: files("x") });
  assert.notEqual(other.row.id, first.row.id, "another bot's folder of the same name is another thing");

  // the saved values: strings only, a few thousand at most, up to 3 MB; last one wins
  assert.equal(saveBuiltState("bld_0000000000000000", {}), "There is no such thing in Tavi.");
  assert.match(saveBuiltState(first.row.id, { n: 1 })!, /names and words/);
  assert.match(saveBuiltState(first.row.id, ["a"])!, /names and words/);
  assert.match(saveBuiltState(first.row.id, Object.fromEntries(Array.from({ length: BUILT_LIMITS.keys + 1 }, (_, i) => [`k${i}`, ""])))!, /more saved values/);
  assert.match(saveBuiltState(first.row.id, { big: "x".repeat(BUILT_LIMITS.state) })!, /more than Tavi keeps/);
  assert.deepEqual(builtState(first.row.id), { best: "12", "who</script>": "Sam\u2028" }, "a refused save changes nothing");

  // which addresses inside it are served: only its own files, of its kinds, in its current copy
  assert.equal(builtFile(first.row.id, "")?.file, path.join(BUILT_DIR, first.row.id, "r2", "index.html"));
  assert.ok(builtFile(first.row.id, "css/site.css"));
  for (const bad of ["../r2/index.html", "css/../index.html", "./index.html", ".git/HEAD", "css//site.css", "index.html/", "a\\b.css", "missing.js", "run.sh"]) assert.equal(builtFile(first.row.id, bad), null, bad);
  assert.equal(builtFile("bld_0000000000000000", "index.html"), null);
  assert.equal(builtFile("../../x", "index.html"), null);
  assert.equal(builtPath("a/./b"), null);

  // the stand-in, put first: after <head> before any script; else after the doctype; else at the start
  const s = "<script>/*s*/</script>";
  assert.equal(withStore("<!doctype html><html><head><title>x</title><script>a</script></head></html>", s), `<!doctype html><html><head>${s}<title>x</title><script>a</script></head></html>`);
  assert.equal(withStore("<!DOCTYPE html>\n<script>a()</script><html><head></head></html>", s), `<!DOCTYPE html>${s}\n<script>a()</script><html><head></head></html>`);
  assert.equal(withStore("\uFEFF<p>hi</p>", s), `\uFEFF${s}<p>hi</p>`);
  assert.equal(withStore("<HEAD data-x='1'><script>a</script>", s), `<HEAD data-x='1'>${s}<script>a</script>`);
  const script = storeScript(first.row.id, { "who</script>": "Sam\u2028" });
  assert.ok(!script.slice(8, -9).includes("</script"), "nothing in its values can end the script");
  assert.ok(!script.includes("\u2028"));
  assert.match(script, /QuotaExceededError/);

  // the routes, on a made-up gateway
  const server = createServer((req, res) => void builtRoute(req, res, new URL(req.url ?? "/", "http://local")).then((done) => { if (!done) { res.writeHead(418); res.end(); } }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (p: string, init?: RequestInit) => fetch(base + p, init);
  const page = await get(`/built/${first.row.id}/index.html?v=2`);
  assert.equal(page.status, 200);
  const host = new URL(base).host;
  const policy = page.headers.get("content-security-policy")!;
  assert.equal(policy, builtPolicy(host, first.row.id));
  for (const part of ["sandbox allow-scripts allow-forms;", "default-src 'none';", `connect-src http://${host}/built/${first.row.id}/ https://${host}/built/${first.row.id}/;`,
    "form-action 'none';", "frame-src 'none';", "object-src 'none';", "base-uri 'none';", "frame-ancestors 'self';", "worker-src 'none';"]) assert.ok(policy.includes(part), part);
  assert.doesNotMatch(policy, /allow-same-origin|allow-popups|allow-top-navigation|allow-modals|allow-downloads/);
  assert.equal(policy.split("'self'").length, 2, "'self' only for who may frame it: nothing of Tavi's own is reachable from it");
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.equal(page.headers.get("access-control-allow-origin"), null, "a page never says an origin of none may read it (its saved values are in it)");
  assert.match(page.headers.get("permissions-policy")!, /camera=\(\), microphone=\(\), geolocation=\(\)/);
  const html = await page.text();
  assert.ok(html.startsWith(`<!doctype html>\n<html lang="en">\n<head><script>(function(){"use strict";\nvar ID="${first.row.id}"`), "the stand-in first in the head");
  assert.ok(html.includes('"who\\u003c/script>":"Sam\\u2028"'), "its saved values, escaped");
  assert.ok(html.includes("<h1>Scores two</h1>"), "the current copy");
  const css = await get(`/built/${first.row.id}/css/site.css`);
  assert.deepEqual([css.status, css.headers.get("content-type"), css.headers.get("access-control-allow-origin")], [200, "text/css; charset=utf-8", "null"]);
  assert.equal(await css.text(), "body{margin:0}");
  assert.equal((await get(`/built/${first.row.id}/img/dot.svg`)).headers.get("content-security-policy"), policy, "a picture that can hold script is sandboxed too");
  assert.equal((await get(`/built/${first.row.id}/`)).status, 200, "the folder opens at its page");
  for (const bad of ["css%2f..%2f..%2fx", "%5c..%5cindex.html", "index.html%00", ".git/HEAD", "nope.js"]) assert.equal((await get(`/built/${first.row.id}/${bad}`)).status, 404, bad);
  // (a written-out step back is taken away by the address itself, before it is this route's)
  assert.notEqual((await get(`/built/${first.row.id}/%2e%2e/r2/index.html`)).status, 200);
  assert.equal((await get("/built/bld_0000000000000000/index.html")).status, 404);
  assert.equal((await get(`/built/${first.row.id}/index.html`, { method: "POST" })).status, 405);
  const oddHost = await new Promise<number>((resolve, reject) => request(`${base}/built/${first.row.id}/index.html`, { headers: { Host: "a'b.example" } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on("error", reject).end());
  assert.equal(oddHost, 400, "a host name that could not go into the policy as it is");
  // its values, from his app
  const post = (id: string, body: string, type = "application/json") => get(`/api/hq/built/${id}/state`, { method: "POST", headers: { "Content-Type": type }, body });
  assert.equal((await post(first.row.id, JSON.stringify({ items: { best: "15" } }))).status, 200);
  assert.deepEqual(builtState(first.row.id), { best: "15" });
  assert.equal((await post(first.row.id, JSON.stringify({ items: { best: 15 } }))).status, 400);
  assert.equal((await post(first.row.id, "{", "application/json")).status, 400);
  assert.equal((await post(first.row.id, "{}", "text/plain")).status, 415);
  assert.equal((await post("bld_0000000000000000", JSON.stringify({ items: {} }))).status, 404);
  assert.equal((await post("not-an-id", JSON.stringify({ items: {} }))).status, 404);
  assert.equal((await post(first.row.id, JSON.stringify({ items: { big: "x".repeat(BUILT_LIMITS.state + 2048) } }))).status, 413);
  assert.equal((await get(`/api/hq/built/${first.row.id}/state`)).status, 405);
  assert.deepEqual(builtState(first.row.id), { best: "15" });
  assert.equal((await get("/elsewhere")).status, 418, "anything else is not its");
  server.close();
}

/* ---------------- the tool, through the real toolbox and the one-time address ---------------- */
const toolbox = await startToolbox({ host: "127.0.0.1", port: 0, level: () => "open", tokenFor: (id) => (getBot(id) ? toolboxToken(id) : null), resolveAddress: (id) => (getBot(id) ? { bot: id, lane: "chat" } : null) });
const uninstall = installBringIn({ post: () => undefined, level: () => "open" });
const shown: Item[] = [], updates: { id: string }[] = [];
const onItem = (e: { item: Item }) => shown.push(e.item), onUpdate = (u: { id: string }) => updates.push(u);
bus.on("item", onItem); bus.on("item_update", onUpdate);
let rpc = 1;
type Answer = { error: boolean; data: Record<string, unknown> & { error?: string; run_once?: string; how?: string; status?: string } };
async function call(bot: string, name: string, args: Record<string, unknown>): Promise<Answer> {
  const response = await fetch(`${toolbox.baseUrl}/mcp/${bot}/show`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${toolboxToken(bot)}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpc++, method: "tools/call", params: { name, arguments: args } }) });
  const result = (await response.json()).result as { isError?: boolean; content: { text: string }[] };
  const text = result.content.map((c) => c.text).join("\n");
  return { error: result.isError === true, data: JSON.parse(text) };
}
function turn(bot: string, o: { owner?: boolean; test?: boolean } = {}) {
  endBotTurn(bot, "chat");
  const job = `lh-${bot}-${randomUUID()}`;
  noteRequester(job, o.owner ?? true);
  return beginBotTurn(bot, { job_id: job, origin: null, test: !!o.test, background: false });
}
const send = (url: string, body: Buffer) => new Promise<{ status: number; text: string }>((resolve, reject) => {
  const req = request(url, { method: "POST", headers: { "Content-Type": "application/x-tar" } }, (res) => {
    let text = ""; res.on("data", (d) => (text += d)); res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
  });
  req.on("error", reject); req.end(body);
});
const addressOf = (line: string) => /"(http:\/\/127\.0\.0\.1:\d+\/bring-in\/[a-z0-9-]+\/[A-Za-z0-9_-]{43})"$/.exec(line)![1];
try {
  // where it may come from: a folder or a page under ~/projects, by open_own_page's own checks
  assert.deepEqual(builtSource("~/projects/score-tracker", "bot-drafter"), { dir: "projects/score-tracker", page: null, source: "projects/score-tracker" });
  assert.deepEqual(builtSource("~/projects/score-tracker/", "bot-drafter"), { dir: "projects/score-tracker", page: null, source: "projects/score-tracker" });
  assert.deepEqual(builtSource("/home/bot-drafter/projects/games/dice.html", "bot-drafter"), { dir: "projects/games", page: "dice.html", source: "projects/games/dice.html" });
  assert.deepEqual(builtSource("$HOME/projects/score tracker", "bot-drafter"), { dir: "projects/score tracker", page: null, source: "projects/score tracker" });
  for (const [asked, words] of [["~/work/poster", /not under ~\/projects/], ["~/projects", /not under ~\/projects/], ["~/projects/../.ssh", /not under ~\/projects/], ["/home/bot-other/projects/x", /not under ~\/projects/],
    ["http://localhost:8000/", /not a server's address/], ["https://example.org/", /not a web address/], ["~/projects/.secret", /hidden/], ['~/projects/a"b', /characters/], ["~/projects/$(id)", /characters/],
    ["~/projects/x/app.js", /one of a page's files/]] as const)
    assert.match(String(builtSource(asked, "bot-drafter")), words, asked);

  turn("drafter");
  const offer = await call("drafter", "put_in_tavi", { path: "~/projects/dice-roller", title: "Dice roller" });
  assert.equal(offer.error, false, JSON.stringify(offer.data));
  assert.equal(offer.data.status, "ready_to_send");
  assert.match(String(offer.data.run_once), /^tar -C "\$HOME\/projects\/dice-roller" --exclude=\.git --exclude=node_modules -cf - \. \| curl --fail-with-body --silent --show-error --max-time 300 -H "Content-Type: application\/x-tar" --data-binary @- "http:\/\/127\.0\.0\.1:\d+\/bring-in\/drafter\/[A-Za-z0-9_-]{43}"$/);
  assert.match(String(offer.data.how), /what was kept, what was left out/);
  const before = shown.length;
  const tar1 = tarOf([{ name: "./", type: "5" }, { name: "./index.html", data: PAGE }, { name: "./app.js", data: 'if (confirm("Roll again?")) roll();' }, { name: "./.gitignore", data: "x" }, { name: "./css/site.css", data: "body{}" }]);
  const got = await send(addressOf(String(offer.data.run_once)), tar1);
  assert.equal(got.status, 200, got.text);
  assert.match(got.text, /^Put "Dice roller" in Tavi \(3 files, 1 KB, opening at index\.html\)\. It is on his screen now and kept in Made\. Left out: \.gitignore \(hidden\)\. Will not work in Tavi: app\.js uses alert\(\), confirm\(\) or prompt\(\): .* Fix those and put it in again\.\n$/);
  const card = shown.slice(before).find((i) => i.kind === "built") as Extract<Item, { kind: "built" }>;
  assert.ok(card, "a card of its own kind");
  assert.equal(card.title, "Dice roller"); assert.equal(card.source, "Drafter's computer");
  const row = getBuilt(card.payload.built_id)!;
  assert.deepEqual(card.payload, { built_id: row.id, rev: 1, entry: "index.html", files: 3, bytes: row.bytes, from: "~/projects/dice-roller" });
  assert.equal(row.item, card.id);
  assert.equal(row.source, "projects/dice-roller");
  const told = db.prepare("SELECT title FROM notifications WHERE source = ?").get(`built:${row.id}:r1`) as { title: string };
  assert.equal(told.title, 'Drafter put "Dice roller" in Tavi', "a push when he is not looking");
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE event = 'computer.put_in_tavi' AND detail LIKE ?").get(`%${row.id}%`));
  assert.match(describeItem(card), /^"Dice roller", a page built on Drafter's computer and put in Tavi, open and in use in his app \(its files: ~\/projects\/dice-roller; to change it, change them there and put it in again with put_in_tavi/);

  // put in again: the same card, a new copy (open views reload on the update), what it saved kept
  saveBuiltState(row.id, { rolls: "3" });
  const again = await call("drafter", "put_in_tavi", { path: "~/projects/dice-roller", title: "Dice roller" });
  const updatesBefore = updates.length, shownBefore = shown.length;
  const second = await send(addressOf(String(again.data.run_once)), tarOf([{ name: "./index.html", data: PAGE.replace("Scores", "Rolls") }, { name: "./app.js", data: "roll();" }]));
  assert.equal(second.status, 200, second.text);
  assert.match(second.text, /^Put "Dice roller" in Tavi \(2 files, 1 KB, opening at index\.html\)\. It replaced the copy he had, which reloads where he has it open, and what the page saved is kept\. Tell him in a sentence; do not send it again\.\n$/);
  const update = updates.slice(updatesBefore).find((u) => u.id === card.id) as { id: string; patch: { payload: { rev: number } } } | undefined;
  assert.equal(update?.patch.payload.rev, 2, "open views are told of the new copy");
  const republished = shown.slice(shownBefore).find((i) => i.id === card.id) as Extract<Item, { kind: "built" }>;
  assert.equal(republished?.payload.rev, 2, "the same card brought back up");
  assert.equal((getItem(card.id) as Extract<Item, { kind: "built" }>).payload.rev, 2);
  assert.deepEqual(builtState(row.id), { rolls: "3" });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM built WHERE bot = 'drafter' AND source = 'projects/dice-roller'").get()!.n, 1);

  // one page, by name
  const single = await call("drafter", "put_in_tavi", { path: "~/projects/games/coin.html", title: "Coin toss" });
  assert.match(String(single.data.run_once), /^tar -C "\$HOME\/projects\/games" -cf - "coin\.html" \| curl /);
  const page = await send(addressOf(String(single.data.run_once)), tarOf([{ name: "coin.html", data: PAGE }]));
  assert.match(page.text, /^Put "Coin toss" in Tavi \(1 file, 1 KB, opening at coin\.html\)/);

  // refused, saying why and that nothing was kept
  const bad = await call("drafter", "put_in_tavi", { path: "~/projects/x", title: "Bad" });
  const climbing = await send(addressOf(String(bad.data.run_once)), tarOf([{ name: "./index.html", data: PAGE }, { name: "./../../.profile", data: "x" }]));
  assert.equal(climbing.status, 400); assert.match(climbing.text, /climbs out of the folder \(\.\.\), so nothing was kept/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM built WHERE source = 'projects/x'").get()!.n, 0);
  const empty = await call("drafter", "put_in_tavi", { path: "~/projects/x", title: "Empty" });
  assert.match((await send(addressOf(String(empty.data.run_once)), Buffer.alloc(0))).text, /Nothing arrived/);
  const refusedWith = (a: Answer, words: RegExp) => { assert.equal(a.error, true, JSON.stringify(a.data)); assert.match(a.data.error ?? "", words); };
  refusedWith(await call("drafter", "put_in_tavi", { path: "~/work/page", title: "X" }), /not under ~\/projects.*Nothing was put in Tavi\.$/);
  turn("drafter", { owner: false });
  refusedWith(await call("drafter", "put_in_tavi", { path: "~/projects/x", title: "X" }), /only in his own request or work he asked for/);
  turn("drafter", { test: true });
  refusedWith(await call("drafter", "put_in_tavi", { path: "~/projects/x", title: "X" }), /practice turn, so nothing was put in Tavi/);
  turn("talker");
  refusedWith(await call("talker", "put_in_tavi", { path: "~/projects/x", title: "X" }), /no computer of your own/);
  endBotTurn("drafter", "chat"); endBotTurn("talker", "chat");
} finally {
  bus.off("item", onItem); bus.off("item_update", onUpdate);
  uninstall();
  await toolbox.close();
}
/* ---------------- getting to what he wants before making it (start_work's guessing) ---------------- */
{
  const words = buildSystemPrompt("Test soul.", "Test user.", "Pebble");
  assert.match(words, /Before you make something for them \(a page, a tool, a file, a design\), know what they want to end up with/, "said where every turn reads it, as a reason");
  const start = async (ctx: ReturnType<typeof newTurnCtx>, args: Record<string, unknown>) =>
    JSON.parse(((await actionTools(ctx).find((t) => t.name === "start_work")!.handler(args as never, {} as never)) as { content: { text: string }[] }).content[0].text) as Record<string, unknown>;
  const jobs = () => (db.prepare("SELECT COUNT(*) n FROM jobs WHERE kind = 'task'").get() as { n: number }).n;
  const his = newTurnCtx(); his.bot = "drafter"; his.turn.job_id = `lh-drafter-${randomUUID()}`; noteRequester(his.turn.job_id, true);
  const before = jobs();
  const held = await start(his, { title: "Score tracker", understood: "A page to keep score", how_long: "ten minutes", guessing: ["which game", "how many players", "phone or PC"] });
  assert.equal(held.started, undefined);
  assert.match(String(held.error), /^Nothing was started: what they get depends on things they haven't said \(which game; how many players; phone or PC\)\. Ask them those now, together, each with the answers you'd guess so they can just pick \(on a call, only the one or two that matter most\), and wait\. Then call start_work again with their answers in understood and guessing empty\.$/);
  assert.equal(jobs(), before, "nothing started while it is guessing");
  const clear = await start(his, { title: "Score tracker", understood: "A page on his phone to keep darts scores for two players, the best kept", how_long: "ten minutes", guessing: [" "] });
  assert.match(String(clear.started), /.+/, "with his answers it starts");
  // a request that is not his (another bot, a routine) is never held: there is no one to ask, so the guesses are noted
  const fromBot = newTurnCtx(); fromBot.bot = "drafter"; fromBot.turn.job_id = `lh-drafter-${randomUUID()}`; noteRequester(fromBot.turn.job_id, false);
  const carried = await start(fromBot, { title: "Weekly list", understood: "Tidy the list", how_long: "a minute", guessing: ["which list"] });
  const summary = JSON.parse((db.prepare("SELECT summary FROM jobs WHERE id = ?").get(String(carried.started)) as { summary: string }).summary) as { understood: string };
  assert.equal(summary.understood, "Tidy the list (Assumed, since no one could be asked: which list.)");
  const routine = newTurnCtx(true);
  assert.match(String((await start(routine, { title: "x", understood: "y", how_long: "a minute", guessing: ["z"] })).error), /already runs in the background/, "work already under way is as before");
}
console.log("built things: Tavi's own tar reader, the files kept and left out, warnings, copies, saved values, sandboxed serving, put_in_tavi end to end, and start_work holding his own request while the bot is guessing");
