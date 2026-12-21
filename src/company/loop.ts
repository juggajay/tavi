// The company line's loop in a person's Tavi: every few seconds it asks the line what is waiting, and for each message
// puts the sender's exact words in the lead's conversation under their name, with a normal notice (urgent if they
// marked it so) so it reaches his phone and is said on a call, then tells the line it arrived, and later that his apps
// were told. No model sees the words on the way in and nothing rewrites them. A colleague's message starts no turn: the
// bot is not asked to do anything about it (it is told only what the standing words say: company/words.ts).
import { db, nowIso } from "../store/db.js";
import { audit } from "../store/log.js";
import { queueNotification } from "../proactive/notify.js";
import { addFolder, folderProblem, listFolderRows } from "../files/library.js";
import type { Bot, Row, RowBody } from "../hq/contract.js";
import { LineDown, type LineClient, type LineMessage } from "./client.js";
import { ensureInbox, inboxRow, type InboxRow } from "./inbox.js";

export type CompanyLoopDeps = {
  client: LineClient;
  /** The lead bot, whose conversation a colleague's message goes into. */
  lead(): Bot | undefined;
  /** A line in a bot's conversation that starts no turn (hq turns.post). */
  post(bot: string, body: RowBody): Row | null;
  /** Gets queued notices out to his apps (proactive/notify.ts deliverDue). */
  deliver(): Promise<void>;
  log?: (line: string) => void;
  /** A shared workspace this loop reads (src/spaces), not the company line: its id (kept with each message here) and name. */
  line?: { id: string; name: string };
  /** Called inside the arrival's own step (src/spaces/record.ts, a workspace's record of what happened): if it throws,
   *  the message is not taken and is tried again. Not given for the company line. */
  recorded?: (m: LineMessage, row: Row) => void;
};

