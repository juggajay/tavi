// scripts/tavi-spaces.mjs (21 December 2026): putting the sync program on this PC, and playing a second person with no
// Tavi so the owner can try shared workspaces before a second PC exists. The guest runs the same code as a Tavi's own
// side (src/spaces/core: the codes, the signed files, the members record; src/spaces/sync: the sync program), with its
// record in its own folder. Nothing this loads opens any Tavi's data (tests/unit/spaces-core.test.ts checks the imports).
//
//   node scripts/tavi-spaces.mjs install [--zip <the release zip, already downloaded>]
//   node scripts/tavi-spaces.mjs guest join <code> --name Ben --home <folder> [--same-pc [--peer <port>]] [--wait <seconds>]
//   node scripts/tavi-spaces.mjs guest run --home <folder> [--for <seconds>]
//   node scripts/tavi-spaces.mjs guest say "<words>" --home <folder> [--to <name>] [--workspace <name>] [--wait <seconds>]
//   node scripts/tavi-spaces.mjs guest log --home <folder>
//   node scripts/tavi-spaces.mjs guest drop <file> --home <folder> [--workspace <name>] [--wait <seconds>]
//
// --same-pc: the guest's sync program stays on 127.0.0.1 (no discovery, no relays) and reaches this PC's Tavi at
// 127.0.0.1 on the sync program's usual port (22000, or --peer). The guest's sync program runs only while a command runs.
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { current, messageFiles, messageProblem, readMessage, receiptAt, type Message } from "../core/files.js";
import { ntfyMailbox, type Mailbox } from "../core/mailbox.js";
import { Spaces, SpacesError, type SpaceRecord } from "../core/spaces.js";
import { freePort, syncManager, type SyncManager } from "../sync/manager.js";
import { installSync, SYNC_EXE_SHA256, syncExePath } from "../sync/install.js";
import { guestStore } from "./state.js";

type Options = { print?: (line: string) => void; sync?: SyncManager; mailbox?: Mailbox; exe?: string; sleep?: (ms: number) => Promise<void> };
type Net = { samePc: boolean; peer: number };

function parse(args: string[]) {
  const flags: Record<string, string | true> = {}, rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) { rest.push(a); continue; }
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith("--") && !["--same-pc"].includes(a)) { flags[a.slice(2)] = next; i++; } else flags[a.slice(2)] = true;
  }
  return { flags, rest };
}
const text = (v: string | true | undefined) => typeof v === "string" ? v : undefined;
const seconds = (v: string | true | undefined, def: number) => { const n = Number(text(v)); return Number.isFinite(n) && n >= 0 ? n * 1000 : def * 1000; };

