import { z } from "zod";
import { getSettings } from "../store/settings.js";
import { getSecret } from "../store/secrets.js";
import { guardClient } from "../hq/guardClient.js";
import { ownerRequested } from "../hq/turns/requester.js";
import { noteOutsideRead, type TurnCtx } from "../brain/turn.js";
import { showAnswer } from "../brain/showTools.js";
import { routesProvider, trafficProvider, type RouteProvider } from "./providers.js";

const address = z.string().trim().min(1).max(300).regex(/^[^\r\n\x00-\x1f]+$/);
export const TRAVEL = z.object({ from: address, to: address, stops: z.array(address).max(8).default([]), best_order: z.boolean().optional(), leave_at: z.string().datetime({ offset: true }).optional(), arrive_at: z.string().datetime({ offset: true }).optional() }).strict().refine(r => !(r.leave_at && r.arrive_at), "Choose a time to leave or a time to arrive.");
export const NO_ROUTING = "Travel times need a routing service; the owner can add one in File and travel settings.";
export type TravelDeps = { provider?: RouteProvider; key?: () => string | undefined; selected?: () => string; open?: () => boolean; asked?: (ctx: TurnCtx) => boolean };
export async function travelTime(ctx: TurnCtx, input: unknown, deps: TravelDeps = {}) {
  const selected = deps.selected?.() ?? getSettings()["travel.provider"];
  if (selected === "none") return { message: NO_ROUTING };
  if (!(deps.asked?.(ctx) ?? (!ctx.background && !ctx.turn.background && ownerRequested(ctx.turn.job_id) === true))) throw new Error("Travel addresses may be sent only on a turn the owner asked for.");
  const r = TRAVEL.parse(input);
  let key: string | undefined;
  try { key = deps.key?.() ?? getSecret<string>(`travel.${selected}`); }
  catch { throw new Error("The routing key could not be opened in the protected secrets store. Check Windows account access."); }
  if (!key) return { message: NO_ROUTING };
  const open = deps.open ?? (() => guardClient().level() === "open");
  if (!open()) throw new Error("The safety switch has stopped travel look-ups.");
  const provider = deps.provider ?? (selected === "routes" ? routesProvider() : trafficProvider());
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 45000);
  const safety = setInterval(() => { if (!open()) controller.abort(); }, 50);
  try {
    const result = await provider.route(r, key, controller.signal);
    controller.signal.throwIfAborted();
    if (!open()) throw new Error();
    if (!Number.isFinite(result.seconds) || result.seconds < 0 || !Number.isFinite(result.metres) || result.metres < 0 || result.order.length !== r.stops.length || new Set(result.order).size !== r.stops.length || result.order.some(i => !Number.isInteger(i) || i < 0 || i >= r.stops.length)) throw new Error();
    const label = result.traffic ? "Driving time with traffic predictions" : "typical driving time, no live traffic";
    noteOutsideRead(ctx, "WebFetch");
    showAnswer(ctx.turn, { title: "Travel time", value: String(Math.ceil(result.seconds / 60)), units: "minutes", why: label, working: [`Service driving time: ${result.seconds} seconds; shown rounded up to whole minutes.`, `Distance: ${(result.metres / 1000).toFixed(1)} km`, ...result.order.map((i, n) => `Stop ${n + 1}: ${r.stops[i]}`)], warnings: result.note ? [result.note] : [], sources: ["The routing service chosen in settings"] });
    return { ...result, stops: result.order.map(i => r.stops[i]), label, quoted_information: true };
  } catch { throw new Error("The travel look-up stopped or could not return a checked route. Check the chosen service and key."); }
  finally { clearTimeout(timer); clearInterval(safety); controller.abort(); }
}
