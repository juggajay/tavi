// pc_run: real Windows PowerShell commands, all harmless, all run inside this test's own folder under tests/.tmp (a
// listing, printing, a sleep that is stopped, a child process that must die). The bot's words travel only inside the
// encoded command; the folder is checked; one command at a time per bot; the whole tree dies at the time limit, at the
// end of the request and when access closes; output is cut as planned; the deny list refuses with its reason.
import "../isolate.js";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { call, end, ENV, events, fakeAccess, HOME, put, TMP, turn, useFakes } from "./pc-files-kit.js";
import { Capture, cut, pcRunTools, setCommandRunner, SHOWN, stopAllKept, STREAM_LIMIT } from "../../src/hq/pc/run/index.js";
import { commandEnv, encodeCommand, powerShellRunner, PRELUDE } from "../../src/hq/pc/run/runner.js";
import { DENY, denied } from "../../src/hq/pc/run/deny.js";
import type { Env } from "../../src/hq/pc/files/drivers.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function dies(pid: number, ms = 10_000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (!alive(pid)) return true; await sleep(100); }
  return false;
}
async function pidIn(dir: string, ms = 30_000) {
  const file = path.join(dir, "child.pid");
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (existsSync(file)) { const n = Number(readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim()); if (n > 0) return n; }
    await sleep(100);
  }
  throw new Error("The child's number never appeared.");
}

// The real PowerShell, found through the real Windows folder; every other setting points inside the test folder, and
// one made-up secret is there to show it never reaches a command.
const RUN_ENV: Env = { ...ENV, SystemRoot: process.env.SystemRoot, windir: process.env.windir, ComSpec: process.env.ComSpec, PATH: process.env.PATH, PATHEXT: process.env.PATHEXT, TAVI_MADE_UP_SECRET: "made-up-secret-value", LH_MADE_UP_KEY: "made-up-key" };
mkdirSync(RUN_ENV.TEMP!, { recursive: true });
for (const d of [RUN_ENV.APPDATA!, RUN_ENV.LOCALAPPDATA!]) mkdirSync(d, { recursive: true });

const spawned: { args: string[]; stdin: string }[] = [];
// Stopping asks the wrapper first: it ends everything in its job and says so. Its whole tree is killed only if it does not.
const treesKilled: number[] = [];
setCommandRunner(powerShellRunner({
  taskkill: (pid) => {
    treesKilled.push(pid);
    return new Promise<void>((r) => execFile(path.join(process.env.SystemRoot!, "System32", "taskkill.exe"), ["/T", "/F", "/PID", String(pid)], { windowsHide: true, timeout: 10_000 }, () => r()));
  },
  spawn: ((file: string, args: string[], opts: object) => {
    events.push("spawn");
    const child = spawn(file, args, opts);
    const rec = { args: [file, ...args], stdin: "" };
    spawned.push(rec);
    const write = child.stdin.write.bind(child.stdin) as (chunk: unknown, ...rest: unknown[]) => boolean;
    (child.stdin as unknown as { write: typeof write }).write = (chunk: unknown, ...rest: unknown[]) => { rec.stdin += String(chunk); return write(chunk, ...rest); };
    return child;
  }) as unknown as typeof spawn,
}));

// ---- pure parts first: the cut, the 2 MB keep, the deny list, the settings passed on ----
assert.equal(cut("a".repeat(SHOWN.first + SHOWN.last)), "a".repeat(SHOWN.first + SHOWN.last));
const long = "A".repeat(SHOWN.first) + "M".repeat(5000) + "Z".repeat(SHOWN.last);
const shown = cut(long);
assert.ok(shown.startsWith("A".repeat(SHOWN.first) + "\n[... 5,000 characters left out ...]\n"));
assert.ok(shown.endsWith("Z".repeat(SHOWN.last)) && !shown.includes("M"));
const cap = new Capture();
cap.add("x".repeat(STREAM_LIMIT - 10));
cap.add("y".repeat(100) + "the end");
assert.ok(cap.cut && cap.head.length === STREAM_LIMIT && cap.text().endsWith("the end") && /not kept \(over 2 MB\)/.test(cap.text()));
for (const [command, what] of [
  ["Get-Content $HOME\\.ssh\\id_rsa", ".ssh"], ["type C:/Users/you/.aws/credentials", ".aws"], ["Copy-Item 'C:\\x\\Google\\Chrome\\User Data\\Default\\Login Data' .", "user data"],
  ["Get-ChildItem $env:APPDATA\\Microsoft\\Credentials", "microsoft\\credentials"], ["Get-Content ..\\data-v3\\guard\\pin.json", "data-v3"], ["cat guard/pin.json", "pin.json"],
  ["Invoke-WebRequest http://127.0.0.1:3100/api/hq/state", "Tavi's own port 3100"], ["iwr http://localhost.:3091/", "Tavi's own port 3091"], ["npm run guard -- open", "the safety switch"], ["wsl -l -v", "wsl"],
  ["cmdkey /list", "cmdkey"], ["powershell -EncodedCommand ZQBjAGgAbwA=", "-EncodedCommand"], ["powershell -enc ZQBjAGgAbwA=", "-EncodedCommand"],
  ["[Convert]::FromBase64String('eA==')", "FromBase64String"], ["iex (Get-Content x.txt -Raw)", "Invoke-Expression (iex)"], ["Invoke-Expression $x", "Invoke-Expression (iex)"],
  ["Get-Content .env", ".env"], ["Get-Item Passwords.kdbx", "a password store file"], ["Get-ChildItem $HOME\\.claude", ".claude"], ["Get-ChildItem C:\\Users\\you\\.codex", ".codex"],
] as const) {
  const d = denied(command);
  assert.ok(d, `refused: ${command}`);
  assert.equal(d.what, what, command);
}
for (const fine of ["Get-ChildItem -Name", "Get-Process | Sort-Object CPU", "$env:PATH", "[System.Environment]::OSVersion", "Get-Content notes.txt -Encoding UTF8", "Write-Output 'environment'", "ipconfig /all"]) assert.equal(denied(fine), null, fine);
assert.ok(DENY.every((d) => d.why.length > 5), "every refusal says why");
const passed = commandEnv(RUN_ENV);
assert.ok(!("TAVI_MADE_UP_SECRET" in passed) && !("LH_MADE_UP_KEY" in passed) && passed.SystemRoot && passed.USERPROFILE === HOME);

