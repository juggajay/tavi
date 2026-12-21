// Shared workspaces between separate Tavis (21 December 2026): the part every person's side runs the same way, a real
// Tavi (src/spaces/index.ts, its record in Tavi's own database and secrets) and the guest that plays a second person on
// one PC (src/spaces/guest, its record in a file of its own). Making a workspace, inviting and joining by code, who is in
// it (only from the record signed by the person who made it, whose key each member pinned when they joined), sending and
// reading messages, receipts, removing and leaving. Nothing here opens Tavi's data: the record is kept by the store it
// is given.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { checkAnswer, checkOffer, fromCode, INVITE_HOURS, longCode, makeCode, open, readCode, readLongCode, readReplyCode, replyCode, seal, showCode, type Answer, type Offer } from "./codes.js";
import {
  current, fileStamp, hasReceipt, leftNotes, membersFileThere, messageFiles, messageProblem, newestMembers, prepareFolder, readMessage, receiptAt,
  saveMembersFile, signMembers, writeLeft, writeMessage, writeReceipt, type Member, type Members, type Message,
} from "./files.js";
import { MailboxDown, type Mailbox } from "./mailbox.js";
import { cleanFirstName, cleanSpaceName, folderNameFor, MAX_PEOPLE, MAX_WORDS } from "./names.js";
import { makeIdentity, type Identity } from "./sign.js";
import type { SyncFolder, SyncManager } from "../sync/manager.js";

export type SpaceState = "joining" | "on" | "left" | "removed" | "closed";
export type SpaceRecord = {
  id: string; name: string; path: string; kept: string; state: SpaceState;
  me: string; creator: string; creator_key: string; creator_device: string; creator_name: string;
  /** The last good members record (signed by the pinned key): the only thing that says who is in it. */
  members: Members | null;
  made_at: string;
  /** Files that claimed to be messages or members records and did not check. */
  ignored: number;
  /** One-time notices already said. */
  told: string[];
};
export type InviteRecord = { id: string; space: string; code_hash: string; made_at: string; expires_at: string; used_at: string | null; used_by: string | null; posted_at: string | null; looked_at: string | null; for_name: string | null };
export type SentRecord = { id: string; space: string; n: number; key: string; to: string[]; words: string; made_at: string; reply_to: string | null; urgent: boolean };
/** What a notice is about, for the person's own record of what happened (src/spaces/record.ts in a Tavi): someone
 *  joined or left, he was let in or taken out, it was closed; anything else is a plain notice. */
export type Happened = { kind: "joined" | "left" | "in" | "removed" | "closed" | "notice"; person?: string };
/** What an open invite keeps in the secrets while it is open: the mailbox topic, the sealing key, the sealed offer. */
export type InviteSecret = { topic: string; key: string; offer: string };

export interface SpacesStore {
  identity(): Identity | undefined;
  setIdentity(i: Identity): void;
  spaces(): SpaceRecord[];
  space(id: string): SpaceRecord | undefined;
  saveSpace(r: SpaceRecord): void;
  invites(): InviteRecord[];
  saveInvite(r: InviteRecord): void;
  inviteSecret(id: string): InviteSecret | undefined;
  setInviteSecret(id: string, v: InviteSecret | undefined): void;
  sent(space: string, limit?: number): SentRecord[];
  sentOne(id: string): SentRecord | undefined;
  /** Keeps a message he sends with the next running number, in one step; the one already kept when the id is known. */
  addSent(space: string, id: string, make: (n: number) => SentRecord): { record: SentRecord; repeated: boolean };
  /** The message id first taken with this sender's running number, if any. */
  number(space: string, sender: string, n: number): string | undefined;
  setNumber(space: string, sender: string, n: number, id: string): void;
  /** Runs fn as one step: all of it is kept, or none. */
  step<T>(fn: () => T): T;
}

export class SpacesError extends Error {}
export const NEED_NAME = "Tavi needs his first name for this: it is the only thing the other people's PCs see of his. Ask him, then pass your_name.";
export const NO_INVITE = "No invite was found for that code. It may be mistyped, already used, or more than 24 hours old: ask for a new one.";
export const ONLY_CREATOR = (creator: string) => `Only the person who made a shared workspace can invite people to it or remove them. That is ${creator}: ask them.`;
export const KEEPS = "Nothing was deleted from anyone's PC: each person keeps the copy of the files they already have, and that cannot be undone from here.";
const HOUR = 3_600_000;
const REPOST_MS = 4 * HOUR;
const LOOK_MS = 15_000;

