import { db } from "../../store/db.js";

// Keep trial bots hidden after a restart too. Existing bots have no entry and stay on the team.
const key = (bot: string) => `team:trial-only:${bot}`;
export const isActive = (bot: string) => (db.prepare("SELECT value FROM settings WHERE key=?").get(key(bot)) as { value?: string } | undefined)?.value !== "yes";
export function trialOnly(bot: string, hidden: boolean) {
  db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key(bot), hidden ? "yes" : "no");
}
/** The id of a trial copy of a bot (hq.ts runTrial): "try-" and twenty hex digits. Kept for those copies only: a real
 *  bot cannot be given such a name (team/index.ts), so the clean-up of leftover copies can never take a real bot. */
export const TRIAL_ID = /^try-[a-f0-9]{20}$/;