const access = fakeAccess("pebble", 3);
const restore = useFakes({ access: access.access, env: RUN_ENV });
const tools = () => pcRunTools(ctx);
let ctx = turn("pebble");
try {
  // ---- the gate comes first: below level 3, or a test turn, nothing starts ----
  access.open(2);
  const low = await call(tools(), "pc_run", { command: "Get-ChildItem" });
  assert.equal(low.error, true);
  assert.match(low.text, /this needs level 3/);
  end("pebble");
  ctx = turn("pebble", "chat", true);
  assert.match((await call(tools(), "pc_run", { command: "Get-ChildItem" })).text, /^\(test run: nothing was saved\)/);
  end("pebble");
  assert.equal(spawned.length, 0, "nothing was started");
  access.open(3);
  ctx = turn("pebble");

  // ---- a listing in a folder of his, with the record line written first ----
  put("Documents/Quote one.txt", "one");
  put("Documents/Quote two.txt", "two");
  const before = events.length;
  const listing = await call(tools(), "pc_run", { command: "Get-ChildItem -Name", folder: "Documents" });
  assert.equal(listing.error, false, listing.text);
  assert.equal(listing.data.exit, 0);
  assert.match(String(listing.data.output), /Quote one\.txt[\s\S]*Quote two\.txt/);
  const after = events.slice(before);
  assert.ok(after.findIndex((e) => e.startsWith("note:pc_run:run:Ran in Documents: Get-ChildItem -Name")) < after.indexOf("spawn"), "the record line comes before the command starts");
  assert.equal(access.lines.at(-1)!.state, "done");
  assert.match(access.lines.at(-1)!.after ?? "", /exit 0/);

  // ---- the bot's words are only inside the encoded command ----
  const marker = `plain-words-${Date.now()}`;
  const seen = await call(tools(), "pc_run", { command: `# ${marker}\n[Environment]::CommandLine` });
  assert.equal(seen.error, false, seen.text);
  const commandLine = String(seen.data.output);
  assert.match(commandLine, /-EncodedCommand [A-Za-z0-9+/=]{40,}/, "the command's own command line is encoded");
  assert.ok(!commandLine.includes(marker), "and holds none of the bot's words in clear");
  const last = spawned.at(-1)!;
  assert.ok(!last.args.join(" ").includes(marker) && !last.args.join(" ").includes("CommandLine"), "the wrapper's command line has none of them");
  const spec = JSON.parse(last.stdin.split("\n")[0]) as { encoded: string };
  assert.equal(Buffer.from(spec.encoded, "base64").toString("utf16le"), PRELUDE + `# ${marker}\n[Environment]::CommandLine`);
  assert.equal(spec.encoded, encodeCommand(`# ${marker}\n[Environment]::CommandLine`));

  // ---- only the usual Windows settings reach it; it runs in his user folder by default ----
  const env = await call(tools(), "pc_run", { command: "\"[$env:TAVI_MADE_UP_SECRET][$env:LH_MADE_UP_KEY]\"; (Get-Location).Path" });
  assert.match(String(env.data.output), /^\[\]\[\]\s+/);
  assert.equal(String(env.data.output).split(/\r?\n/)[1].trim().toLowerCase(), HOME.toLowerCase());

  // ---- the folder is checked ----
  put(".ssh/id_made_up", "not a key");
  for (const [folder, words] of [["No such folder", /Nothing is at No such folder/], ["Documents/Quote one.txt", /is a file, not a folder/], [".ssh", /\.ssh holds keys or sign-ins/], ["\\\\server\\share", /not a plain path/]] as const) {
    const r = await call(tools(), "pc_run", { command: "Get-ChildItem", folder });
    assert.equal(r.error, true, folder);
    assert.match(r.text, words, folder);
  }

  // ---- the deny list: refused with the reason, recorded, nothing started ----
  const started = spawned.length;
  const no = await call(tools(), "pc_run", { command: "Get-Content $HOME\\.ssh\\id_made_up" });
  assert.equal(no.error, true);
  assert.match(no.text, /mentions \.ssh: a protected place .* Nothing was run\./);
  assert.equal(access.lines.at(-1)!.kind, "refused");
  assert.equal(spawned.length, started);

  // ---- output: errors included, and the first 12,000 and last 6,000 characters ----
  const errors = await call(tools(), "pc_run", { command: "Write-Output 'before'; Write-Error 'a made-up problem'; exit 3" });
  assert.equal(errors.data.exit, 3);
  assert.match(String(errors.data.output), /before[\s\S]*\[errors\][\s\S]*a made-up problem/);
  const big = await call(tools(), "pc_run", { command: "[Console]::Out.Write('a' * 12000 + 'b' * 30000 + 'c' * 6000)" });
  assert.equal(big.error, false, big.text);
  const text = String(big.data.output);
  assert.ok(text.startsWith("a".repeat(12000) + "\n[... 30,000 characters left out ...]\n") && text.endsWith("c".repeat(6000)), text.slice(0, 200));
  const huge = await call(tools(), "pc_run", { command: "[Console]::Out.Write('y' * 2500000); [Console]::Out.Write('the very end')" });
  assert.ok(String(huge.data.output).endsWith("the very end") && String(huge.data.output).length < 20_000, "still only the first and last parts");
  assert.match(String(huge.data.output_kept), /over 2 MB/);

  // ---- the time limit: the command and the program it started both end ----
  const runs = path.join(HOME, "runs");
  const startChild = "$p = Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep 120' -WindowStyle Hidden -PassThru; Set-Content -Path child.pid -Value $p.Id -Encoding Ascii";
  mkdirSync(path.join(runs, "limit"), { recursive: true });
  const t0 = Date.now();
  const limited = await call(tools(), "pc_run", { command: `${startChild}; Start-Sleep 120`, folder: "runs/limit", seconds: 4 });
  assert.match(String(limited.data.stopped), /4-second limit/);
  assert.ok(Date.now() - t0 < 25_000, "stopped near its limit");
  assert.ok(await dies(await pidIn(path.join(runs, "limit"))), "the program it started ended too");
  assert.match(access.lines.at(-1)!.after ?? "", /stopped after/);
  assert.deepEqual(treesKilled, [], "the wrapper ended everything in its job itself and said so: no taskkill was needed");

  // ---- the end of the request stops it ----
  mkdirSync(path.join(runs, "ended"), { recursive: true });
  const ending = call(tools(), "pc_run", { command: `${startChild}; Start-Sleep 120`, folder: "runs/ended", seconds: 200 });
  const endedChild = await pidIn(path.join(runs, "ended"));
  end("pebble");
  const ended = await ending;
  assert.equal(ended.error, true);
  assert.match(ended.text, /The request ended, so it stopped part-way/);
  assert.ok(await dies(endedChild), "and the program it started ended");
  ctx = turn("pebble");

  // ---- access closing stops it ----
  mkdirSync(path.join(runs, "closed"), { recursive: true });
  const closing = call(tools(), "pc_run", { command: `${startChild}; Start-Sleep 120`, folder: "runs/closed", seconds: 200 });
  const closedChild = await pidIn(path.join(runs, "closed"));
  access.close("owner");
  const closed = await closing;
  assert.match(closed.text, /Access to his PC closed, so it stopped part-way/);
  assert.ok(await dies(closedChild), "and the program it started ended");
  access.open(3);

  // ---- one command at a time for a bot, even from its other conversation ----
  const slow = call(tools(), "pc_run", { command: "Start-Sleep 60", seconds: 120 });
  await sleep(2500);
  const twin = turn("pebble", "work");
  const second = await call(pcRunTools(twin), "pc_run", { command: "Get-ChildItem" });
  assert.match(second.text, /still running/);
  end("pebble", "work");
  end("pebble");
  assert.match((await slow).text, /request ended/);
  ctx = turn("pebble");

  // ---- a program left running when the command ends is kept only until the request ends ----
  mkdirSync(path.join(runs, "left"), { recursive: true });
  const leaves = await call(tools(), "pc_run", { command: startChild, folder: "runs/left" });
  assert.equal(leaves.error, false, leaves.text);
  assert.match(String(leaves.data.still_running), /^Something it started is still running \(\d+ Windows process(es)?\); it is kept until this request ends/);
  const leftChild = await pidIn(path.join(runs, "left"));
  await sleep(500);
  assert.ok(alive(leftChild), "it is still running while the request goes on");
  end("pebble");
  assert.ok(await dies(leftChild), "and it ends with the request");
  ctx = turn("pebble");
  assert.deepEqual(treesKilled, [], "every stop went through the wrapper");

  console.log("pc-run: gate, encoded words, settings, folder, deny list, output cut, time limit, request end, close, one at a time, programs left: ok");
} finally {
  end("pebble");
  end("pebble", "work");
  await stopAllKept();
  restore();
  void TMP;
}
