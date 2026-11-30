import { randomUUID } from "node:crypto";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { db } from "../store/db.js";
import { audit } from "../store/log.js";
import { redact } from "./auth.js";
import { leadBot, getBot } from "../hq/bots.js";
import { registerOperation, requestOperationApproval } from "../broker/broker.js";
import { catalogue, entryFor } from "./catalogue.js";
import { SignInAttempt, SignInProvider, forgetSignIn } from "./auth.js";
import { ConnectionClient, inputText, safeFetch } from "./client.js";
import type { Kept, Level } from "./shape.js";

const key = (id: string) => `connection:${id}`;
const read = (id: string): Kept | undefined => {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key(id)) as { value: string } | undefined;
  return row ? JSON.parse(row.value) : undefined;
};
const save = (id: string, kept: Kept) => db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key(id), JSON.stringify(kept));
const ranks = { off: 0, look: 1, change: 2 };
function noteFailure(id: string, step: string, error: unknown) {
  const words = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  try { audit("system", "connection.failed", id, { step, why: redact(id, words).slice(0, 600) }); } catch { /* the log must never break a refusal */ }
}
export class Connections {
  private pending?: { id: string; attempt: SignInAttempt; provider: SignInProvider; task?: Promise<void> };
  private busy = new Set<string>();
  private messages = new Map<string, string>();
  private live = new Map<string, Set<{ client: ConnectionClient; provider?: SignInProvider }>>();
  private safe = () => true;
  constructor(private fetcher?: typeof fetch, private open?: (url: string) => Promise<void>, private signInMs?: number) {}
  safety(open: () => boolean) { this.safe = open; }
  private ensureOpen() { if (!this.safe()) throw new Error("The safety switch has stopped connected service calls."); }
  private track(id: string, client: ConnectionClient, provider?: SignInProvider) {
    const set = this.live.get(id) ?? new Set(); this.live.set(id, set);
    const running = { client, provider }; set.add(running);
    return () => { set.delete(running); if (!set.size) this.live.delete(id); };
  }
  private stop(id: string) { for (const c of this.live.get(id) ?? []) { c.provider?.stop(); void c.client.close(); } }
  list() {
    return catalogue.map(e => ({ ...e, kept: read(e.id) ?? null, waiting: this.pending?.id === e.id, message: this.messages.get(e.id) ?? "" }))
      .sort((a, b) => Number(!!a.held) - Number(!!b.held) || Number(!!b.kept) - Number(!!a.kept) || a.title.localeCompare(b.title));
  }
  forBot(bot: string) { return this.list().filter(e => e.kept?.bots.includes(bot) && e.kept.level !== "off"); }
  private permitted(id: string, bot: string, tool?: string, change = false) {
    const e = entryFor(id), k = read(id);
    const b = getBot(bot);
    if (e.held || !b || b.servers !== "all" && !b.servers.includes("connections") || !k || k.level === "off" || !k.bots.includes(bot)) throw new Error("This connection is off for this bot.");
    const t = tool ? k.tools.find(t => t.name === tool) : undefined;
    if (tool && (!t || e.leave_off?.includes(tool) && !k.enabled.includes(tool))) throw new Error("This tool is off.");
    if (tool && (change ? k.level !== "change" : !t?.look)) throw new Error(change ? "The owner must choose Look and change on the PC first." : "That tool is a change. Ask for an approval instead.");
    if (change && t?.look) throw new Error("That tool is a look. Use connection_look.");
    return { e, k, t };
  }
  tools(id: string, bot: string) { return this.permitted(id, bot).k.tools.map(t => ({ ...t, kind: t.look ? "look" : "change", enabled: !entryFor(id).leave_off?.includes(t.name) || this.permitted(id, bot).k.enabled.includes(t.name) })); }
  async connect(id: string) {
    const e = entryFor(id);
    if (e.held) throw new Error("Not offered: this service moves money or hires people.");
    if (this.pending || this.busy.has(id)) throw new Error("Another connection attempt is still running.");
    if (!leadBot()) throw new Error("Choose a lead bot first.");
    const old = read(id);
    if (old) save(id, { ...old, level: "off", revision: randomUUID() });
    this.messages.delete(id);
    if (e.sign_in === "none") { await this.initial(id); return; }
    const attempt = new SignInAttempt(this.open, this.signInMs);
    const provider = new SignInProvider(id, url => attempt.redirect(url), attempt.state);
    const pending = { id, attempt, provider, task: undefined as Promise<void> | undefined };
    this.pending = pending;
    let finished = false;
    void attempt.code.catch(error => {
      if (!finished && this.pending === pending) { provider.stop(); forgetSignIn(id); this.messages.set(id, error.message); }
    });
    try { await attempt.listen(); } catch { this.pending = undefined; provider.stop(); attempt.cancel(); throw new Error("The sign-in return address is busy. Try again when the other sign-in has finished."); }
    pending.task = (async () => {
      try {
        const fetcher = safeFetch(e.url, this.fetcher, attempt.signal);
        const result = await auth(provider, { serverUrl: e.url, fetchFn: fetcher });
        if (result === "REDIRECT") {
          const code = await attempt.code;
          if (this.pending !== pending) return;
          await auth(provider, { serverUrl: e.url, authorizationCode: code, fetchFn: fetcher });
        }
        if (this.pending !== pending) return;
        await this.initial(id, provider, () => this.pending === pending && !attempt.signal.aborted, fetcher);
        provider.invalidateCredentials("verifier");
        finished = true;
      } catch (error) {
        noteFailure(id, "sign-in", error);
        if (this.pending === pending) {
          forgetSignIn(id);
          const unsupported = error instanceof Error && /dynamic client registration|registration_endpoint/.test(error.message);
          this.messages.set(id, unsupported ? "This service needs its own set-up first; not supported yet" : error instanceof Error && /Sign-in (did not match|took too long|cancelled)/.test(error.message) ? error.message : "Sign-in could not finish. The connection is off. Try again from Connections.");
        }
      } finally {
        provider.stop(); attempt.cancel();
        if (this.pending === pending) this.pending = undefined;
      }
    })();
  }
  private async initial(id: string, provider?: SignInProvider, valid = () => true, fetcher = this.fetcher) {
    this.busy.add(id);
    const c = new ConnectionClient(entryFor(id), provider, fetcher);
    try {
      await c.connect(); const tools = await c.tools();
      if (!valid()) throw new Error("Sign-in cancelled.");
      save(id, { level: "look", bots: [leadBot()!.id], enabled: [], tools, revision: randomUUID() });
    } catch (error) { noteFailure(id, "first read", error); throw new Error("The service could not be read. The connection is off."); }
    finally { await c.close(); this.busy.delete(id); }
  }
  cancel(id: string) {
    entryFor(id);
    if (this.pending?.id === id) { const p = this.pending; this.pending = undefined; p.provider.stop(); p.attempt.cancel(); forgetSignIn(id); this.messages.set(id, "Sign-in cancelled."); }
  }
  async disconnect(id: string) {
    entryFor(id); if (this.busy.has(id)) throw new Error("Wait for the current check to finish, then disconnect.");
    this.cancel(id); this.stop(id); forgetSignIn(id); db.prepare("DELETE FROM settings WHERE key = ?").run(key(id)); this.messages.delete(id);
  }
  setLevel(id: string, level: Level, pc: boolean) {
    entryFor(id); const k = read(id);
    if (!k || !Object.hasOwn(ranks, level)) throw new Error("Connect on the PC first.");
    if (!pc && ranks[level] > ranks[k.level]) throw new Error("Raise a connection's level on the PC.");
    save(id, { ...k, level, revision: randomUUID() });
    if (level === "off") this.stop(id);
  }
  choose(id: string, bots: string[], enabled: string[]) {
    const e = entryFor(id), k = read(id);
    if (!k || bots.length > 100 || bots.some(b => !getBot(b)) || enabled.some(t => !e.leave_off?.includes(t) || !k.tools.some(x => x.name === t))) throw new Error("Choose existing bots and tools from this connection.");
    save(id, { ...k, bots: [...new Set(bots)], enabled: [...new Set(enabled)], revision: randomUUID() });
  }
  async check(id: string) {
    const e = entryFor(id), k = read(id);
    if (!k || this.busy.has(id)) throw new Error("Connect first, or wait for the current check to finish.");
    this.busy.add(id);
    const provider = e.sign_in === "oauth" ? new SignInProvider(id) : undefined;
    const c = new ConnectionClient(e, provider, this.fetcher);
    try { await c.connect(); const tools = await c.tools(); const current = read(id); if (current) save(id, { ...current, tools, revision: randomUUID() }); }
    catch (error) { noteFailure(id, "check", error); throw new Error("The tool list could not be checked. Try signing in again on the PC."); }
    finally { await c.close(); provider?.stop(); this.busy.delete(id); }
  }
  private async run(id: string, bot: string, tool: string, input: Record<string, unknown>, change: boolean, revision?: string) {
    this.ensureOpen();
    inputText(input); let allowed = this.permitted(id, bot, tool, change);
    if (revision && revision !== allowed.k.revision) throw new Error("The connection changed after this was shown. Ask for a fresh approval.");
    const provider = allowed.e.sign_in === "oauth" ? new SignInProvider(id) : undefined;
    const c = new ConnectionClient(allowed.e, provider, this.fetcher, this.safe);
    const untrack = this.track(id, c, provider);
    try {
      await c.connect();
      if (c.changed) { await this.check(id); }
      allowed = this.permitted(id, bot, tool, change);
      this.ensureOpen();
      if (revision && revision !== allowed.k.revision) throw new Error("The tools changed. Ask for a fresh approval.");
      const result = await c.call(tool, input, change);
      if (c.changed) await this.check(id);
      return result;
    } catch (error) { noteFailure(id, change ? "change" : "look", error); throw new Error("The service gave no clear answer. Check Connections on the PC. A change must never be retried by itself."); }
    finally { await c.close(); provider?.stop(); untrack(); }
  }
  look(id: string, bot: string, tool: string, input: Record<string, unknown>) { return this.run(id, bot, tool, input, false); }
  request(id: string, bot: string, tool: string, input: Record<string, unknown>, summary: string, jobId?: string) {
    this.ensureOpen();
    inputText(input); const { e, k } = this.permitted(id, bot, tool, true);
    if (!summary.trim() || summary.length > 400) throw new Error("Give a short summary of this change.");
    return requestOperationApproval("connection.change", { connection: id, service: e.title, bot, tool, input: JSON.parse(inputText(input)), summary, revision: k.revision }, { jobId });
  }
  register() {
    registerOperation("connection.change", { account: "Connections", declined: "The change was not made.", view: g => {
      const input = JSON.stringify(g.input);
      const parts = Array.from({ length: Math.ceil(input.length / 1800) }, (_, n) => ({ label: n ? `Exact input continued ${n + 1}` : "Exact input", value: input.slice(n * 1800, (n + 1) * 1800) }));
      return { subject: String(g.summary), rows: [{ label: "Service", value: String(g.service) }, { label: "Tool (outside words)", value: String(g.tool) }, ...parts] };
    }, run: async g => {
      try { this.permitted(String(g.connection), String(g.bot), String(g.tool), true); }
      catch { return { status: "refused", message: "This connection is now off for that change." }; }
      try {
        await this.run(String(g.connection), String(g.bot), String(g.tool), g.input as Record<string, unknown>, true, String(g.revision));
        return { status: "accepted", message: "The service answered the approved call. Check the service to confirm the change." };
      } catch { return { status: "unknown", message: "The change has no clear result. Check the service before asking again." }; }
    } });
  }
  async close() {
    const pending = this.pending; if (pending) { this.cancel(pending.id); await pending.task; }
    for (const id of this.live.keys()) this.stop(id);
  }
}
let singleton: Connections | undefined;
export function connectionsService() { if (!singleton) { singleton = new Connections(); singleton.safety(() => false); singleton.register(); } return singleton; }
