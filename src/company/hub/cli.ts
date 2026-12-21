// scripts/tavi-company.mjs: the company line on this PC. start runs it; add, remove, list and folder set it up; say and
// log let the person at the PC play a colleague and read what went where (they own the line's own store already, so
// this is no new trust: a message made with say is exactly one that person's Tavi could have sent).
//
// A new person's secret is made here and written straight into their Tavi (src/store/secrets.ts), with the setting that
// names the line and them; it is never printed or logged. One Tavi's data is opened per run.
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { CompanyError, insideATavi, openStore, type CompanyStore, type Person } from "./store.js";
import { HOST, readConfig, startHub } from "./server.js";
// (from names.ts, which imports nothing: loading config.ts here would open the default Tavi data folder before add has
// said whose Tavi this run is for)
import { SECRET_NAME } from "../names.js";

export const USE = [
  "Use:",
  "  node scripts/tavi-company.mjs start",
  "  node scripts/tavi-company.mjs add <id> --name <Name> --tavi <that person's Tavi data folder> [--calls \"<other name>, <other name>\"] [--login <name@example.com>] [--runs-line]",
  "      (--runs-line: that person's Tavi starts the line itself whenever it starts, so start is not needed; give it to one person only)",
  "  node scripts/tavi-company.mjs add <id> --name <Name> --no-tavi      (someone with no Tavi yet, played from the PC with say)",
  "  node scripts/tavi-company.mjs remove <id>",
  "  node scripts/tavi-company.mjs list",
  "  node scripts/tavi-company.mjs folder [<full path of the shared folder>]",
  "  node scripts/tavi-company.mjs say --as <person> --to <person> \"<words>\" [--reply-to <message id>] [--urgent]",
  "  node scripts/tavi-company.mjs log [--person <person>]",
  "Each also takes --company <folder> for the line's own folder (otherwise TAVI_COMPANY_DIR, or Tavi Company in your local app data).",
].join("\n");

/** The line's own folder: --company, TAVI_COMPANY_DIR, or "Tavi Company" in local app data. Never inside a Tavi. */
export function companyHome(given?: string): string {
  const base = process.env.LOCALAPPDATA || path.join(homedir(), ".local", "share");
  return path.resolve(given ?? process.env.TAVI_COMPANY_DIR ?? path.join(base, "Tavi Company"));
}

type Parsed = { word: string; rest: string[]; flags: Map<string, string[]>; switches: Set<string> };
const VALUED = new Set(["--company", "--name", "--tavi", "--calls", "--login", "--as", "--to", "--reply-to", "--person"]);
const SWITCHES = new Set(["--urgent", "--no-tavi", "--runs-line"]);
function parse(args: string[]): Parsed {
  const [word = "", ...more] = args;
  const out: Parsed = { word, rest: [], flags: new Map(), switches: new Set() };
  for (let i = 0; i < more.length; i++) {
    const a = more[i];
    if (VALUED.has(a)) {
      const value = more[i + 1];
      if (value === undefined || (value.startsWith("--") && VALUED.has(value))) throw new CompanyError(`${a} needs a value.`);
      out.flags.set(a, [...(out.flags.get(a) ?? []), value]); i++;
    } else if (SWITCHES.has(a)) out.switches.add(a);
    else if (a.startsWith("--")) throw new CompanyError(`${a} is not an option here.\n${USE}`);
    else out.rest.push(a);
  }
  return out;
}
const one = (p: Parsed, flag: string) => { const v = p.flags.get(flag); if (v && v.length > 1) throw new CompanyError(`Give ${flag} once.`); return v?.[0]; };
const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const within = (child: string, parent: string) => { const r = path.relative(path.resolve(parent).toLowerCase(), path.resolve(child).toLowerCase()); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };
const time = (iso: string | null) => iso ? iso.replace("T", " ").slice(0, 19) : "not yet";

/** Opens one person's Tavi data for this run (the database module takes its folder when first loaded). */
async function taviData(folder: string) {
  if (!existsSync(path.join(folder, "harness.db"))) throw new CompanyError(`There is no Tavi in ${folder} (no harness.db). Give the data folder of that person's Tavi.`);
  process.env.LH_DATA_DIR ??= folder;
  const { DATA_DIR } = await import("../../store/db.js");
  if (!same(DATA_DIR, folder)) throw new CompanyError("This run has already opened another Tavi's data. Add or remove one person per run.");
  const [{ putSecret, deleteSecret }, { updateSettings }] = await Promise.all([import("../../store/secrets.js"), import("../../store/settings.js")]);
  return { putSecret, deleteSecret, updateSettings };
}