export type SpacesOptions = {
  store: SpacesStore;
  sync: SyncManager;
  mailbox: Mailbox;
  /** Where workspace folders go: the person's own "Tavi shared" folder. */
  root: string;
  now?: () => Date;
  log?: (line: string) => void;
  /** A plain notice to the person, once for each thing (the caller makes it a line and a notice, or prints it), and what it is about. */
  told?: (space: SpaceRecord, words: string, what?: Happened) => void;
  /** Where the other PCs can be reached, when known (the guest on one PC: the other program's loopback address). */
  addresses?: string[];
  /** How long leaving waits for its note to go out before the folder stops being shared (milliseconds). */
  settleMs?: number;
};

export class Spaces {
  readonly store: SpacesStore;
  readonly sync: SyncManager;
  /** Message files already judged in this run (by size and time), so each is checked once unless it changes. */
  private judged = new Map<string, { stamp: string; members: number; ok: boolean; unknown: boolean; counted: boolean; message?: Message }>();
  private mailboxDownSaid = false;
  constructor(readonly o: SpacesOptions) { this.store = o.store; this.sync = o.sync; }

  private now = () => (this.o.now ?? (() => new Date()))();
  private log = (line: string) => (this.o.log ?? ((l: string) => console.warn(`[spaces] ${l}`)))(line);

  /** The workspaces he is in now (or waiting to be let into). */
  active = () => this.store.spaces().filter((s) => s.state === "on" || s.state === "joining");
  get on() { return this.active().length > 0; }
  space(id: string) { const r = this.store.space(id); if (!r) throw new SpacesError("There is no such shared workspace."); return r; }
  /** Active workspaces whose name matches what he said. */
  byName(name: string) { const want = name.trim().toLowerCase(); return this.active().filter((s) => s.name.toLowerCase() === want || s.id === name.trim()); }

  /** His signing identity, made the first time (with his first name). */
  identity(name?: string): Identity {
    const had = this.store.identity();
    if (had) return had;
    const first = cleanFirstName(name?.split(/\s+/)[0]);
    if (!first) throw new SpacesError(NEED_NAME);
    const made = makeIdentity(first);
    this.store.setIdentity(made);
    return made;
  }
  /** Starts the sync program (throws its own plain words when it is missing) and gives its device id. */
  async ensureSync(): Promise<string> { await this.sync.start(); return this.sync.deviceId(); }

  private told(r: SpaceRecord, key: string, words: string, what?: Happened) {
    if (r.told.includes(key)) return;
    r.told.push(key);
    this.store.saveSpace(r);
    this.o.told?.(r, words, what);
  }
  private folderFor(name: string): string {
    const base = folderNameFor(name);
    mkdirSync(this.o.root, { recursive: true });
    for (let i = 1; i < 100; i++) {
      const p = path.join(this.o.root, i === 1 ? base : `${base} ${i}`);
      if (!existsSync(p)) return p;
    }
    throw new SpacesError("There are too many folders with that name already. Choose another name.");
  }
  private keptFor = (id: string) => path.join(this.o.root, ".kept", id);
  private nextMembers(r: SpaceRecord, change: (people: Member[]) => Member[], extra: Partial<Members> = {}): Members {
    const me = this.identity();
    const doc = r.members!;
    return signMembers({ workspace: r.id, name: r.name, version: doc.version + 1, made_at: this.now().toISOString(), creator: doc.creator, people: change(doc.people.map((p) => ({ ...p }))), ...(extra.closed ? { closed: true } : {}) }, me);
  }

  /* ---------------- making, inviting, joining ---------------- */

  async create(rawName: string, myName?: string): Promise<SpaceRecord> {
    const name = cleanSpaceName(rawName);
    if (!name) throw new SpacesError("Give the workspace a name of letters and numbers, like Hall job.");
    if (this.byName(name).length) throw new SpacesError(`There is already a shared workspace called ${name}. Choose another name.`);
    const me = this.identity(myName);
    const device = await this.ensureSync();
    const id = `ws-${randomBytes(10).toString("hex")}`;
    const folder = this.folderFor(name);
    prepareFolder(folder);
    const at = this.now().toISOString();
    const members = signMembers({ workspace: id, name, version: 1, made_at: at, creator: me.id, people: [{ id: me.id, name: me.name, names: [], device, key: me.key, added_at: at }] }, me);
    const r: SpaceRecord = { id, name, path: folder, kept: this.keptFor(id), state: "on", me: me.id, creator: me.id, creator_key: me.key, creator_device: device, creator_name: me.name, members, made_at: at, ignored: 0, told: [] };
    this.store.saveSpace(r);
    saveMembersFile(folder, members);
    await this.applySync();
    return r;
  }

