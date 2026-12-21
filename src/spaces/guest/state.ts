// The guest's own record (scripts/tavi-spaces.mjs guest): a second person played on one PC with no Tavi, for trying
// shared workspaces before a second PC exists. Everything a Tavi keeps in its database and secrets, the guest keeps in
// one file in its own folder (guest.json, its signing key included: it is for trying only). Nothing here opens Tavi's data.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { writeWhole } from "../core/files.js";
import type { Identity } from "../core/sign.js";
import type { InviteRecord, InviteSecret, SentRecord, SpaceRecord, SpacesStore } from "../core/spaces.js";

export type GuestData = {
  identity?: Identity;
  syncKey: string;
  spaces: SpaceRecord[];
  invites: InviteRecord[];
  inviteSecrets: Record<string, InviteSecret>;
  sent: SentRecord[];
  numbers: Record<string, string>;
  /** Messages already shown to the person playing the guest, newest last: [workspace, id, from name, words, made_at]. */
  shown: [string, string, string, string, string][];
};

export function guestStore(home: string): SpacesStore & { data: GuestData; save(): void } {
  mkdirSync(home, { recursive: true });
  const file = path.join(home, "guest.json");
  const blank = (): GuestData => ({ syncKey: randomBytes(32).toString("base64url"), spaces: [], invites: [], inviteSecrets: {}, sent: [], numbers: {}, shown: [] });
  let data: GuestData = existsSync(file) ? { ...blank(), ...JSON.parse(readFileSync(file, "utf8")) as GuestData } : blank();
  const save = () => writeWhole(file, JSON.stringify(data, null, 1));
  let depth = 0;
  const store = {
    get data() { return data; },
    save,
    identity: () => data.identity,
    setIdentity: (i: Identity) => { data.identity = i; save(); },
    spaces: () => data.spaces.map((s) => structuredClone(s)),
    space: (id: string) => { const s = data.spaces.find((x) => x.id === id); return s ? structuredClone(s) : undefined; },
    saveSpace: (r: SpaceRecord) => { data.spaces = [...data.spaces.filter((s) => s.id !== r.id), structuredClone(r)]; if (!depth) save(); },
    invites: () => data.invites.map((i) => structuredClone(i)),
    saveInvite: (r: InviteRecord) => { data.invites = [...data.invites.filter((i) => i.id !== r.id), structuredClone(r)]; if (!depth) save(); },
    inviteSecret: (id: string) => data.inviteSecrets[id],
    setInviteSecret: (id: string, v: InviteSecret | undefined) => { if (v) data.inviteSecrets[id] = v; else delete data.inviteSecrets[id]; if (!depth) save(); },
    sent: (space: string, limit = 20) => data.sent.filter((s) => s.space === space).sort((a, b) => b.n - a.n).slice(0, limit),
    sentOne: (id: string) => data.sent.find((s) => s.id === id),
    addSent(space: string, id: string, make: (n: number) => SentRecord) {
      const had = data.sent.find((s) => s.id === id);
      if (had) return { record: had, repeated: true };
      const record = make(Math.max(0, ...data.sent.filter((s) => s.space === space).map((s) => s.n)) + 1);
      data.sent.push(record); save();
      return { record, repeated: false };
    },
    number: (space: string, sender: string, n: number) => data.numbers[`${space}|${sender}|${n}`],
    setNumber: (space: string, sender: string, n: number, id: string) => { data.numbers[`${space}|${sender}|${n}`] ??= id; if (!depth) save(); },
    step<T>(fn: () => T): T {
      const before = JSON.stringify(data);
      depth++;
      try { const out = fn(); depth--; if (!depth) save(); return out; }
      catch (error) { depth--; data = JSON.parse(before) as GuestData; throw error; }
    },
  };
  return store;
}
