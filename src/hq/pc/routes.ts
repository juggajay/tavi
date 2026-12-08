// /api/hq/pc-access on the app's own port (never the toolbox listener): what both apps show and do about access to his PC.
//   GET     /pc-access                 the access, a bot's ask, the hands, whether a PIN is chosen, and the bots it can be opened for
//   POST    /pc-access                 { bot, level?, minutes: 15 | 60 | null, pin } from either app: the safety switch checks the
//                                      PIN. The apps open all of it (level 3, the default); 1 and 2 stay for code and tests
//   DELETE  /pc-access                 close it
//   POST    /pc-access/hand-back       give the mouse and keyboard back to the bot
//   POST    /pc-access/decline         No to a bot's ask
//   GET     /pc-access/record?access=  what it did (without access=: the last few times it was open)
// The PIN goes straight to the safety switch and is never kept or recorded here.
import type { Hq } from "../hq.js";
import { getBot } from "../bots.js";
import { isActive } from "../team/state.js";
import { pcSwitch } from "./access.js";
import { accessRecord, recentAccess, type AccessRecord } from "./record.js";
import { CLOSED_WORDS, hasPcGroup } from "./words.js";

/** Live on the team, with the PC tools. */
export const mayHaveAccess = (id: string) => { const bot = getBot(id); return !!bot && isActive(id) && hasPcGroup(bot); };

export type PcRoute = {
  route: string; method: string; url: URL; local: boolean; hq: Pick<Hq, "members" | "guard">;
  body(): Promise<Record<string, unknown>>;
  send(status: number, value: unknown): void;
  /** One request to the safety switch's /access, with the gateway's own key. */
  guard(body: Record<string, unknown>): Promise<Response>;
};

const named = (r: AccessRecord) => ({ ...r, botName: getBot(r.bot)?.name ?? "A bot no longer on the team", closedWords: r.closedWhy ? CLOSED_WORDS[r.closedWhy] : null });

export async function pcRoute(c: PcRoute): Promise<void> {
  const s = pcSwitch();
  if (!s) return c.send(503, { error: "Access to this PC is not ready. Restart Tavi, then try again." });
  const { route, method } = c;
  if (route === "/pc-access" && method === "GET") {
    // Whether a PIN is chosen, asked of the safety switch now: the sheet offers to choose one only when there is none.
    const pinSet = await c.hq.guard.state().then((state) => state.pinSet, () => undefined);
    return c.send(200, { ...s.view(), ...(pinSet === undefined ? {} : { pinSet }), bots: c.hq.members().filter((b) => hasPcGroup(b)).map((b) => ({ id: b.id, name: b.name })) });
  }
  if (route === "/pc-access" && method === "POST") {
    const data = await c.body();
    if (Object.keys(data).some((k) => !["bot", "level", "minutes", "pin"].includes(k))) return c.send(400, { error: "That cannot be set here." });
    const { bot, minutes, pin } = data, level = data.level ?? 3;
    if (typeof bot !== "string" || !mayHaveAccess(bot)) return c.send(400, { error: "Choose a bot with the PC tools." });
    if (level !== 1 && level !== 2 && level !== 3) return c.send(400, { error: "That cannot be opened. Open access from the shield." });
    if (minutes !== null && minutes !== 15 && minutes !== 60) return c.send(400, { error: "Choose 15 minutes, 1 hour, or until you close it." });
    if (typeof pin !== "string" || !/^\d{4,12}$/.test(pin)) return c.send(400, { error: "Enter your PIN: four to twelve digits." });
    if (c.hq.guard.level() !== "open") return c.send(409, { error: "The safety switch is on. Switch it back on before opening access to this PC." });
    let response: Response;
    try { response = await c.guard({ action: "open", bot, level, minutes, pin }); }
    catch { return c.send(503, { error: "The safety switch is not answering, so access stays closed. Try again." }); }
    const answer = await response.json().catch(() => ({})) as { error?: unknown };
    if (!response.ok) return c.send(response.status, { error: typeof answer.error === "string" ? answer.error : "The safety switch said no, so access stays closed." });
    try { s.open({ bot, level, minutes, from: c.local ? "pc" : "phone" }); }
    catch (error) { return c.send(409, { error: error instanceof Error ? error.message : "Access could not open." }); }
    return c.send(200, s.view());
  }
  if (route === "/pc-access" && method === "DELETE") { s.close("owner"); return c.send(200, s.view()); }
  if (route === "/pc-access/hand-back" && method === "POST") { s.handBack(); return c.send(200, s.view()); }
  if (route === "/pc-access/decline" && method === "POST") { s.decline(); return c.send(200, s.view()); }
  if (route === "/pc-access/record" && method === "GET") {
    const id = c.url.searchParams.get("access");
    if (id === null) return c.send(200, { accesses: recentAccess().map(named) });
    if (!/^acc_[a-f0-9]{16}$/.test(id)) return c.send(400, { error: "Choose a time access was open." });
    const found = accessRecord(id);
    return found ? c.send(200, { access: named(found) }) : c.send(404, { error: "There is no record of that." });
  }
  return c.send(404, { error: "That is not something access to this PC can do." });
}