export async function main(argv: string[], o: Options = {}): Promise<number> {
  const print = o.print ?? ((line: string) => console.log(line));
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const { flags, rest } = parse(argv);
  try {
    if (rest[0] === "install") { await installSync({ zip: text(flags.zip), print }); return 0; }
    if (rest[0] !== "guest" || !rest[1]) { print("Use: install, or guest join | run | say | log | drop. See the top of src/spaces/guest/cli.ts."); return 2; }
    const home = text(flags["home"]);
    if (!home) { print("Give the guest's own folder with --home <folder> (a new empty folder the first time)."); return 2; }
    const store = guestStore(path.resolve(home));
    const data = store.data as typeof store.data & { net?: Net };
    if (rest[1] === "join" && flags["same-pc"]) { data.net = { samePc: true, peer: Number(text(flags.peer) ?? 22000) }; store.save(); }
    const net: Net = data.net ?? { samePc: false, peer: 22000 };
    const sync = o.sync ?? syncManager({ exeSha256: SYNC_EXE_SHA256,
      exe: o.exe ?? text(flags.exe) ?? syncExePath(), homeDir: path.join(path.resolve(home), "sync"),
      name: () => store.identity()?.name ?? "Guest", apiKey: () => store.data.syncKey,
      network: net.samePc ? { kind: "loopback", listen: await freePort() } : { kind: "internet" },
      log: (line) => print(`(sync) ${line}`),
    });
    const spaces = new Spaces({
      store, sync, mailbox: o.mailbox ?? ntfyMailbox(), root: path.join(path.resolve(home), "workspaces"),
      told: (r, words) => print(`${r.name}: ${words}`), log: (line) => print(`(note) ${line}`),
      addresses: net.samePc ? [`tcp://127.0.0.1:${net.peer}`] : undefined, settleMs: 0,
    });
    const pick = (): SpaceRecord => {
      const want = text(flags.workspace);
      const all = spaces.active().filter((s) => !want || s.name.toLowerCase() === want.toLowerCase());
      if (all.length === 1) return all[0];
      throw new SpacesError(all.length ? `The guest is in more than one workspace: give --workspace (${all.map((s) => s.name).join(", ")}).` : "The guest is not in that workspace (join one first).");
    };
    /** One look: who is in it, and messages to the guest shown and answered with receipts. */
    const look = async () => {
      await spaces.refresh();
      for (const r of spaces.active()) {
        const got = spaces.incoming(r.id);
        for (const { message: m, from } of got) {
          print(`${m.made_at.slice(0, 19).replace("T", " ")}  ${from.name} (${r.name})${m.urgent ? " URGENT" : ""}: ${m.words}`);
          data.shown.push([r.id, m.id, from.name, m.words, m.made_at]);
        }
        if (got.length) { store.save(); await spaces.receipt(r.id, got.map((g) => g.message.id), "got"); await spaces.receipt(r.id, got.map((g) => g.message.id), "told"); }
      }
    };
    const runFor = async (ms: number, until?: () => boolean) => {
      const end = Date.now() + ms;
      do { await look(); if (until?.()) return; if (Date.now() >= end) return; await sleep(2000); } while (Date.now() < end);
    };
    let stopping = false;
    const stop = async () => { if (!stopping) { stopping = true; await sync.stop().catch(() => undefined); } };
    const onInt = () => { void stop().then(() => process.exit(130)); };
    process.once("SIGINT", onInt);
    try {
      switch (rest[1]) {
        case "join": {
          const code = rest[2];
          if (!code) { print("Give the invite code: guest join <code> --name <first name> --home <folder>."); return 2; }
          const joined = await spaces.join(code, text(flags.name));
          print(`Joining ${joined.space.name} (made by ${joined.space.creator_name}); its folder here: ${joined.space.path}`);
          if (joined.reply) print(`Reply code, to give back to ${joined.space.creator_name}'s Tavi:\n${joined.reply}`);
          await runFor(seconds(flags.wait, 300), () => spaces.store.space(joined.space.id)?.state === "on");
          print(spaces.store.space(joined.space.id)?.state === "on" ? `In ${joined.space.name}. Use guest run to keep it in step.` : `Not let in yet. Run guest run --home ${home} to keep waiting.`);
          return 0;
        }
        case "run": {
          if (!spaces.active().length) { print("The guest is not in a workspace yet: guest join first."); return 1; }
          await spaces.applySync();
          print(`Keeping ${spaces.active().map((s) => s.name).join(", ")} in step${flags.for ? "" : " (Ctrl+C to stop)"}.`);
          await runFor(flags.for ? seconds(flags.for, 0) : Number.MAX_SAFE_INTEGER);
          return 0;
        }
        case "say": {
          const words = rest[2];
          if (!words) { print("Give the words in quotes: guest say \"The date has moved to the 14th.\""); return 2; }
          const r = pick();
          await spaces.applySync();
          await spaces.refresh();
          const others = current(spaces.space(r.id).members).filter((p) => p.id !== r.me);
          const named = text(flags.to);
          const to = named ? others.filter((p) => [p.name, ...p.names].some((n) => n.toLowerCase() === named.toLowerCase())) : others;
          if (!to.length) { print(named ? `No one called ${named} is in ${r.name}.` : `No one else is in ${r.name} yet.`); return 1; }
          const { record } = await spaces.send(r.id, { to: to.map((p) => p.id), words, urgent: flags.urgent === true, key: randomBytes(8).toString("hex") });
          print(`Sent ${record.id} to ${to.map((p) => p.name).join(", ")} in ${r.name}.`);
          await runFor(seconds(flags.wait, 60), () => spaces.receiptsFor(spaces.space(r.id), record).every((x) => x.got));
          for (const x of spaces.receiptsFor(spaces.space(r.id), record)) print(`  ${x.to?.name ?? x.id}: ${x.got ? `in their Tavi at ${x.got}` : "not in their Tavi yet (it goes when both PCs are on)"}${x.told ? `, notice sent at ${x.told}` : ""}`);
          return 0;
        }
        case "drop": {
          const file = rest[2];
          if (!file || !existsSync(file) || !statSync(file).isFile()) { print("Give a file to put in the workspace: guest drop <file>."); return 2; }
          const r = pick();
          const name = path.basename(file);
          if (name.startsWith(".")) { print("Choose a file whose name does not start with a dot."); return 2; }
          copyFileSync(file, path.join(r.path, name));
          await spaces.applySync();
          await sync.scan(r.id);
          print(`Put ${name} in ${r.name}. It reaches the others while their PCs are on.`);
          await runFor(seconds(flags.wait, 30));
          return 0;
        }
        case "log": {
          for (const r of spaces.store.spaces()) {
            print(`${r.name} (${r.state}), folder ${r.path}`);
            const people = r.members?.people ?? [];
            const named = (id: string) => people.find((p) => p.id === id)?.name ?? "someone";
            const all = messageFiles(r.path).map((f) => ({ f, doc: readMessage(f.file) })).filter((x) => x.doc && !messageProblem(x.doc, x.f, r.id, r.members)).map((x) => x.doc as Message);
            for (const m of all.sort((a, b) => a.made_at.localeCompare(b.made_at))) {
              const states = m.to.map((t) => { const who = people.find((p) => p.id === t); const got = who && receiptAt(r.path, r.id, m.id, "got", who); const told = who && receiptAt(r.path, r.id, m.id, "told", who); return `${named(t)}: ${got ? `delivered ${got.slice(0, 19)}` : "delivered not yet"}${told ? `, notice ${told.slice(0, 19)}` : ""}`; });
              print(`  ${m.made_at.slice(0, 19).replace("T", " ")}  ${m.id} from ${named(m.from)} to ${m.to.map(named).join(", ")}: ${JSON.stringify(m.words)}  [${states.join("; ")}]`);
            }
          }
          return 0;
        }
        default: print(`Unknown guest command ${rest[1]}.`); return 2;
      }
    } finally { process.off("SIGINT", onInt); await stop(); }
  } catch (error) {
    print(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
