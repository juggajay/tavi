// The Watch's routes for his own apps, under /api/hq/body/watch, run by routes.ts like the gym's and the skin spot
// diary's (same checks: api.ts has already refused other websites and Tavi's own browser).
//   GET  /watch                       the Body part's Watch section (watch.ts watchScreen)
//   GET  /watch/setup                 the set-up steps and the packet's path (never a key)
//   GET  /watch/sessions/<id>         the Watch's figures for a logged gym session, when a Watch workout goes with it
//   POST /watch/apple-import[?since=] the history file, streamed from the Body part's file pick, on this PC only
import { readAppleExport, summaryWords } from "./apple-export.js";
import { keepHistory, packetWords } from "./packet.js";
import { watchForSession, watchScreen } from "./watch.js";
import { AUTO_EXPORT_STEPS, CONFIRM, FORM_FIELD, KEY_HEADER, PACKET_LINES, PACKET_PATH, ROUTES, SETUP, SHORTCUT_NAME } from "./watch-steps.js";
import { WORKOUTS_ROUTE } from "./watch-words.js";
import type { BodyRoutes } from "./routes.js";

let importing = false;
export const WATCH_ROUTES: BodyRoutes = [
  [/^\/watch$/, ["GET"], (_m, c) => c.send(200, watchScreen())],
  [/^\/watch\/setup$/, ["GET"], (_m, c) => c.send(200, { path: PACKET_PATH, header: KEY_HEADER, field: FORM_FIELD, name: SHORTCUT_NAME, routes: ROUTES, sections: SETUP, lines: PACKET_LINES, alternative: AUTO_EXPORT_STEPS, workouts: WORKOUTS_ROUTE, confirm: CONFIRM })],
  [/^\/watch\/sessions\/(trs_[a-f0-9]{16})$/, ["GET"], (m, c) => c.send(200, { watch: watchForSession(m[1]) })],
  [/^\/watch\/apple-import$/, ["POST"], async (_m, c) => {
    if (!c.onPc) throw new Error("Bring your history in on the PC, where the file is.");
    if (!c.stream) throw new Error("That file could not be read here.");
    const since = c.url.searchParams.get("since") ?? undefined;
    if (since !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error("Write the first day as 2024-01-01.");
    if (importing) throw new Error("A history file is already being brought in. Wait for it to finish.");
    importing = true;
    try {
      const { days, summary } = await readAppleExport(c.stream, { since });
      const kept = days.length ? keepHistory(days) : null;
      c.send(200, { summary: summaryWords(summary), kept: kept ? packetWords(kept).replace(/^Took/, "Kept") : null, days: kept?.days.length ?? 0 });
    } finally { importing = false; }
  }],
];