  /** An invite to a workspace he made: a code (and the long code that carries the offer itself). posted: the offer is in the mailbox. */
  async invite(spaceId: string, forName?: string): Promise<{ code: string; long: string; expires_at: string; posted: boolean; invite: string }> {
    const r = this.space(spaceId);
    const me = this.identity();
    if (r.state !== "on") throw new SpacesError(`${r.name} is not open for invites (${r.state === "joining" ? "he is still waiting to be let in" : "he is no longer in it"}).`);
    if (r.creator !== me.id) throw new SpacesError(ONLY_CREATOR(r.creator_name));
    const open = this.store.invites().filter((i) => i.space === r.id && !i.used_at && Date.parse(i.expires_at) > this.now().getTime());
    if (current(r.members).length + open.length >= MAX_PEOPLE) throw new SpacesError(`A shared workspace holds up to ${MAX_PEOPLE} people, counting invites still open.`);
    const called = forName === undefined || forName.trim() === "" ? null : cleanFirstName(forName);
    if (forName && forName.trim() && !called) throw new SpacesError("Give the person's first name in letters, like Ben.");
    const device = await this.ensureSync();
    const code = makeCode();
    const { topic, key, hash } = fromCode(code);
    const invite = randomBytes(8).toString("hex");
    const expires_at = new Date(this.now().getTime() + INVITE_HOURS * HOUR).toISOString();
    const offer: Offer = { t: "offer", v: 1, invite, workspace: { id: r.id, name: r.name }, from: { id: me.id, name: me.name, device, key: me.key }, expires_at };
    const sealed = seal("offer", offer, key);
    const rec: InviteRecord = { id: invite, space: r.id, code_hash: hash, made_at: this.now().toISOString(), expires_at, used_at: null, used_by: null, posted_at: null, looked_at: null, for_name: called };
    this.store.step(() => { this.store.saveInvite(rec); this.store.setInviteSecret(invite, { topic, key: key.toString("base64url"), offer: sealed }); });
    let posted = false;
    try { await this.o.mailbox.post(topic, sealed); posted = true; rec.posted_at = this.now().toISOString(); this.store.saveInvite(rec); }
    catch (error) { if (!(error instanceof MailboxDown)) throw error; }
    return { code: showCode(code), long: longCode(code, sealed), expires_at, posted, invite };
  }

  /** Joins with a code he was given (short, through the mailbox; or long, carrying the offer). reply: the code to send back by hand. */
  async join(given: string, myName?: string): Promise<{ space: SpaceRecord; reply?: string; mailboxDown?: boolean }> {
    const long = readLongCode(given);
    const code = long?.code ?? readCode(given);
    if (!code) throw new SpacesError("That is not an invite code: an invite code is 26 letters and numbers, in groups.");
    const { topic, key } = fromCode(code);
    let texts: string[];
    if (long) texts = [long.sealed];
    else {
      try { texts = await this.o.mailbox.read(topic); }
      catch (error) { if (error instanceof MailboxDown) throw new SpacesError("The mailbox invites go through could not be reached just now. Try again in a minute, or ask the person who invited him for the long code instead."); throw error; }
    }
    const offers = texts.map((t) => checkOffer(open("offer", t, key))).filter((o): o is Offer => !!o);
    const offer = offers.at(-1);
    if (!offer) throw new SpacesError(NO_INVITE);
    if (Date.parse(offer.expires_at) <= this.now().getTime()) throw new SpacesError("That invite is more than 24 hours old, so it no longer works. Ask for a new one.");
    const me = this.identity(myName);
    if (offer.from.id === me.id) throw new SpacesError("That is his own invite: it is for the person he invites.");
    const had = this.store.space(offer.workspace.id);
    if (had && (had.state === "on" || had.state === "joining")) throw new SpacesError(`He is already in ${had.name}${had.state === "joining" ? " (waiting to be let in)" : ""}.`);
    const device = await this.ensureSync();
    const folder = had && existsSync(had.path) ? had.path : this.folderFor(offer.workspace.name);
    prepareFolder(folder);
    const r: SpaceRecord = {
      id: offer.workspace.id, name: offer.workspace.name, path: folder, kept: this.keptFor(offer.workspace.id), state: "joining", me: me.id,
      creator: offer.from.id, creator_key: offer.from.key, creator_device: offer.from.device, creator_name: offer.from.name,
      members: null, made_at: this.now().toISOString(), ignored: 0, told: [],
    };
    this.store.saveSpace(r);
    await this.applySync();
    const answer: Answer = { t: "answer", v: 1, invite: offer.invite, workspace: r.id, from: { id: me.id, name: me.name, device, key: me.key } };
    const sealed = seal("answer", answer, key);
    if (long) return { space: r, reply: replyCode(sealed) };
    try { await this.o.mailbox.post(topic, sealed); return { space: r }; }
    catch (error) { if (error instanceof MailboxDown) return { space: r, reply: replyCode(sealed), mailboxDown: true }; throw error; }
  }

