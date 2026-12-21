// The company line's own record (21 December 2026): the people in the company and the messages between them. It lives
// in its own data folder, never inside a person's Tavi, and it is the only thing the people's separate Tavis share
// (with one folder of files). Plain Node and node:sqlite; nothing here imports a Tavi's own database.
//
// A message is a stored record, never a chat between bots: who sent it, to whom, the exact words, when it was made,
// what it answers, the id its sender chose (so a retry is not sent twice), when it reached the other person's Tavi and
// when their apps were told. Only a hash of each person's secret is kept (the pattern of src/remote/computers.ts).
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Person = { id: string; name: string; names: string[]; login: string | null; tavi: string | null; added_at: string };
export type Message = {
  id: string; from: string; to: string; words: string; made_at: string; reply_to: string | null;
  key: string; urgent: boolean; delivered_at: string | null; seen_at: string | null;
};
type PersonRow = { id: string; name: string; names_json: string; login: string | null; tavi: string | null; secret_hash: string; added_at: string; removed_at: string | null };
type MessageRow = { id: string; sender: string; recipient: string; words: string; made_at: string; reply_to: string | null; send_key: string; urgent: number; delivered_at: string | null; seen_at: string | null };

/** A person's id: small letters, numbers and dashes, starting with a letter (ana, ben-two). */
export const PERSON_ID = /^[a-z][a-z0-9-]{0,23}$/;
const NAME = /^\p{L}[\p{L} .'-]{0,39}$/u;
const LOGIN = /^[^\s@]{1,64}@[^\s@]{1,64}$/;
export const MAX_WORDS = 4000;
export const MAX_TO = 20;
export const hashSecret = (secret: string) => createHash("sha256").update(secret, "utf8").digest("hex");
const DUMMY = hashSecret("no one in the company");
const now = () => new Date().toISOString();

export class CompanyError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

/** True when this folder is, or is inside, a Tavi's data folder (one that holds a harness.db). */
export function insideATavi(folder: string): boolean {
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    if (existsSync(path.join(at, "harness.db"))) return true;
    if (path.dirname(at) === at) return false;
  }
}

const person = (r: PersonRow): Person => ({ id: r.id, name: r.name, names: JSON.parse(r.names_json) as string[], login: r.login, tavi: r.tavi, added_at: r.added_at });
const message = (r: MessageRow): Message => ({ id: r.id, from: r.sender, to: r.recipient, words: r.words, made_at: r.made_at, reply_to: r.reply_to, key: r.send_key, urgent: r.urgent === 1, delivered_at: r.delivered_at, seen_at: r.seen_at });

export type SendInput = { to: string[]; words: string; reply_to?: string | null; urgent?: boolean; key: string };

