// The gym's routes for the owner's apps, under /api/hq/body/training/... (body/routes.ts runs them, with the same checks).
import type { BodyRoutes } from "../body/routes.js";
import { only } from "../body/routes.js";
import { localDay } from "../time.js";
import { addOwnExercise, editExercise, ensureLibrary, libraryFile, listExercises } from "./library.js";
import {
  addSet, deleteSession, editSet, exerciseHistory, listSessions, openSession, patchSession, removeExercise, removeSet, replanAfterEdit, sameAsLast, saveSettings,
  sessionView, startSession, trainingSettings,
} from "./service.js";
import { MUSCLES } from "./shape.js";
import { daySummary } from "../body/day.js";
import { ROUTINE_ROUTES } from "./routine-routes.js";
import { STATS_ROUTES } from "./stats-routes.js";
import { todayPlan } from "./routines.js";

const S = "(trs_[a-f0-9]{16})", T = "(tset_[a-f0-9]{16})", E = "([a-z0-9][a-z0-9-]{0,79})";
const day = (raw: string | null) => { if (raw !== null && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Error("Write the day as 2026-12-07."); return raw ?? undefined; };
/** What the phone's workout page and the desktop's Training part open with: the open workout, settings, recent ones. */
const overview = () => {
  ensureLibrary();
  const open = openSession(), today = daySummary(localDay());
  return { open: open ? sessionView(open.id) : null, settings: trainingSettings(), recent: listSessions({ limit: 8 }), today: today.parts.training?.words ?? null,
    muscles: MUSCLES, credit: libraryFile().credit, plan: todayPlan() };
};
export const TRAINING_ROUTES: BodyRoutes = [
  [/^\/training$/, ["GET"], (_m, c) => c.send(200, overview())],
  [/^\/training\/settings$/, ["GET", "PUT"], async (_m, c) => c.send(200, c.method === "GET" ? trainingSettings() : saveSettings(await c.read()))],
  [/^\/training\/sessions$/, ["GET", "POST"], async (_m, c) => {
    if (c.method === "GET") {
      const limit = c.url.searchParams.get("limit");
      if (limit !== null && !/^\d{1,3}$/.test(limit)) throw new Error("Choose how many workouts to list, up to 500.");
      c.send(200, { sessions: listSessions({ from: day(c.url.searchParams.get("from")), to: day(c.url.searchParams.get("to")), limit: limit === null ? undefined : Number(limit) }) });
      return;
    }
    const { view, started } = startSession(await c.read());
    c.send(200, { ...view, started });
  }],
  [new RegExp(`^/training/sessions/${S}$`), ["GET", "PATCH", "DELETE"], async (m, c) => {
    if (c.method === "GET") c.send(200, sessionView(m[1]));
    else if (c.method === "DELETE") c.send(200, deleteSession(m[1]));
    else c.send(200, patchSession(m[1], await c.read()));
  }],
  // A finished workout's sets changed by hand: its routine slot's rule runs again when this workout is still the
  // slot's latest decision; replanned says what was worked out again (none for an open workout or a free one).
  [new RegExp(`^/training/sessions/${S}/sets$`), ["POST"], async (m, c) => { const r = addSet(m[1], await c.read()); const replanned = replanAfterEdit(m[1], r.set.exercise); c.send(200, { ...r, replanned, view: sessionView(m[1]) }); }],
  [new RegExp(`^/training/sessions/${S}/same$`), ["POST"], async (m, c) => { const data = only(await c.read(), ["exercise"]); c.send(200, sameAsLast(m[1], String(data.exercise ?? ""))); }],
  [new RegExp(`^/training/sessions/${S}/exercises/${E}$`), ["DELETE"], (m, c) => { const view = removeExercise(m[1], m[2]); c.send(200, { ...view, replanned: replanAfterEdit(m[1], m[2]) }); }],
  [new RegExp(`^/training/sets/${T}$`), ["PATCH", "DELETE"], async (m, c) => {
    if (c.method === "DELETE") { const r = removeSet(m[1]); c.send(200, { deleted: r.deleted, view: r.view, replanned: replanAfterEdit(r.view.session.id, r.exercise) }); return; }
    const r = editSet(m[1], await c.read()); const replanned = replanAfterEdit(r.set.session, r.set.exercise); c.send(200, { ...r, replanned, view: sessionView(r.set.session) });
  }],
  [/^\/training\/exercises$/, ["GET", "POST"], async (_m, c) => {
    if (c.method === "POST") { c.send(200, addOwnExercise(await c.read())); return; }
    const p = c.url.searchParams, limit = p.get("limit");
    if (limit !== null && !/^\d{1,4}$/.test(limit)) throw new Error("Choose how many exercises to list.");
    c.send(200, { exercises: listExercises({ q: p.get("q") ?? undefined, muscle: p.get("muscle") ?? undefined, equipment: p.get("equipment") ?? undefined, kind: p.get("kind") ?? undefined,
      hidden: p.get("hidden") === "1", limit: limit === null ? undefined : Number(limit) }) });
  }],
  [new RegExp(`^/training/exercises/${E}$`), ["GET", "PATCH"], async (m, c) => c.send(200, c.method === "GET" ? exerciseHistory(m[1]) : { exercise: editExercise(m[1], await c.read()) })],
  // Routines, today's plan, swapping and the Programmes page (track E).
  ...ROUTINE_ROUTES,
  // Progress, import and export (track H).
  ...STATS_ROUTES,
];