function who(store: CompanyStore, name: string | undefined, flag: string): Person {
  if (!name) throw new CompanyError(`Say who with ${flag}.`);
  const p = store.byName(name);
  if (!p) throw new CompanyError(`No one called ${name} is in the company. In it: ${store.people().map((x) => `${x.name} (${x.id})`).join(", ") || "no one yet"}.`);
  return p;
}

export async function main(args: string[], o: { print?: (line: string) => void; until?: Promise<unknown> } = {}): Promise<number> {
  const print = o.print ?? ((line: string) => console.log(line));
  let store: CompanyStore | undefined;
  try {
    const p = parse(args);
    if (!p.word || p.word === "help") { print(USE); return p.word ? 0 : 1; }
    const home = companyHome(one(p, "--company"));
    if (p.word === "start") {
      const hub = await startHub({ dir: home });
      print(`The company line is on at ${hub.url} (its folder: ${home}). Leave this running; Ctrl+C stops it.`);
      await (o.until ?? new Promise<void>((resolve) => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); }));
      await hub.close();
      print("The company line has stopped.");
      return 0;
    }
    store = openStore(home);
    switch (p.word) {
      case "add": {
        const [id] = p.rest;
        const name = one(p, "--name"), tavi = one(p, "--tavi");
        if (!id || !name || p.rest.length > 1 || (!tavi && !p.switches.has("--no-tavi"))) throw new CompanyError(`Give an id, --name and --tavi (or --no-tavi).\n${USE}`);
        if (tavi && p.switches.has("--no-tavi")) throw new CompanyError("Give --tavi or --no-tavi, not both.");
        if (!tavi) {
          // No Tavi to give the key to: it is made and dropped, so only the PC can speak for this person (say).
          const { person } = store.addPerson({ id, name, names: (one(p, "--calls") ?? "").split(","), login: one(p, "--login") ?? null, tavi: null });
          print(`Added ${person.name} (${person.id}) with no Tavi: their key was not kept anywhere, so only this PC can speak for them, with say. When they have a Tavi, remove them and add them again with --tavi.`);
          return 0;
        }
        const folder = path.resolve(tavi);
        if (within(folder, home) || within(home, folder)) throw new CompanyError("A person's Tavi and the company line keep separate folders. Give that person's own Tavi data folder.");
        const other = store.people().find((x) => x.tavi && same(x.tavi, folder));
        if (other) throw new CompanyError(`That Tavi is already ${other.name}'s. Each person has their own Tavi.`);
        const runsNow = store.runner();
        if (p.switches.has("--runs-line") && runsNow && store.getPerson(runsNow)) throw new CompanyError(`${store.getPerson(runsNow)!.name}'s Tavi already runs the line. Only one does.`);
        const line = { hub: `http://${HOST}:${readConfig(home).port}`, person: id.trim().toLowerCase(), ...(p.switches.has("--runs-line") ? { runs: home } : {}) };
        const data = await taviData(folder);
        store.db.exec("BEGIN");
        try {
          const { person, secret } = store.addPerson({ id, name, names: (one(p, "--calls") ?? "").split(","), login: one(p, "--login") ?? null, tavi: folder });
          if (p.switches.has("--runs-line")) store.setRunner(person.id);
          // Straight into their Tavi, and nowhere else: not the screen, not a log.
          data.putSecret(SECRET_NAME, secret);
          data.updateSettings({ "company.line": line }, "local");
          store.db.exec("COMMIT");
          print(`Added ${person.name} (${person.id}). Their Tavi now has the line's address and their own key (the key is never shown). Restart their Tavi to switch the company line on there.${p.switches.has("--runs-line") ? " Their Tavi will also start the line itself each time it starts." : ""}`);
        } catch (error) { store.db.exec("ROLLBACK"); throw error; }
        return 0;
      }
      case "remove": {
        const [id] = p.rest;
        if (!id || p.rest.length > 1) throw new CompanyError(`Say whose id to remove.\n${USE}`);
        const person = store.getPerson(id.trim().toLowerCase());
        if (!person) throw new CompanyError(`No one with the id ${id} is in the company.`);
        store.removePerson(person.id);
        if (store.runner() === person.id) store.setRunner(null);
        let tidied = false;
        if (person.tavi && existsSync(path.join(person.tavi, "harness.db"))) {
          try { const data = await taviData(person.tavi); data.deleteSecret(SECRET_NAME); data.updateSettings({ "company.line": null }, "local"); tidied = true; } catch { /* the line has stopped knowing their key either way */ }
        }
        print(`Removed ${person.name} (${person.id}). Their key no longer works on the line${tidied ? ", and their Tavi's company setting is cleared (it takes effect when their Tavi next starts)" : ""}. Their past messages are kept.`);
        return 0;
      }
      case "list": {
        const people = store.people();
        print(people.length ? people.map((x) => `${x.id}: ${x.name}${x.names.length ? ` (also ${x.names.join(", ")})` : ""}${x.login ? `, login ${x.login}` : ""}; ${store!.waiting(x.id).length} waiting for their Tavi; Tavi data in ${x.tavi ?? "not recorded"}`).join("\n") : "No one is in the company yet. Add someone with add.");
        print(`Shared folder: ${store.sharedFolder() ?? "none"}. Line: http://${HOST}:${readConfig(home).port}.`);
        return 0;
      }
      case "folder": {
        const [given] = p.rest;
        if (!given) { print(`Shared folder: ${store.sharedFolder() ?? "none"}.`); return 0; }
        if (p.rest.length > 1) throw new CompanyError("Give one folder, in quotes if it has spaces.");
        if (!path.isAbsolute(given) || !existsSync(given) || !statSync(given).isDirectory()) throw new CompanyError("Give the full path of a folder that exists, like D:\\Company\\Shared.");
        const real = realpathSync(given);
        if (insideATavi(real)) throw new CompanyError("That folder is inside a person's Tavi data folder. Choose a folder of its own.");
        if (within(real, home) || within(home, real)) throw new CompanyError("That folder overlaps the company line's own folder. Choose another.");
        store.setSharedFolder(real);
        print(`The company's shared folder is now ${real}. Each person's Tavi links it once, read only, within a few minutes.`);
        return 0;
      }
      case "say": {
        const from = who(store, one(p, "--as"), "--as");
        const to = (p.flags.get("--to") ?? []).map((n) => who(store!, n, "--to"));
        if (!to.length) throw new CompanyError("Say who it goes to with --to.");
        const words = p.rest.join(" ");
        if (!words.trim()) throw new CompanyError("Give the words to send, in quotes.");
        const sent = store.send(from.id, { to: to.map((x) => x.id), words, reply_to: one(p, "--reply-to") ?? null, urgent: p.switches.has("--urgent"), key: `say-${randomUUID()}` });
        for (const m of sent.messages) print(`Made ${m.id}: from ${from.name} to ${store.getPerson(m.to)?.name ?? m.to}${m.urgent ? ", urgent" : ""}${m.reply_to ? `, answering ${m.reply_to}` : ""}. It waits on the line until ${store.getPerson(m.to)?.name ?? m.to}'s Tavi takes it.`);
        return 0;
      }
      case "log": {
        const person = one(p, "--person");
        const only = person ? who(store, person, "--person") : undefined;
        const list = store.log(only?.id);
        if (!list.length) { print(only ? `No messages to or from ${only.name} yet.` : "No messages yet."); return 0; }
        for (const m of list) print(`${m.id}  from ${m.from_name} to ${m.to_name}${m.urgent ? " (urgent)" : ""}${m.reply_to ? ` answering ${m.reply_to}` : ""}\n  made ${time(m.made_at)}, delivered ${time(m.delivered_at)}, seen ${time(m.seen_at)}\n  ${JSON.stringify(m.words)}`);
        return 0;
      }
      default: throw new CompanyError(`${p.word} is not a company line command.\n${USE}`);
    }
  } catch (error) {
    print(error instanceof CompanyError ? error.message : `That could not finish: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally { store?.close(); }
}
