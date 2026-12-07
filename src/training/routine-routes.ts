// Routines' routes for the owner's apps, under /api/hq/body/training/... (spread into the gym's own table in routes.ts,
// so body/routes.ts runs them with the same checks). Everything is worked out in routines.ts.
import type { BodyRoutes } from "../body/routes.js";
import { only } from "../body/routes.js";
import {
  addDay, addSlot, alternatives, deleteDay, deleteSlot, duplicateRoutine, listRoutines, makeRoutine, patchDay, patchRoutine, patchSlot, pickDay, programmes,
  routineView, setSlotState, skipToday, startDay, swapToday, todayPlan,
} from "./routines.js";
import { slotLog } from "./plan.js";

const R = "(trr_[a-f0-9]{16})", D = "(trd_[a-f0-9]{16})", L = "(trsl_[a-f0-9]{16})", S = "(trs_[a-f0-9]{16})", E = "([a-z0-9][a-z0-9-]{0,79})";
export const ROUTINE_ROUTES: BodyRoutes = [
  [/^\/training\/routines$/, ["GET", "POST"], async (_m, c) => c.send(200, c.method === "GET" ? listRoutines() : makeRoutine(await c.read()))],
  [new RegExp(`^/training/routines/${R}$`), ["GET", "PATCH"], async (m, c) => c.send(200, c.method === "GET" ? routineView(m[1]) : patchRoutine(m[1], await c.read()))],
  [new RegExp(`^/training/routines/${R}/copy$`), ["POST"], (m, c) => c.send(200, duplicateRoutine(m[1]))],
  [new RegExp(`^/training/routines/${R}/days$`), ["POST"], async (m, c) => c.send(200, addDay(m[1], await c.read()))],
  [new RegExp(`^/training/days/${D}$`), ["PATCH", "DELETE"], async (m, c) => c.send(200, c.method === "DELETE" ? deleteDay(m[1]) : patchDay(m[1], await c.read()))],
  [new RegExp(`^/training/days/${D}/slots$`), ["POST"], async (m, c) => c.send(200, addSlot(m[1], await c.read()))],
  [new RegExp(`^/training/slots/${L}$`), ["PATCH", "DELETE"], async (m, c) => c.send(200, c.method === "DELETE" ? deleteSlot(m[1]) : patchSlot(m[1], await c.read()))],
  [new RegExp(`^/training/slots/${L}/state$`), ["GET", "PUT"], async (m, c) => c.send(200, c.method === "GET" ? { log: slotLog(m[1]) } : setSlotState(m[1], await c.read()))],
  [/^\/training\/today$/, ["GET", "POST"], async (_m, c) => {
    if (c.method === "GET") { c.send(200, todayPlan()); return; }
    const data = only(await c.read(), ["skip", "day"]);
    if (data.skip === true) c.send(200, skipToday());
    else if (typeof data.day === "string") c.send(200, pickDay(data.day));
    else throw new Error("Skip today, or pick a day.");
  }],
  [/^\/training\/today\/start$/, ["POST"], async (_m, c) => { const { view, started } = startDay(await c.read()); c.send(200, { ...view, started }); }],
  [new RegExp(`^/training/sessions/${S}/swap$`), ["POST"], async (m, c) => c.send(200, swapToday(m[1], await c.read()))],
  [new RegExp(`^/training/exercises/${E}/alternatives$`), ["GET"], (m, c) => c.send(200, { exercises: alternatives(m[1]) })],
  [/^\/training\/programmes$/, ["GET"], (_m, c) => c.send(200, programmes())],
];
