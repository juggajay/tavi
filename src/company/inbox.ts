// What came in on the company line, as this Tavi keeps it: one row for each message, written in the same step as its
// line in his conversation, so a message is posted exactly once, also across a restart (the line is told it arrived
// after; a restart in between tells it then, without posting again). Its own table, made when first needed rather than
// as a numbered database change (the pattern of src/brainlink/store.ts): a Tavi with no company never has it.
import { db } from "../store/db.js";
import { COLLEAGUE_WORDS } from "./config.js";
import { FILE_NAMES_WORDS, fileLinesAt } from "../spaces/record.js";

export type InboxRow = { id: string; sender: string; sender_name: string; words: string; made_at: string; reply_to: string | null; urgent: number; bot: string; generation: number; seq: number; notification: string | null; arrived_at: string; delivered_told: number; seen_told: number; line: string | null };

let made = false;
export function ensureInbox() {
  if (made) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS company_inbox (
      id TEXT PRIMARY KEY,                -- the line's own message id (msg_<16 hex>)
      sender TEXT NOT NULL,               -- their id in the company
      sender_name TEXT NOT NULL,
      words TEXT NOT NULL,                -- exactly as they sent them
      made_at TEXT NOT NULL,
      reply_to TEXT,
      urgent INTEGER NOT NULL,
      bot TEXT NOT NULL,                  -- the conversation line it was posted as: bot, generation, seq
      generation INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      notification TEXT,                  -- the notice queued for it
      arrived_at TEXT NOT NULL,
      delivered_told INTEGER NOT NULL DEFAULT 0,  -- the line has been told it arrived
      seen_told INTEGER NOT NULL DEFAULT 0,       -- the line has been told his apps were told
      line TEXT                           -- the shared workspace it came through (src/spaces); null: the company line
    );
    CREATE INDEX IF NOT EXISTS company_inbox_line ON company_inbox(bot, generation, seq);
  `);
  // (a table made before shared workspaces gets the column it lacks; its rows are all the company line's)
  if (!(db.prepare("PRAGMA table_info(company_inbox)").all() as { name: string }[]).some((c) => c.name === "line")) db.exec("ALTER TABLE company_inbox ADD COLUMN line TEXT");
  made = true;
}
const hasInbox = () => made || !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'company_inbox'").get();

export const inboxRow = (id: string) => { ensureInbox(); return db.prepare("SELECT * FROM company_inbox WHERE id = ?").get(id) as InboxRow | undefined; };

/**
 * The outside-words mark for a turn (brain/turn.ts ctx.external), or null. A colleague's message is another person's
 * words: a turn given one it has not answered since (one among these recent conversation lines, after this bot's last
 * answer among them) has read outside words, exactly as a turn that read a web page or an email has, and gets no more
 * than those rules give (memory/scope.ts, profile writes held for his OK, the finds and settings tools). So is a line
 * naming files another person's PC put in a shared workspace (src/spaces/watch.ts): the names are that person's words.
 */
export function colleagueWordsIn(bot: string, generation: number, seqs: readonly number[]): string | null {
  if (!seqs.length) return null;
  const low = Math.min(...seqs), high = Math.max(...seqs);
  const posted = hasInbox() ? (db.prepare("SELECT seq FROM company_inbox WHERE bot = ? AND generation = ? AND seq BETWEEN ? AND ?").all(bot, generation, low, high) as { seq: number }[]).map((r) => r.seq).filter((s) => seqs.includes(s)) : [];
  const files = fileLinesAt(bot, generation, low, high).filter((s) => seqs.includes(s));
  if (!posted.length && !files.length) return null;
  const answered = Number((db.prepare("SELECT MAX(seq) n FROM bot_rows WHERE bot = ? AND generation = ? AND seq BETWEEN ? AND ? AND kind = 'message' AND json_extract(body_json, '$.from') = 'bot'").get(bot, generation, low, high) as { n: number | null }).n ?? 0);
  if (posted.some((s) => s > answered)) return COLLEAGUE_WORDS;
  return files.some((s) => s > answered) ? FILE_NAMES_WORDS : null;
}