  /** The inviter's side: the first good answer to an open invite lets that person in. */
  private accept(invite: InviteRecord, answer: Answer): Member | null {
    const r = this.store.space(invite.space);
    const me = this.identity();
    if (!r || r.state !== "on" || r.creator !== me.id || !r.members) return null;
    if (invite.used_at || Date.parse(invite.expires_at) <= this.now().getTime()) return null;
    if (answer.invite !== invite.id || answer.workspace !== r.id || answer.from.id === me.id) return null;
    if (current(r.members).some((p) => p.id === answer.from.id || p.device === answer.from.device)) return null;
    if (current(r.members).length >= MAX_PEOPLE) return null;
    const at = this.now().toISOString();
    const person: Member = { id: answer.from.id, name: answer.from.name, names: invite.for_name && invite.for_name.toLowerCase() !== answer.from.name.toLowerCase() ? [invite.for_name] : [], device: answer.from.device, key: answer.from.key, added_at: at };
    const doc = this.nextMembers(r, (people) => [...people.filter((p) => p.id !== person.id), person]);
    // The invite is used, and the person added, in one step.
    this.store.step(() => {
      invite.used_at = at; invite.used_by = person.id;
      this.store.saveInvite(invite);
      this.store.setInviteSecret(invite.id, undefined);
      r.members = doc;
      this.store.saveSpace(r);
    });
    saveMembersFile(r.path, doc);
    this.o.told?.(r, `${person.name} has joined the shared workspace ${r.name}.`, { kind: "joined", person: person.name });
    return person;
  }

  /** The reply code a person sent back by hand (when the mailbox could not be reached). */
  async acceptReply(reply: string): Promise<{ space: SpaceRecord; person: Member }> {
    const sealed = readReplyCode(reply);
    if (!sealed) throw new SpacesError("That is not a reply code.");
    for (const inv of this.openInvites()) {
      const secret = this.store.inviteSecret(inv.id);
      const answer = secret && checkAnswer(open("answer", sealed, Buffer.from(secret.key, "base64url")));
      if (!answer) continue;
      const person = this.accept(inv, answer);
      if (!person) break;
      await this.applySync();
      await this.sync.scan(inv.space, ".tavi/members").catch(() => undefined);
      return { space: this.space(inv.space), person };
    }
    throw new SpacesError("That reply code does not answer an open invite: the invite may already be used, or more than 24 hours old.");
  }
  private openInvites = () => this.store.invites().filter((i) => !i.used_at && Date.parse(i.expires_at) > this.now().getTime());

  /** While an invite is open: look in its mailbox for an answer, and post the offer again every few hours. Expired invites lose their key. */
  async watchInvites(force = false): Promise<void> {
    const now = this.now().getTime();
    for (const inv of this.store.invites()) {
      const secret = this.store.inviteSecret(inv.id);
      if (!secret) continue;
      if (inv.used_at || Date.parse(inv.expires_at) <= now || this.store.space(inv.space)?.state !== "on") { this.store.setInviteSecret(inv.id, undefined); continue; }
      try {
        if (force || !inv.looked_at || now - Date.parse(inv.looked_at) >= LOOK_MS) {
          inv.looked_at = new Date(now).toISOString();
          this.store.saveInvite(inv);
          const key = Buffer.from(secret.key, "base64url");
          for (const text of await this.o.mailbox.read(secret.topic)) {
            const answer = checkAnswer(open("answer", text, key));
            if (!answer) continue;
            if (this.accept(inv, answer)) { await this.applySync(); await this.sync.scan(inv.space, ".tavi/members").catch(() => undefined); }
            break; // the first good answer wins; any later one is refused
          }
        }
        if (!inv.used_at && (!inv.posted_at || now - Date.parse(inv.posted_at) >= REPOST_MS)) {
          await this.o.mailbox.post(secret.topic, secret.offer);
          inv.posted_at = new Date(now).toISOString();
          this.store.saveInvite(inv);
        }
        this.mailboxDownSaid = false;
      } catch (error) {
        if (!(error instanceof MailboxDown)) throw error;
        if (!this.mailboxDownSaid) this.log("The invite mailbox could not be reached; trying again shortly.");
        this.mailboxDownSaid = true;
      }
    }
  }