export function openStore(dir: string) {
  const home = path.resolve(dir);
  if (insideATavi(home)) throw new CompanyError("The company line keeps its own folder, never inside a person's Tavi data folder. Choose another folder.");
  mkdirSync(home, { recursive: true });
  const db = new DatabaseSync(path.join(home, "company.db"));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY,               -- ana
      name TEXT NOT NULL,                -- Ana
      names_json TEXT NOT NULL,          -- the other names she may be called by: ["Annie"]
      login TEXT,                        -- an email-like name, kept for later
      tavi TEXT,                         -- the data folder of her Tavi, where her secret was written
      secret_hash TEXT NOT NULL,         -- sha256 of her secret, hex; empty once she is removed
      added_at TEXT NOT NULL,
      removed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,               -- msg_<16 hex>
      sender TEXT NOT NULL REFERENCES people(id),
      recipient TEXT NOT NULL REFERENCES people(id),
      words TEXT NOT NULL,               -- exactly as sent
      made_at TEXT NOT NULL,
      reply_to TEXT REFERENCES messages(id),
      send_key TEXT NOT NULL,            -- chosen by the sender, so a retried send is not sent twice
      urgent INTEGER NOT NULL DEFAULT 0,
      delivered_at TEXT,                 -- when it reached the other person's Tavi (in their conversation)
      seen_at TEXT,                      -- when their Tavi's notice of it went out to their apps
      UNIQUE (sender, send_key, recipient)
    );
    CREATE INDEX IF NOT EXISTS messages_for ON messages(recipient, delivered_at, made_at);
    CREATE INDEX IF NOT EXISTS messages_from ON messages(sender, made_at);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);

  const active = () => (db.prepare("SELECT * FROM people WHERE removed_at IS NULL ORDER BY added_at").all() as PersonRow[]);
  const row = (id: string) => db.prepare("SELECT * FROM people WHERE id = ?").get(id) as PersonRow | undefined;
  const nameOf = (id: string) => row(id)?.name ?? id;
  const tidyNames = (names: string[]) => [...new Set(names.map((n) => n.trim().replace(/\s+/g, " ")).filter(Boolean))];

  /** The person whose secret this is. Every person's hash is compared, in constant time, whether or not one matches. */
  function whoHas(secret: unknown): Person | null {
    const given = Buffer.from(hashSecret(typeof secret === "string" ? secret : ""), "hex");
    let found: PersonRow | null = null;
    for (const p of [...active(), null]) {
      const want = Buffer.from(p?.secret_hash || DUMMY, "hex");
      const same = want.length === given.length && timingSafeEqual(given, want);
      if (same && p && !found) found = p;
    }
    return found && typeof secret === "string" && secret.length >= 20 ? person(found) : null;
  }

  /** Adds a person (or brings back one removed) with a new long random secret. Only its hash is kept here; the secret is
   *  returned once, for the caller to put straight into that person's Tavi and nowhere else. */
  function addPerson(input: { id: string; name: string; names?: string[]; login?: string | null; tavi?: string | null }): { person: Person; secret: string } {
    const id = input.id.trim().toLowerCase();
    if (!PERSON_ID.test(id)) throw new CompanyError("A person's id is small letters, numbers and dashes, starting with a letter, like ana.");
    const name = input.name.trim().replace(/\s+/g, " ");
    if (!NAME.test(name)) throw new CompanyError("Give a name of letters, up to 40, like Ana.");
    const names = tidyNames(input.names ?? []).filter((n) => n.toLowerCase() !== name.toLowerCase());
    if (names.length > 6 || names.some((n) => !NAME.test(n))) throw new CompanyError("Give up to six other names, each of letters, like Annie.");
    const login = input.login?.trim() || null;
    if (login && !LOGIN.test(login)) throw new CompanyError("A login looks like an email address, like ana@example.com.");
    const known = row(id);
    if (known && !known.removed_at) throw new CompanyError(`${known.name} (${id}) is already in the company. Remove them first to give them a new secret.`);
    const clash = active().find((p) => [p.name, ...JSON.parse(p.names_json) as string[]].some((n) => [name, ...names].some((m) => m.toLowerCase() === n.toLowerCase())));
    if (clash) throw new CompanyError(`${clash.name} (${clash.id}) already goes by one of those names. Use a different name so a message cannot go to the wrong person.`);
    const secret = randomBytes(32).toString("base64url");
    const values = [name, JSON.stringify(names), login, input.tavi ? path.resolve(input.tavi) : null, hashSecret(secret), now()] as const;
    if (known) db.prepare("UPDATE people SET name = ?, names_json = ?, login = ?, tavi = ?, secret_hash = ?, added_at = ?, removed_at = NULL WHERE id = ?").run(...values, id);
    else db.prepare("INSERT INTO people (name, names_json, login, tavi, secret_hash, added_at, id) VALUES (?, ?, ?, ?, ?, ?, ?)").run(...values, id);
    return { person: person(row(id)!), secret };
  }

  /** Takes a person out: their secret stops working at once. Their messages are kept. */
  function removePerson(id: string): boolean {
    return Number(db.prepare("UPDATE people SET removed_at = ?, secret_hash = '' WHERE id = ? AND removed_at IS NULL").run(now(), id.trim().toLowerCase()).changes) > 0;
  }

  const people = () => active().map(person);
  const getPerson = (id: string) => { const r = row(id); return r && !r.removed_at ? person(r) : null; };
  /** The one person a name means: their id, name or another name, any case. */
  function byName(name: string): Person | null {
    const n = name.trim().toLowerCase();
    return people().find((p) => p.id === n || [p.name, ...p.names].some((m) => m.toLowerCase() === n)) ?? null;
  }

  /** One record for each person it goes to. The sender is who the caller says it is from: the HTTP side takes that from
   *  the secret alone. The same key again with the same message gives back the records already made. */
  function send(from: string, input: SendInput): { messages: Message[]; repeated: boolean } {
    const sender = getPerson(from);
    if (!sender) throw new CompanyError("That person is not in the company.", 403);
    const words = input.words;
    if (typeof words !== "string" || !words.trim()) throw new CompanyError("Say what to send.");
    if (words.length > MAX_WORDS) throw new CompanyError(`A message is at most ${MAX_WORDS} characters. Send it in parts.`);
    if (!/^[A-Za-z0-9_.:-]{8,80}$/.test(input.key ?? "")) throw new CompanyError("Each send needs its own id of 8 to 80 letters, numbers, dots, colons, dashes or underscores.");
    const to = [...new Set(input.to.map((t) => t.trim().toLowerCase()))];
    if (!to.length || to.length > MAX_TO) throw new CompanyError(`Send to between one and ${MAX_TO} people.`);
    for (const id of to) {
      if (id === sender.id) throw new CompanyError("That is the sender. Choose someone else in the company.");
      if (!getPerson(id)) throw new CompanyError(`No one with the id ${id} is in the company.`);
    }
    const replyTo = input.reply_to ?? null;
    if (replyTo !== null) {
      const original = db.prepare("SELECT sender, recipient FROM messages WHERE id = ?").get(replyTo) as { sender: string; recipient: string } | undefined;
      if (!original || (original.sender !== sender.id && original.recipient !== sender.id)) throw new CompanyError("That message is not one this person sent or received, so this cannot answer it.");
    }
    const urgent = input.urgent === true;
    const before = db.prepare("SELECT * FROM messages WHERE sender = ? AND send_key = ? ORDER BY recipient").all(sender.id, input.key) as MessageRow[];
    if (before.length) {
      const same = before.length === to.length && before.every((m) => to.includes(m.recipient) && m.words === words && m.reply_to === replyTo && (m.urgent === 1) === urgent);
      if (!same) throw new CompanyError("That send id was already used for a different message. Use a new id.", 409);
      return { messages: to.map((id) => message(before.find((m) => m.recipient === id)!)), repeated: true };
    }
    const at = now();
    db.exec("BEGIN");
    try {
      const made = to.map((id) => {
        const m: MessageRow = { id: `msg_${randomUUID().replace(/-/g, "").slice(0, 16)}`, sender: sender.id, recipient: id, words, made_at: at, reply_to: replyTo, send_key: input.key, urgent: urgent ? 1 : 0, delivered_at: null, seen_at: null };
        db.prepare("INSERT INTO messages (id, sender, recipient, words, made_at, reply_to, send_key, urgent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(m.id, m.sender, m.recipient, m.words, m.made_at, m.reply_to, m.send_key, m.urgent);
        return message(m);
      });
      db.exec("COMMIT");
      return { messages: made, repeated: false };
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }

  /** What is waiting for this person: not yet in their Tavi, oldest first. */
  const waiting = (to: string, limit = 50) => (db.prepare("SELECT * FROM messages WHERE recipient = ? AND delivered_at IS NULL ORDER BY made_at, id LIMIT ?").all(to, limit) as MessageRow[]).map(message);

  const ids = (list: unknown) => Array.isArray(list) ? list.filter((s): s is string => typeof s === "string" && /^msg_[a-f0-9]{16}$/.test(s)).slice(0, 100) : [];
  /** Marks these of this person's messages as in their Tavi. Only their own; a message already marked keeps its time. */
  function delivered(to: string, list: unknown): number {
    const at = now();
    return ids(list).reduce((n, id) => n + Number(db.prepare("UPDATE messages SET delivered_at = ? WHERE id = ? AND recipient = ? AND delivered_at IS NULL").run(at, id, to).changes), 0);
  }
  /** Marks these of this person's messages as told to their apps (and delivered, if that was not marked). */
  function seen(to: string, list: unknown): number {
    const at = now();
    return ids(list).reduce((n, id) => {
      const changed = Number(db.prepare("UPDATE messages SET seen_at = ?, delivered_at = COALESCE(delivered_at, ?) WHERE id = ? AND recipient = ? AND seen_at IS NULL").run(at, at, id, to).changes);
      return n + changed;
    }, 0);
  }

  /** This person's recent messages both ways, newest first, with their state. */
  function recent(who: string, limit = 20) {
    const n = Math.max(1, Math.min(50, Math.floor(limit)));
    const shown = (m: Message) => ({ ...m, from_name: nameOf(m.from), to_name: nameOf(m.to) });
    return {
      sent: (db.prepare("SELECT * FROM messages WHERE sender = ? ORDER BY made_at DESC, id DESC LIMIT ?").all(who, n) as MessageRow[]).map(message).map(shown),
      received: (db.prepare("SELECT * FROM messages WHERE recipient = ? ORDER BY made_at DESC, id DESC LIMIT ?").all(who, n) as MessageRow[]).map(message).map(shown),
    };
  }

  /** Everyone's recent messages, newest first, or one person's both ways (for the PC's own look: tavi-company log). */
  function log(who?: string, limit = 30) {
    const n = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = who ? db.prepare("SELECT * FROM messages WHERE sender = ? OR recipient = ? ORDER BY made_at DESC, id DESC LIMIT ?").all(who, who, n)
      : db.prepare("SELECT * FROM messages ORDER BY made_at DESC, id DESC LIMIT ?").all(n);
    return (rows as MessageRow[]).map(message).map((m) => ({ ...m, from_name: nameOf(m.from), to_name: nameOf(m.to) }));
  }

  const getMessage = (id: string) => { const r = db.prepare("SELECT * FROM messages WHERE id = ?").get(id) as MessageRow | undefined; return r ? message(r) : null; };
  /** The one shared folder of files, if one is set (tavi-company folder). */
  const sharedFolder = () => (db.prepare("SELECT value FROM meta WHERE key = 'folder'").get() as { value: string } | undefined)?.value ?? null;
  function setSharedFolder(value: string | null) {
    if (value === null) db.prepare("DELETE FROM meta WHERE key = 'folder'").run();
    else db.prepare("INSERT INTO meta (key, value) VALUES ('folder', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(value);
  }

  /** Whose Tavi runs the line itself (tavi-company add --runs-line), if anyone's: at most one. */
  const runner = () => (db.prepare("SELECT value FROM meta WHERE key = 'runner'").get() as { value: string } | undefined)?.value ?? null;
  function setRunner(id: string | null) {
    if (id === null) db.prepare("DELETE FROM meta WHERE key = 'runner'").run();
    else db.prepare("INSERT INTO meta (key, value) VALUES ('runner', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(id);
  }

  return { home, db, whoHas, addPerson, removePerson, people, getPerson, byName, send, waiting, delivered, seen, recent, log, getMessage, sharedFolder, setSharedFolder, runner, setRunner, close: () => db.close() };
}
export type CompanyStore = ReturnType<typeof openStore>;
