import type { Bot } from "../contract.js";
import { getBot, listBots, toolboxToken } from "../bots.js";
import { separateWork, twinName, twinSecret, type TurnLane } from "./lanes.js";

/**
 * Whose key a toolbox address is, and whether it is in use now. A bot's address has its key while the bot is on the
 * team. A work twin's address keeps its key while its bot is on the team, whatever engine the bot is on now, but is in
 * use only while the bot is on the engine that has work twins. So the toolbox can tell a key that is wrong (401) from the
 * right key for a profile that isn't in use just now (503, which the engine tries again later instead of parking).
 */
export function toolboxAccess(address: string): { token: string | null; target: { bot: Bot; lane: TurnLane } | null } {
  const bot = getBot(address);
  if (bot) return { token: toolboxToken(bot.id), target: { bot, lane: "chat" } };
  const owner = listBots().find((b) => twinName(b.id) === address);
  if (!owner) return { token: null, target: null };
  return { token: twinSecret(owner.id, "toolbox-token"), target: separateWork(owner) ? { bot: owner, lane: "work" } : null };
}
