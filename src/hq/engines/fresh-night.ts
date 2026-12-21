// A fresh engine session for each bot's main conversation, once a night (21 December 2026).
//
// Each bot has one never-ending main conversation with the owner, and the engine kept one session for it for as long as
// nothing else started a new one. Measured that day: a brand-new session cost about 50,000 tokens on its first call, while
// the lead's months-old one sat at about 110,000 even straight after the engine had summarised it, so the engine summarised
// about one turn in four, each a 40 to 60 second stall, on a call too. The engine's own docs advise a new session daily. So
// once a night, after the memory keeper (proactive/scheduler.ts), each bot's record of its main conversation's session
// (engine_sessions) is forgotten, and its next turn there opens a fresh session by the path that already exists
// (hermes.ts create), carried over the earlier conversation and given the whole Context and the recent conversation
// (sessions.ts carry, turn-words.ts). His history rows and the conversation's generation are untouched, so his screen
// shows the same conversation; never hq.fresh() / newConversation(), which start a new one. The old session stays in the
// engine's store: nothing is deleted.
//
// - Only when the team is quiet (hq.ts teamQuiet: no call, nothing running, pending or starting, the engine settled, every
//   bot idle or only waiting for his tap). Quiet is looked at once on each of the scheduler's 30-second ticks until 5 am,
//   as helper.ts's watch looks once at a time: no loop and no timer of its own. A night that is never quiet is skipped.
// - A bot whose main conversation has had no turn since its session was made is left alone (nothing to gain), and a bot
//   with an approval card of his still waiting there is left for the next night (what it asked is in that session).
// - A bot that cannot be changed never stops the others. One audit line for each bot moved: the bot, the lanes and how big
//   the old session's prompt had grown, when known. Never a word of the conversation.
// - engine.fresh_each_night (PC only) turns it off.
import type { Bot } from "../contract.js";
import { db } from "../../store/db.js";
import { audit } from "../../store/log.js";
import { getSettings } from "../../store/settings.js";
import { forgetMainSessions } from "./sessions.js";
import { forgetSession, promptSize } from "./turn-words.js";

export type FreshNightTeam = {
  /** Nothing going on (hq.ts teamQuiet, with a bot only waiting for his tap counted as quiet). */
  quiet(): boolean;
  /** The team's live bots on the engine. */
  bots(): Bot[];
};
let team: FreshNightTeam | undefined;
/** HQ sets its team here when it starts (v3); returns the way to take it away. */
export function setFreshNightTeam(next: FreshNightTeam): () => void {
  team = next;
  return () => { if (team === next) team = undefined; };
}

/** The night it was last done (bookkeeping in the settings table, not a setting). */
const DONE_KEY = "fresh_sessions_day";

/** An approval card of his is still waiting in this bot's main conversation (turns/index.ts keeps it as a row there). */
export function cardWaiting(bot: Bot, now = new Date()): boolean {
  return !!db.prepare(`SELECT 1 FROM bot_rows r JOIN approvals a ON a.id = json_extract(r.body_json, '$.ref')
    WHERE r.bot = ? AND r.generation = ? AND r.kind = 'card' AND json_extract(r.body_json, '$.card') = 'approval'
      AND json_extract(r.body_json, '$.state') = 'waiting' AND a.status = 'pending' AND a.expires_at > ? LIMIT 1`).get(bot.id, bot.generation, now.toISOString());
}

/** off: the setting is off; done: already done tonight; no-team: HQ is not running; busy: not quiet, looked at again on
 *  the next tick; fresh: done now. */
export type FreshNight = "off" | "done" | "no-team" | "busy" | "fresh";

/** One look, from a scheduler tick between 2 and 5 am once the memory keeper has run (proactive/scheduler.ts). day: the
 *  local day, so it is done once a night. */
export function freshNight(day: string, now = new Date()): FreshNight {
  if ((db.prepare("SELECT value FROM settings WHERE key = ?").get(DONE_KEY) as { value: string } | undefined)?.value === day) return "done";
  if (!getSettings()["engine.fresh_each_night"]) return "off";
  if (!team) return "no-team";
  if (!team.quiet()) return "busy";
  db.prepare("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(DONE_KEY, day);
  let bots: Bot[];
  try { bots = team.bots(); } catch { return "fresh"; }
  for (const bot of bots) {
    let id = "";
    try {
      id = bot.id;
      if (cardWaiting(bot, now)) { audit("system", "engine.fresh_night_skipped", id, { bot: id, why: "card_waiting" }); continue; }
      const gone = forgetMainSessions(bot);
      if (!gone.length) continue;
      const tokens = promptSize(gone.find((g) => g.lane === "chat")?.session ?? gone[0].session);
      for (const g of gone) forgetSession(g.session);
      audit("system", "engine.fresh_night", id, { bot: id, lanes: gone.map((g) => g.lane), ...(tokens === undefined ? {} : { prompt_tokens: tokens }) });
    } catch (err) {
      console.warn(`[fresh night] ${id || "a bot"}: ${err instanceof Error ? err.message.slice(0, 200) : "failed"}`);
      try { audit("system", "engine.fresh_night_skipped", id || null, { bot: id || null, why: "failed" }); } catch { /* the others still go on */ }
    }
  }
  return "fresh";
}
