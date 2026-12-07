// The Watch's daily packet comes in here: POST /api/shortcut/watch, beside the Shortcut door and kept exactly as it is
// (src/gateway/shortcut.ts admitShortcut: the same key in X-Tavi-Key or Authorization: Bearer, the same one plain
// refusal, the same rate limit). Nothing here goes to a bot; the figures go into the daily record (packet.ts) and the
// answer is one short line for the phone to show. JSON with ?format=json.
import type { IncomingMessage, ServerResponse } from "node:http";
import { audit } from "../store/log.js";
import { atLocal, localDay } from "../time.js";
import { admitShortcut, PACKET_LIMITS, parseMultipart, plain, readAll, wantsJson } from "../gateway/shortcut.js";
import { readPacket, type Clock } from "./packet-parse.js";
import { packetWords, takeDays } from "./packet.js";

/** A packet is small: a day or a few of figures. 20 MB leaves room for a month of Health Auto Export's raw figures. */
export const PACKET_MAX = 20 * 1024 * 1024;

export const clockNow = (now = new Date()): Clock => ({ today: localDay(now), at: (day, h, m) => atLocal(day, h, m).getTime() });

export async function handleWatchPacket(req: IncomingMessage, res: ServerResponse, url: URL) {
  const json = wantsJson(req, url);
  const device = admitShortcut(req, res, json, { name: "watch", limits: PACKET_LIMITS }); // its own allowance, apart from Siri's
  if (!device) return;
  try {
    const body = await readAll(req, PACKET_MAX);
    const contentType = String(req.headers["content-type"] ?? ""), type = contentType.split(";")[0].trim().toLowerCase();
    const clock = clockNow();
    const parsed = type === "multipart/form-data"
      ? readPacket("", type, clock, parseMultipart(body, contentType).fields)
      : type === "application/x-www-form-urlencoded"
        ? readPacket("", type, clock, Object.fromEntries(new URLSearchParams(body.toString("utf8"))))
        : readPacket(body.toString("utf8"), type, clock);
    const took = takeDays(parsed.days, { via: parsed.shape, unknown: parsed.unknown, notes: parsed.notes });
    // The day count and how many, never a figure.
    audit("user", "watch.packet", device, { shape: parsed.shape, days: took.days.length, figures: took.figures, workouts: took.workouts, dropped: took.dropped.length, unknown: took.unknown });
    return plain(res, 200, packetWords(took), json, { took: { shape: parsed.shape, days: took.days, figures: took.figures, workouts: took.workouts, dropped: took.dropped, empty: took.empty, kept_own_weight: took.kept_own_weight, kept_longer_night: took.kept_fuller_night, notes: took.notes, unknown: took.unknown } });
  } catch (e) {
    return plain(res, 400, e instanceof Error ? e.message : "I couldn't read that packet.", json);
  }
}
