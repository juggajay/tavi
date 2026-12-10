// Problems the bots report with report_problem (the harness audit of 9 December 2026): their setup stopped them or made
// the work worse. Kept in the audit log as "problem.reported", one row a day for each bot, kind and tool, with a count:
// a bot that meets the same broken tool twenty times in a day makes one row, not twenty. The detail is the bot's own
// words about its tools, kept only when the private-words filter passes them. Nothing here fixes anything or tells the
// owner anything; the desktop shows a quiet weekly count, and scripts/turn-usage.mjs lists them.
import { db } from "./db.js";
import { localDay } from "../time.js";
import { getBot, leadBot } from "../hq/bots.js";
import { privacyReason, privateWords } from "../web/privacy.js";

export const PROBLEM_KINDS = ["tool_failed", "wrong_result", "missing_tool", "missing_file", "sign_in_broken", "instructions_conflict", "other"] as const;
/** model_refused is the app's own, never a bot's: OpenAI refused a model (src/guest/openaiModels.ts). */
export type ProblemKind = (typeof PROBLEM_KINDS)[number] | "model_refused";
type Saved = { bot: string; kind: ProblemKind; tool: string | null; detail: string; count: number; day: string; first: string; last: string };
export type Problem = { bot: string; name: string; kind: ProblemKind; tool: string | null; detail: string; count: number; days: number; last: string };

const LEFT_OUT = "(left out: the words held something private)";
/** The detail, or a plain note in its place when the private-words filter would not let it leave the PC. */
function cleaned(detail: string): string {
  try { return privacyReason(detail, privateWords()) ? LEFT_OUT : detail; } catch { return LEFT_OUT; }
}

export function reportProblem(input: { bot: string; kind: ProblemKind; tool?: string | null; detail: string }, now = new Date()): { count: number } {
  const day = localDay(now), tool = input.tool?.trim() || null, detail = cleaned(input.detail.trim());
  const ref = `${day}|${input.bot}|${input.kind}|${tool ?? ""}`;
  const at = now.toISOString();
  const row = db.prepare("SELECT id, detail FROM audit_log WHERE event = 'problem.reported' AND ref = ?").get(ref) as { id: number; detail: string } | undefined;
  if (row) {
    const saved = JSON.parse(row.detail) as Saved;
    const next: Saved = { ...saved, detail, count: saved.count + 1, last: at };
    db.prepare("UPDATE audit_log SET detail = ? WHERE id = ?").run(JSON.stringify(next), row.id);
    return { count: next.count };
  }
  const saved: Saved = { bot: input.bot, kind: input.kind, tool, detail, count: 1, day, first: at, last: at };
  db.prepare("INSERT INTO audit_log (ts, actor, event, ref, detail) VALUES (?, 'system', 'problem.reported', ?, ?)").run(at, ref, JSON.stringify(saved));
  return { count: 1 };
}

/** OpenAI refused a model (src/guest/openaiModels.ts tells once for each model name): a line in the same list, under
 *  the bot whose work it refused, or the lead for the app's own uses (the round table, look-ups, page pictures). The
 *  words are the app's own, so nothing private is in them. */
export function reportModelRefused(input: { bot: string | null; model: string; detail: string }, now = new Date()): void {
  const bot = (input.bot && getBot(input.bot) ? input.bot : leadBot()?.id) ?? "tavi";
  reportProblem({ bot, kind: "model_refused", tool: input.model, detail: input.detail }, now);
}

const since = (days: number, now: Date) => new Date(now.getTime() - days * 86_400_000).toISOString();
/** This week's reports (the last seven days), one entry for each bot, kind and tool, newest first. */
export function listProblems(now = new Date(), days = 7): Problem[] {
  const rows = (db.prepare("SELECT detail FROM audit_log WHERE event = 'problem.reported' AND ts >= ? ORDER BY id").all(since(days, now)) as { detail: string }[])
    .map((r) => JSON.parse(r.detail) as Saved).filter((r) => r.last >= since(days, now));
  const grouped = new Map<string, Problem>();
  for (const r of rows) {
    const key = `${r.bot}|${r.kind}|${r.tool ?? ""}`;
    const p = grouped.get(key) ?? { bot: r.bot, name: getBot(r.bot)?.name ?? "A former bot", kind: r.kind, tool: r.tool, detail: r.detail, count: 0, days: 0, last: r.last };
    p.count += r.count; p.days++;
    if (r.last >= p.last) { p.last = r.last; p.detail = r.detail; }
    grouped.set(key, p);
  }
  return [...grouped.values()].sort((a, b) => b.last.localeCompare(a.last));
}
export const problemsThisWeek = (now = new Date()) => listProblems(now).length;
