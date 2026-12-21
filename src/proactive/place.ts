// Where a tapped phone alert opens (21 December 2026): an alert about a colleague's message (the company line or a shared
// workspace) or about a shared workspace's files or people opens the lead's conversation at its line; every other alert
// opens the app's home, as before. The place carries the line's own two numbers only (its conversation and its place in
// it): never words, names or ids, as the push service and the phone's lock screen see the payload's address.
import { db } from "../store/db.js";
import { getBot } from "../hq/bots.js";

const hasTable = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
type Line = { bot: string | null; generation: number | null; seq: number | null };

/** The address a notice's alert opens: "/#at=<conversation>.<line>" for a line in the lead's conversation, else "/". */
export function noticePlace(source: string | null | undefined): string {
  const s = source ?? "";
  let line: Line | undefined;
  const message = /^(?:company|space:ws-[a-f0-9]{20}):(msg_[a-f0-9]{16})$/.exec(s);
  if (message && hasTable("company_inbox")) line = db.prepare("SELECT bot, generation, seq FROM company_inbox WHERE id = ?").get(message[1]) as Line | undefined;
  const event = /^space:ws-[a-f0-9]{20}:event:(\d{1,15})$/.exec(s);
  if (event && hasTable("space_events")) line = db.prepare("SELECT bot, generation, seq FROM space_events WHERE n = ?").get(Number(event[1])) as Line | undefined;
  if (!line?.bot || !Number.isSafeInteger(line.generation) || !Number.isSafeInteger(line.seq)) return "/";
  // (the phone opens the lead's conversation: a line in any other bot's is no place to open)
  if (!getBot(line.bot)?.lead) return "/";
  return `/#at=${line.generation}.${line.seq}`;
}
