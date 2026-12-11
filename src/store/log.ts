// The logbook: every meaningful thing the system does, plus the searchable conversation history.
import { db, nowIso } from "./db.js";
import { bus } from "../events.js";

const insertAudit = db.prepare("INSERT INTO audit_log (ts, actor, event, ref, detail) VALUES (?, ?, ?, ?, ?)");
const insertConversation = db.prepare("INSERT INTO conversation_log (ts, role, channel, text, job_id, bot_id, conversation_key) VALUES (?, ?, ?, ?, ?, ?, ?)");
export function botForJob(job: string | null): string | null {
  return job?.match(/^lh-([a-z0-9][a-z0-9-]{0,24})-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/)?.[1] ?? null;
}

/** helper: a request to another computer's helper (Stage 11), or that helper connecting. guest: the round table's second
 * assistant (Stage 17): everything sent to it and everything it said. */
export type Actor = "user" | "voice" | "brain" | "broker" | "system" | "helper" | "guest";

export function audit(actor: Actor, event: string, ref?: string | null, detail?: unknown) {
  insertAudit.run(nowIso(), actor, event, ref ?? null, detail === undefined ? null : JSON.stringify(detail));
}

/** channel proactive: something the assistant said first (a routine, a follow-up, a finished job). table: a line said at
 * a round table (Stage 17), the assistant's (role assistant) or the guest's (role guest). */
export type Channel = "voice" | "typed" | "system" | "test" | "proactive" | "siri" | "table";

/** botId: the bot the line belongs to when there is no turn of its own to tell (a call's line the voice answered itself). */
export function logConversation(role: "user" | "assistant" | "system" | "guest", channel: Channel, text: string, jobId: string | null = null, botId: string | null = null) {
  const t = text.trim();
  if (!t) return;
  const at = nowIso();
  const bot = botForJob(jobId) ?? botId;
  const existing = jobId ? db.prepare("SELECT conversation_key FROM conversation_log WHERE job_id = ? AND bot_id IS ? ORDER BY id LIMIT 1").get(jobId, bot) as { conversation_key: string | null } | undefined : undefined;
  const record = bot ? db.prepare("SELECT generation FROM bots WHERE id = ? AND removed_at IS NULL").get(bot) as { generation: number } | undefined : undefined;
  const conversation = existing ? existing.conversation_key : record ? `${bot}:${record.generation}` : null;
  const r = insertConversation.run(at, role, channel, t, jobId, bot, conversation);
  bus.emit("line", { id: Number(r.lastInsertRowid), role, channel, text: t, at, job_id: jobId });
}

export function searchConversation(query: string, limit = 10) {
  return db
    .prepare(
      `SELECT c.ts, c.role, c.channel, c.text FROM conversation_fts f JOIN conversation_log c ON c.id = f.rowid
       WHERE conversation_fts MATCH ? ORDER BY c.id DESC LIMIT ?`,
    )
    .all(query, limit);
}