/** How a colleague is named on their message in his conversation, and so in the bot's recent conversation. */
export const colleagueName = (name: string) => `${name} (colleague)`;
const FOLDER_KEY = "company:folder-linked";
const linkedBefore = (key: string) => (db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
const keepLinked = (key: string, value: string) => db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
const FOLDER_EVERY_MS = 5 * 60_000;

export function createCompanyLoop(deps: CompanyLoopDeps) {
  const space = deps.line;
  const log = deps.log ?? ((line: string) => console.warn(space ? `[spaces] ${space.name}: ${line}` : `[company] ${line}`));
  // The company line's words and marks, or a shared workspace's: its name with each message, its own folder and label.
  const who = (name: string) => space ? `${name} · ${space.name} (colleague)` : colleagueName(name);
  const where = space ? ` (${space.name})` : "";
  const source = space ? `space:${space.id}` : "company";
  const folderKey = space ? `space:${space.id}:folder-linked` : FOLDER_KEY;
  const line = space?.id ?? null;
  let down = false, problem = "", folderAt = -Infinity, running: Promise<void> | null = null;
  ensureInbox();

  // Said once for each new problem, not every few seconds.
  const wentDown = (error: unknown) => {
    const words = error instanceof LineDown ? "The company line is not answering. Trying again every few seconds."
      : space ? `The shared workspace could not be read: ${error instanceof Error ? error.message : String(error)}`
      : `The company line refused this Tavi: ${error instanceof Error ? error.message : String(error)}`;
    if (words !== problem) log(words);
    problem = words; down = true;
  };
  const cameBack = () => { if (problem) log(space ? "It can be read again." : "The company line is answering again."); problem = ""; down = false; };

  /** One message into his conversation, in one step with its record here: all of it or none. */
  function arrive(lead: Bot, m: LineMessage): boolean {
    if (inboxRow(m.id)) return false; // already in his conversation (the line just had not heard yet)
    if (typeof m.words !== "string" || !/^msg_[a-f0-9]{16}$/.test(m.id)) return false;
    db.exec("SAVEPOINT company_arrive");
    try {
      const row = deps.post(lead.id, { kind: "message", from: "other-bot", who: who(m.from_name), text: m.words, via: "bot" });
      if (!row) throw new Error("The lead's conversation could not be found.");
      const notice = queueNotification({ title: `Message from ${m.from_name}${where}`, spoken: `${m.from_name} sent you a message${space ? ` in ${space.name}` : ""}: ${m.words}`, priority: m.urgent ? "urgent" : "normal", source: `${source}:${m.id}` });
      db.prepare("INSERT INTO company_inbox (id, sender, sender_name, words, made_at, reply_to, urgent, bot, generation, seq, notification, arrived_at, line) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(m.id, m.from, m.from_name, m.words, m.made_at, m.reply_to, m.urgent ? 1 : 0, row.bot, row.generation, row.seq, notice, nowIso(), line);
      deps.recorded?.(m, row);
      audit("system", "company.arrived", m.id, { from: m.from, urgent: m.urgent, ...(line ? { line } : {}) });
      db.exec("RELEASE company_arrive");
      return true;
    } catch (error) {
      db.exec("ROLLBACK TO company_arrive; RELEASE company_arrive");
      log(`A message could not be put in the conversation: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** Tells the line about every arrival it has not heard of yet. */
  async function tellDelivered() {
    const rows = db.prepare("SELECT id FROM company_inbox WHERE delivered_told = 0 AND line IS ? ORDER BY arrived_at LIMIT 100").all(line) as Pick<InboxRow, "id">[];
    if (!rows.length) return;
    await deps.client.delivered(rows.map((r) => r.id));
    const mark = db.prepare("UPDATE company_inbox SET delivered_told = 1 WHERE id = ?");
    for (const r of rows) mark.run(r.id);
  }
  /** Tells the line which messages' notices have gone out to his apps. */
  async function tellSeen() {
    const rows = db.prepare("SELECT c.id FROM company_inbox c JOIN notifications n ON n.id = c.notification WHERE c.seen_told = 0 AND c.line IS ? AND n.delivered_at IS NOT NULL ORDER BY c.arrived_at LIMIT 100").all(line) as Pick<InboxRow, "id">[];
    if (!rows.length) return;
    await deps.client.seen(rows.map((r) => r.id));
    const mark = db.prepare("UPDATE company_inbox SET seen_told = 1 WHERE id = ?");
    for (const r of rows) mark.run(r.id);
  }
  /** The company's shared folder (or a shared workspace's), linked once as a read-only linked folder of his files (files/library.ts). */
  async function linkFolder() {
    if (Date.now() - folderAt < FOLDER_EVERY_MS) return;
    folderAt = Date.now();
    const shared = await deps.client.folder();
    if (!shared || linkedBefore(folderKey) === shared) return;
    const { real, problem } = folderProblem(shared);
    const already = real && listFolderRows().some((f) => f.path.toLowerCase() === real.toLowerCase());
    if (problem && !already && !/^That overlaps a folder I already read/.test(problem)) { log(`The company's shared folder could not be linked yet: ${problem}`); return; }
    if (!problem) addFolder(shared, space ? space.name : "Company files");
    keepLinked(folderKey, shared);
    audit("system", "company.folder_linked", null, { linked: !problem, ...(line ? { line } : {}) });
  }

  async function once() {
    const lead = deps.lead();
    if (!lead) return;
    try {
      await tellDelivered(); // (arrivals from before a restart, or while the line was away)
      const waiting = await deps.client.waiting();
      cameBack();
      let arrived = 0;
      for (const m of waiting) if (arrive(lead, m)) arrived++;
      await tellDelivered();
      if (arrived) await deps.deliver();
      await tellSeen();
    } catch (error) { wentDown(error); return; }
    try { await linkFolder(); }
    catch (error) { if (!(error instanceof LineDown)) log(`The company's shared folder could not be linked: ${error instanceof Error ? error.message : String(error)}`); }
  }
  return {
    /** One look at the line. Never throws; a look already under way is joined, not doubled. */
    tick: () => running ??= once().finally(() => { running = null; }),
    /** Resolves when no look is under way. */
    idle: () => running ?? Promise.resolve(),
    get down() { return down; },
  };
}
export type CompanyLoop = ReturnType<typeof createCompanyLoop>;
