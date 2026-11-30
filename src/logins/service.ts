import type { GuardClient } from "../hq/guardClient.js";
import { getBot, listBots } from "../hq/bots.js";
import { HANDLE, LOGIN_INPUT, siteOrigin } from "./shape.js";

type LoginGuard = Pick<GuardClient, "listLogins" | "addLogin" | "removeLogin">;
let guard: LoginGuard | undefined;
export function installLogins(next: LoginGuard) { guard = next; return () => { if (guard === next) guard = undefined; }; }
function ready() { if (!guard) throw new Error("Saved logins are not ready. Try again."); return guard; }
function computer(id: unknown) {
  const bot = typeof id === "string" && getBot(id);
  if (!bot || !bot.computer) throw new Error("Choose a bot with a computer.");
  return bot;
}
export async function loginsScreen() {
  const bots = [];
  for (const bot of listBots().filter(b => b.computer)) {
    try { bots.push({ id: bot.id, name: bot.name, logins: await ready().listLogins(bot.id), error: "" }); }
    catch { bots.push({ id: bot.id, name: bot.name, logins: [], error: "The list is unavailable. Start this bot once and check the safety switch." }); }
  }
  return { bots };
}
export async function saveLogin(value: Record<string, unknown>) {
  const bot = computer(value.bot);
  const { bot: _bot, ...fields } = value;
  const input = LOGIN_INPUT.safeParse(fields);
  if (!input.success) throw new Error("Use a label of 1 to 80 characters, a sign-in value of 1 to 200 and a password of 1 to 500, without line breaks. Choose Email, Phone number or User name.");
  const origin = siteOrigin(input.data.origin);
  await ready().addLogin(bot.id, { ...input.data, origin });
  return { ok: true };
}
export async function removeLogin(bot: string, handle: string) {
  computer(bot);
  if (!HANDLE.test(handle)) throw new Error("Choose a saved login to remove.");
  await ready().removeLogin(bot, handle); return { ok: true };
}
export async function botLogins(id: string) {
  const bot = getBot(id);
  if (!bot) throw new Error("Choose a bot on the team.");
  if (!bot.computer) return [];
  return (await ready().listLogins(id)).flatMap(i => i.kind === "login" ? [{ label: i.label, site: i.origin }] : []);
}