  /* ---------------- who is in it ---------------- */

  /** Reads each workspace's members record, takes the newest good one, and does what follows from it. */
  async refresh(): Promise<void> {
    let changed = false;
    for (const r of this.active()) {
      const me = this.identity();
      const { doc, bad } = newestMembers(r.path, r.id, r.creator_key, r.members?.version ?? 0);
      if (bad) { r.ignored += bad; this.store.saveSpace(r); this.told(r, "members-bad", `A file in the shared workspace ${r.name} claimed to say who is in it, but it was not signed by ${r.creator_name}, so it was ignored. Nothing changed.`); }
      if (doc) { r.members = doc; this.store.saveSpace(r); changed = true; }
      if (r.creator === me.id && r.members) {
        if (!membersFileThere(r.path, r.members.version)) saveMembersFile(r.path, r.members); // put back a deleted copy
        for (const who of leftNotes(r.path, r.id, r.members)) {
          if (who.id === me.id) continue;
          const last = this.lastNumber(r, who.id);
          r.members = this.nextMembers(r, (people) => people.map((p) => p.id === who.id ? { ...p, removed_at: this.now().toISOString(), last_n: last } : p));
          this.store.saveSpace(r);
          saveMembersFile(r.path, r.members);
          this.o.told?.(r, `${who.name} has left the shared workspace ${r.name}.`, { kind: "left", person: who.name });
          changed = true;
        }
        continue;
      }
      if (!r.members) continue;
      const mine = r.members.people.find((p) => p.id === me.id);
      if (r.members.closed) { await this.stopSharing(r, "closed"); this.told(r, "closed", `${r.creator_name} closed the shared workspace ${r.name}. His copy of its files stays at ${r.path}; nothing new will arrive.`, { kind: "closed", person: r.creator_name }); changed = true; }
      else if (r.state === "on" && (!mine || mine.removed_at)) { await this.stopSharing(r, "removed"); this.told(r, "removed", `${r.creator_name} took him out of the shared workspace ${r.name}. His copy of its files stays at ${r.path}; nothing new will arrive.`, { kind: "removed", person: "him" }); changed = true; }
      else if (r.state === "joining" && mine && !mine.removed_at) {
        r.state = "on"; this.store.saveSpace(r); changed = true;
        const others = current(r.members).filter((p) => p.id !== me.id).map((p) => p.name);
        this.told(r, "joined", `He is now in the shared workspace ${r.name}${others.length ? `, with ${others.join(", ")}` : ""}. Its files are in ${r.path}.`, { kind: "in" });
      }
    }
    if (changed) await this.applySync();
  }
  private async stopSharing(r: SpaceRecord, state: SpaceState) { r.state = state; this.store.saveSpace(r); }

  /** The folders the sync program should have, from the pinned members records only. */
  folders(): SyncFolder[] {
    const me = this.store.identity()?.id;
    return this.active().map((r) => ({
      id: r.id, label: r.name, path: r.path, kept: r.kept,
      devices: (r.state === "joining" ? [{ id: r.creator_device, name: r.creator_name }] : current(r.members).filter((p) => p.id !== me).map((p) => ({ id: p.device, name: p.name })))
        .map((d) => this.o.addresses ? { ...d, addresses: this.o.addresses } : d),
    }));
  }
  /** Makes the sync program match: started while there is a workspace, stopped when there is none. */
  async applySync(): Promise<void> {
    const folders = this.folders();
    if (!folders.length) { if (this.sync.on) await this.sync.stop(); return; }
    try { await this.sync.start(); } catch { return; } // (missing or faulty: said where it is asked for)
    await this.sync.apply(folders);
  }
  async reachable(): Promise<Set<string>> { try { return this.sync.on ? await this.sync.connected() : new Set(); } catch { return new Set(); } }

