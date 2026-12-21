// A Tavi's own record of its shared workspaces (src/spaces, 21 December 2026): its tables, made when first needed (the
// pattern of company/inbox.ts and brainlink/store.ts) so a Tavi with no workspace never has them, and its secrets (his
// signing key, the sync program's API key, and each open invite's mailbox topic and key while it is open). The invite
// code itself is never kept: only its sha256.
import { randomBytes } from "node:crypto";
import { db } from "../store/db.js";
import { deleteSecret, getSecret, putSecret } from "../store/secrets.js";
import type { Identity } from "./core/sign.js";
import type { InviteRecord, InviteSecret, SentRecord, SpaceRecord, SpacesStore } from "./core/spaces.js";

const IDENTITY = "spaces.identity";
const SYNC_KEY = "spaces.sync";
const INVITE = (id: string) => `spaces.invite.${id}`;

let made = false;
function ensure() {
  if (made) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS spaces (
      id TEXT PRIMARY KEY,              -- ws-<20 hex>, also the sync program's folder id
      state TEXT NOT NULL,              -- joining, on, left, removed, closed
      record_json TEXT NOT NULL,        -- the record (core/spaces.ts SpaceRecord), with the last good members record
      changed_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS space_invites (
      id TEXT PRIMARY KEY,
      space TEXT NOT NULL,
      code_hash TEXT NOT NULL UNIQUE,   -- sha256 of the code; the code itself is never kept
      record_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS space_sent (
      id TEXT PRIMARY KEY,              -- msg_<16 hex>, from the send key: a retried send is the same message
      space TEXT NOT NULL,
      n INTEGER NOT NULL,               -- his own running number in that workspace
      record_json TEXT NOT NULL,
      UNIQUE (space, n)
    );
    CREATE TABLE IF NOT EXISTS space_numbers (
      space TEXT NOT NULL, sender TEXT NOT NULL, n INTEGER NOT NULL, id TEXT NOT NULL,
      PRIMARY KEY (space, sender, n)    -- the first message taken with each sender's running number
    );
  `);
  // (made inside a step that is then undone, they are gone again: only kept as made once that cannot happen)
  if (!db.isTransaction) made = true;
}
const hasTable = () => made || !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'spaces'").get();

/** Whether he is in (or waiting to be let into) at least one shared workspace. Cheap; no table is made by asking. */
export function spacesOn(): boolean {
  return hasTable() && !!db.prepare("SELECT 1 FROM spaces WHERE state IN ('on', 'joining') LIMIT 1").get();
}

/** The record kept in Tavi's own database and secrets. Its tables are made at the first write, not before. */
export function dbStore(): SpacesStore {
  const parse = <T>(row: { record_json: string } | undefined) => row ? JSON.parse(row.record_json) as T : undefined;
  let depth = 0;
  return {
    identity: () => getSecret<Identity>(IDENTITY),
    setIdentity: (i) => putSecret(IDENTITY, i),
    spaces: () => !hasTable() ? [] : (db.prepare("SELECT record_json FROM spaces ORDER BY changed_at").all() as { record_json: string }[]).map((r) => JSON.parse(r.record_json) as SpaceRecord),
    space: (id) => !hasTable() ? undefined : parse<SpaceRecord>(db.prepare("SELECT record_json FROM spaces WHERE id = ?").get(id) as { record_json: string } | undefined),
    saveSpace: (r) => { ensure(); db.prepare("INSERT INTO spaces (id, state, record_json, changed_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, record_json = excluded.record_json").run(r.id, r.state, JSON.stringify(r), new Date().toISOString()); },
    invites: () => !hasTable() ? [] : (db.prepare("SELECT record_json FROM space_invites").all() as { record_json: string }[]).map((r) => JSON.parse(r.record_json) as InviteRecord),
    saveInvite: (r) => { ensure(); db.prepare("INSERT INTO space_invites (id, space, code_hash, record_json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET record_json = excluded.record_json").run(r.id, r.space, r.code_hash, JSON.stringify(r)); },
    inviteSecret: (id) => getSecret<InviteSecret>(INVITE(id)),
    setInviteSecret: (id, v) => { if (v) putSecret(INVITE(id), v); else deleteSecret(INVITE(id)); },
    sent: (space, limit = 20) => !hasTable() ? [] : (db.prepare("SELECT record_json FROM space_sent WHERE space = ? ORDER BY n DESC LIMIT ?").all(space, limit) as { record_json: string }[]).map((r) => JSON.parse(r.record_json) as SentRecord),
    sentOne: (id) => !hasTable() ? undefined : parse<SentRecord>(db.prepare("SELECT record_json FROM space_sent WHERE id = ?").get(id) as { record_json: string } | undefined),
    addSent(space, id, make) {
      const had = this.sentOne(id);
      if (had) return { record: had, repeated: true };
      ensure();
      return this.step(() => {
        const n = Number((db.prepare("SELECT MAX(n) n FROM space_sent WHERE space = ?").get(space) as { n: number | null }).n ?? 0) + 1;
        const record = make(n);
        db.prepare("INSERT INTO space_sent (id, space, n, record_json) VALUES (?, ?, ?, ?)").run(record.id, space, n, JSON.stringify(record));
        return { record, repeated: false };
      });
    },
    number: (space, sender, n) => !hasTable() ? undefined : (db.prepare("SELECT id FROM space_numbers WHERE space = ? AND sender = ? AND n = ?").get(space, sender, n) as { id: string } | undefined)?.id,
    setNumber: (space, sender, n, id) => { ensure(); db.prepare("INSERT OR IGNORE INTO space_numbers (space, sender, n, id) VALUES (?, ?, ?, ?)").run(space, sender, n, id); },
    step<T>(fn: () => T): T {
      const name = `spaces_step_${++depth}`;
      db.exec(`SAVEPOINT ${name}`);
      try { const out = fn(); db.exec(`RELEASE ${name}`); return out; }
      catch (error) { db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`); throw error; }
      finally { depth--; }
    },
  };
}

/** The sync program's API key: made once, kept in the secrets, never shown or logged. */
export function syncKey(): string {
  let key = getSecret<string>(SYNC_KEY);
  if (!key) { key = randomBytes(32).toString("base64url"); putSecret(SYNC_KEY, key); }
  return key;
}

/** Invite secrets that are no longer needed (used, expired, or with no invite at all), deleted. At start, and after. */
export function sweepInviteSecrets(open: (id: string) => boolean) {
  for (const { name } of db.prepare("SELECT name FROM secrets WHERE name LIKE 'spaces.invite.%'").all() as { name: string }[]) {
    if (!open(name.slice("spaces.invite.".length))) deleteSecret(name);
  }
}
