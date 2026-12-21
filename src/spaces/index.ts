// Shared workspaces in a person's Tavi (21 December 2026). Two people, each with their own complete Tavi on their own
// PC, share one piece of work: one creates a workspace, invites the other with a code, and from then on, for that
// workspace only, they can pass messages word for word (through the company line's loop, inbox and tools) and keep one
// folder of files in step (through the sync program, Syncthing, run as a separate program). With no workspace nothing
// here runs: no program, no timer, no request to anyone.
import { homedir } from "node:os";
import path from "node:path";
import type { Bot, Row, RowBody } from "../hq/contract.js";
import { DATA_DIR } from "../store/db.js";
import { audit } from "../store/log.js";
import { deliverDue, queueNotification } from "../proactive/notify.js";
import { setPoster } from "../company/index.js";
import { createCompanyLoop, type CompanyLoop } from "../company/loop.js";
import { ntfyMailbox, type Mailbox } from "./core/mailbox.js";
import { Spaces, type SpaceRecord } from "./core/spaces.js";
import { syncManager, type SyncManager } from "./sync/manager.js";
import { SYNC_EXE_SHA256, syncExePath } from "./sync/install.js";
import { spaceClient } from "./client.js";
import { setSpaceLines } from "./lines.js";
import { dbStore, sweepInviteSecrets, syncKey } from "./store.js";

export const LOOK_EVERY_MS = 4000;
/** Where workspace folders go: "Tavi shared" in his own user folder, where he can open them in Explorer. Never inside
 *  Tavi's data folder or AppData (so they can be linked as his own files, and never in OneDrive's Documents). */
export const spacesRoot = () => path.join(homedir(), "Tavi shared");
const inside = (child: string, parent: string) => { const rel = path.relative(parent.toLowerCase(), child.toLowerCase()); return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)); };

type Installed = { spaces: Spaces; wake: () => void };
let installed: Installed | undefined;
/** The running shared workspaces (for the lead's tools), or null when Tavi has not installed them. */
export const spacesService = () => installed ?? null;

export type SpacesDeps = { lead(): Bot | undefined; post(bot: string, body: RowBody): Row | null; deliver?: () => Promise<void> };
export type SpacesTest = { sync?: SyncManager; mailbox?: Mailbox; root?: string; everyMs?: number; settleMs?: number; now?: () => Date };

export function installSpaces(deps: SpacesDeps, test: SpacesTest = {}) {
  const root = test.root ?? spacesRoot();
  if (inside(root, DATA_DIR) || (!test.root && /\\appdata\\/i.test(root + "\\"))) throw new Error("Shared workspace folders never go inside Tavi's data folder or AppData.");
  const store = dbStore();
  const deliver = deps.deliver ?? (() => deliverDue());
  const log = (line: string) => console.warn(`[spaces] ${line}`);
  // A plain line in his conversation and a notice, once for each thing that happened (joined, left, removed, closed, ignored).
  const tell = (r: SpaceRecord | null, words: string) => {
    const lead = deps.lead();
    if (lead) deps.post(lead.id, { kind: "message", from: "system", who: r ? `Shared workspace · ${r.name}` : "Shared workspaces", text: words, via: "bot" });
    queueNotification({ title: r ? r.name : "Shared workspaces", spoken: words, priority: "normal", source: r ? `space:${r.id}:notice` : "spaces:notice" });
    audit("system", "spaces.told", r?.id ?? null, { words });
    void deliver().catch(() => undefined);
  };
  const sync = test.sync ?? syncManager({
    exe: syncExePath(), exeSha256: SYNC_EXE_SHA256, homeDir: path.join(DATA_DIR, "spaces", "sync"), network: { kind: "internet" }, log,
    name: () => store.identity()?.name ?? "Tavi", apiKey: syncKey, onGiveUp: (words) => tell(null, words),
  });
  const spaces = new Spaces({ store, sync, mailbox: test.mailbox ?? ntfyMailbox(), root, log, told: (r, words) => tell(r, words), settleMs: test.settleMs, now: test.now });
  sweepInviteSecrets((id) => store.invites().some((i) => i.id === id && !i.used_at && Date.parse(i.expires_at) > Date.now()));

  const loops = new Map<string, CompanyLoop>();
  let timer: NodeJS.Timeout | undefined, closed = false, looking: Promise<void> | null = null;
  const tidyLoops = () => {
    const active = spaces.active();
    for (const r of active) if (!loops.has(r.id)) loops.set(r.id, createCompanyLoop({ client: spaceClient(spaces, r.id), lead: () => closed ? undefined : deps.lead(), post: deps.post, deliver, line: { id: r.id, name: r.name }, log: (line) => log(`${r.name}: ${line}`) }));
    for (const id of [...loops.keys()]) if (!active.some((r) => r.id === id)) loops.delete(id);
  };
  async function once() {
    for (const step of [() => spaces.refresh(), () => spaces.watchInvites()]) {
      try { await step(); } catch (error) { log(error instanceof Error ? error.message : String(error)); }
    }
    tidyLoops();
    for (const loop of loops.values()) await loop.tick();
    if (!spaces.on) await sleep();
  }
  /** One look at every workspace (never throws). Asked for while a look is under way, it is one more look straight after, so it sees what changed meanwhile. */
  let again: Promise<void> | null = null;
  const tick = (): Promise<void> => {
    if (closed) return Promise.resolve();
    if (!looking) return looking = once().finally(() => { looking = null; });
    return again ??= looking.then(() => { again = null; return tick(); });
  };
  /** With a workspace: the sync program and the looks run. Without one: nothing. */
  const wake = () => {
    if (closed || !spaces.on) return;
    if (!timer) {
      timer = setInterval(() => { void tick(); }, test.everyMs ?? LOOK_EVERY_MS);
      timer.unref();
      void spaces.applySync().catch((error: unknown) => log(error instanceof Error ? error.message : String(error)));
    }
    void tick();
  };
  async function sleep() {
    clearInterval(timer); timer = undefined;
    loops.clear();
    await spaces.applySync().catch(() => undefined); // (no workspace left: the program is stopped)
  }
  setSpaceLines(() => spaces.active().filter((r) => r.state === "on").map((r) => ({ id: r.id, name: r.name, client: spaceClient(spaces, r.id) })));
  setPoster(deps.post);
  const mine: Installed = { spaces, wake };
  installed = mine;
  wake();
  return {
    get on() { return spaces.on; },
    spaces,
    tick,
    /** Stops the looks and the sync program; waits for a look under way. */
    close: async () => {
      closed = true;
      clearInterval(timer); timer = undefined;
      await looking?.catch(() => undefined);
      for (const loop of loops.values()) await loop.idle();
      loops.clear();
      await sync.stop().catch(() => undefined);
      if (installed === mine) { installed = undefined; setSpaceLines(undefined); setPoster(undefined); }
    },
  };
}
export type InstalledSpaces = ReturnType<typeof installSpaces>;