  /* ---------------- messages ---------------- */

  private lastNumber(r: SpaceRecord, sender: string): number {
    let last = 0;
    for (const f of messageFiles(r.path)) if (f.sender === sender && f.n > last && !messageProblem(readMessage(f.file), f, r.id, r.members)) last = f.n;
    return last;
  }

  /** Sends his words to some of the people in a workspace: one file, signed, written once. The same key gives the same message. */
  async send(spaceId: string, a: { to: string[]; words: string; reply_to?: string | null; urgent?: boolean; key: string }): Promise<{ record: SentRecord; repeated: boolean }> {
    const r = this.space(spaceId);
    const me = this.identity();
    if (r.state === "joining") throw new SpacesError(`Not sent: ${r.creator_name}'s Tavi has not let him into ${r.name} yet.`);
    if (r.state !== "on") throw new SpacesError(`Not sent: he is no longer in ${r.name}.`);
    if (!a.words.length || a.words.length > MAX_WORDS) throw new SpacesError(`A message is 1 to ${MAX_WORDS} characters.`);
    const people = current(r.members);
    for (const t of a.to) if (t === me.id || !people.some((p) => p.id === t)) throw new SpacesError("Each person it goes to must be someone else in that workspace.");
    const id = `msg_${createHash("sha256").update(`${r.id}|${me.id}|${a.key}`).digest("hex").slice(0, 16)}`;
    const made = this.store.addSent(r.id, id, (n) => ({ id, space: r.id, n, key: a.key, to: [...new Set(a.to)], words: a.words, made_at: this.now().toISOString(), reply_to: a.reply_to ?? null, urgent: a.urgent === true }));
    const s = made.record;
    if (!existsSync(path.join(r.path, ".tavi", "msg", me.id, `${s.n}-${s.id}.json`))) writeMessage(r.path, { workspace: r.id, id: s.id, from: me.id, n: s.n, words: s.words, made_at: s.made_at, reply_to: s.reply_to, urgent: s.urgent, to: s.to }, me);
    await this.sync.scan(r.id, `.tavi/msg/${me.id}`).catch(() => undefined);
    return made;
  }

  /** Messages to him in a workspace that check and have not reached him yet (no receipt of his), oldest first. */
  incoming(spaceId: string): { message: Message; from: Member }[] {
    const r = this.space(spaceId);
    if (r.state !== "on" || !r.members) return [];
    const me = this.identity();
    const out: { message: Message; from: Member }[] = [];
    let bad = 0, forged = false;
    for (const f of messageFiles(r.path)) {
      if (f.sender === me.id) continue;
      const stamp = fileStamp(f.file);
      if (!stamp) continue;
      const seen = this.judged.get(f.file);
      const same = seen?.stamp === stamp;
      let m: Message;
      if (same && seen.ok) m = seen.message!;
      // A bad file stays bad, unless it was from someone not in the record then: judged again when the record changes
      // (a new person's first message can arrive before the record that adds them).
      else if (same && !(seen.unknown && seen.members !== r.members.version)) continue;
      else {
        const doc = readMessage(f.file);
        if (doc === undefined) continue; // still arriving: looked at again next time
        let problem = messageProblem(doc, f, r.id, r.members);
        if (!problem) {
          const first = this.store.number(r.id, f.sender, f.n);
          if (first && first !== f.id) problem = "a running number already used";
          else if (!first) this.store.setNumber(r.id, f.sender, f.n, f.id);
        }
        if (problem) {
          const unknown = problem === "not from anyone in it";
          const counted = same ? seen.counted : false;
          this.judged.set(f.file, { stamp, members: r.members.version, ok: false, unknown, counted: true });
          if (!counted) { bad++; forged ||= !unknown; this.log(`A file in ${r.name} was ignored: ${problem}.`); }
          continue;
        }
        m = doc as Message;
        this.judged.set(f.file, { stamp, members: r.members.version, ok: true, unknown: false, counted: false, message: m });
      }
      if (!m.to.includes(me.id) || hasReceipt(r.path, me.id, m.id, "got")) continue;
      out.push({ message: m, from: r.members.people.find((p) => p.id === m.from)! });
    }
    if (bad) { r.ignored += bad; this.store.saveSpace(r); }
    if (forged) this.told(r, "forged", `Something in the shared workspace ${r.name} looked like a message but was not one its people sent, so it was ignored. Nothing came of it.`);
    return out;
  }

