import type { GuardClient } from "../hq/guardClient.js";
import { getBot, listBots } from "../hq/bots.js";
import { WAY_NAME, WAY_ACTION, type WaysScreen } from "./shape.js";
import { lessonsFor } from "./lessons.js";

type WaysGuard = Pick<GuardClient, "listWays" | "readWay" | "changeWay">;
let guard: WaysGuard | undefined;
export function installWays(next: WaysGuard) { guard = next; return () => { if (guard === next) guard = undefined; }; }
function ready(id: string) {
  if (!guard || getBot(id)?.engine !== "hermes") throw new Error("Choose a bot with saved ways and check the safety switch.");
  return guard;
}
export async function waysScreen(): Promise<WaysScreen> {
  const bots: WaysScreen["bots"] = [];
  for (const bot of listBots()) {
    try { bots.push({ id: bot.id, name: bot.name, lessons: lessonsFor(bot.id), ways: bot.engine === "hermes" ? await ready(bot.id).listWays(bot.id) : [], error: "" }); }
    catch { bots.push({ id: bot.id, name: bot.name, lessons: lessonsFor(bot.id), ways: [], error: "Saved ways are unavailable. Start this bot once and check the safety switch." }); }
  }
  return { bots };
}
export async function readWay(bot: string, name: string) {
  if (!WAY_NAME.test(name)) throw new Error("Choose a saved way by its name.");
  return ready(bot).readWay(bot, name);
}
export async function changeWay(bot: string, name: string, action: unknown) {
  if (!WAY_NAME.test(name)) throw new Error("Choose a saved way by its name.");
  return ready(bot).changeWay(bot, name, WAY_ACTION.parse(action));
}