  /** His receipts for messages that reached his Tavi (got) or whose notice went out to his apps (told). */
  async receipt(spaceId: string, ids: string[], kind: "got" | "told"): Promise<number> {
    const r = this.space(spaceId);
    const me = this.identity();
    let n = 0;
    for (const id of ids) if (writeReceipt(r.path, r.id, id, kind, me, this.now().toISOString())) n++;
    if (n) await this.sync.scan(r.id, `.tavi/got/${me.id}`).catch(() => undefined);
    return n;
  }
  /** For one sent message, when each person's receipts say it reached them and their apps were told. */
  receiptsFor(r: SpaceRecord, s: SentRecord): { to: Member | undefined; id: string; got: string | null; told: string | null }[] {
    return s.to.map((id) => {
      const who = r.members?.people.find((p) => p.id === id);
      return { to: who, id, got: who ? receiptAt(r.path, r.id, s.id, "got", who) : null, told: who ? receiptAt(r.path, r.id, s.id, "told", who) : null };
    });
  }

  /* ---------------- removing and leaving ---------------- */

  /** People in a workspace whose name, other name or id is this. */
  match(r: SpaceRecord, who: string): Member[] {
    const w = who.trim().toLowerCase();
    return current(r.members).filter((p) => [p.id, p.name, ...p.names].some((n) => n.toLowerCase() === w));
  }

  async remove(spaceId: string, who: string): Promise<Member> {
    const r = this.space(spaceId);
    const me = this.identity();
    if (r.state !== "on") throw new SpacesError(`He is not in ${r.name} now.`);
    if (r.creator !== me.id) throw new SpacesError(ONLY_CREATOR(r.creator_name));
    const found = this.match(r, who).filter((p) => p.id !== me.id);
    if (!found.length) throw new SpacesError(`No one called ${who} is in ${r.name}. In it: ${current(r.members).filter((p) => p.id !== me.id).map((p) => p.name).join(", ") || "no one else yet"}.`);
    if (found.length > 1) throw new SpacesError(`More than one person in ${r.name} goes by ${who}. Ask him which.`);
    const person = found[0];
    const last = this.lastNumber(r, person.id);
    const doc = this.nextMembers(r, (people) => people.map((p) => p.id === person.id ? { ...p, removed_at: this.now().toISOString(), last_n: last } : p));
    r.members = doc;
    this.store.saveSpace(r);
    saveMembersFile(r.path, doc);
    await this.sync.scan(r.id, ".tavi/members").catch(() => undefined);
    await this.applySync();
    return person;
  }

  /** Leaves a workspace: his folder stays (and stays his), the sync stops. The person who made it closes it for everyone. */
  async leave(spaceId: string, closeForEveryone = false): Promise<{ space: SpaceRecord; closed: boolean }> {
    const r = this.space(spaceId);
    const me = this.identity();
    if (r.state !== "on" && r.state !== "joining") throw new SpacesError(`He is not in ${r.name} now.`);
    const creator = r.creator === me.id;
    if (creator && !closeForEveryone) throw new SpacesError(`He made ${r.name}, so if he leaves it closes for everyone: no one can invite or remove anyone after that, and nothing new is shared. Tell him that and ask; if he still wants it, call again with close_for_everyone true.`);
    if (creator && r.members) {
      r.members = this.nextMembers(r, (people) => people, { closed: true });
      this.store.saveSpace(r);
      saveMembersFile(r.path, r.members);
      await this.sync.scan(r.id, ".tavi/members").catch(() => undefined);
    } else if (r.state === "on") {
      writeLeft(r.path, r.id, me);
      await this.sync.scan(r.id, ".tavi/left").catch(() => undefined);
    }
    // A moment for the note to go out while the other PCs are on, then this folder is no longer shared.
    if (this.sync.on && (this.o.settleMs ?? 3000) > 0) await new Promise((resolve) => setTimeout(resolve, this.o.settleMs ?? 3000));
    for (const inv of this.store.invites()) if (inv.space === r.id) this.store.setInviteSecret(inv.id, undefined);
    r.state = creator ? "closed" : "left";
    this.store.saveSpace(r);
    await this.applySync();
    return { space: r, closed: creator };
  }
}

