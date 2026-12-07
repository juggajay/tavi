// Gym progress, import and export routes for his apps, under /api/hq/body/training/... (spread into the gym's table in
// routes.ts; body/routes.ts runs them with the same checks as the rest of Health).
import type { BodyRoutes } from "../body/routes.js";
import { only } from "../body/routes.js";
import { isRange, liftScreen, pinLifts, progressScreen } from "./stats-data.js";
import { exportFile, FORMATS, importFile, listImports, previewImport, undoImport, type Format } from "./transfer.js";

const E = "([a-z0-9][a-z0-9-]{0,79})";
/** A history file can be large (a few years of Strong is a few MB): up to 30 MB of JSON carrying its text. */
const FILE_LIMIT = 30 * 1024 * 1024;
const rangeOf = (raw: string | null) => {
  if (raw === null) return undefined;
  if (!isRange(raw)) throw new Error("Choose 4 weeks, 12 weeks, a year or all.");
  return raw;
};
const dayOf = (raw: string | null) => {
  if (raw === null || raw === "") return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Error("Write the days as 2026-12-07.");
  return raw;
};
export const STATS_ROUTES: BodyRoutes = [
  [/^\/training\/progress$/, ["GET"], (_m, c) => c.send(200, progressScreen({ range: rangeOf(c.url.searchParams.get("range")) }))],
  [new RegExp(`^/training/progress/lifts/${E}$`), ["GET"], (m, c) => c.send(200, liftScreen(m[1], { range: rangeOf(c.url.searchParams.get("range")) }))],
  [/^\/training\/progress\/pins$/, ["PUT"], async (_m, c) => c.send(200, { pins: pinLifts(only(await c.read(), ["pins"]).pins) })],
  // Import: the page sends the file's text to be read (nothing saved), then again with his choices to bring it in.
  [/^\/training\/import\/preview$/, ["POST"], async (_m, c) => c.send(200, previewImport(await c.read(FILE_LIMIT)))],
  [/^\/training\/import$/, ["POST"], async (_m, c) => c.send(200, importFile(await c.read(FILE_LIMIT)))],
  [/^\/training\/imports$/, ["GET"], (_m, c) => c.send(200, { imports: listImports() })],
  [/^\/training\/imports\/(trimp_[a-f0-9]{16})$/, ["DELETE"], (m, c) => c.send(200, undoImport(m[1]))],
  // Export: the file's name, type and text, for the page to save.
  [/^\/training\/export$/, ["GET"], (_m, c) => {
    const p = c.url.searchParams, format = p.get("format") ?? "";
    if (!(FORMATS as readonly string[]).includes(format)) throw new Error("Choose what to export.");
    c.send(200, exportFile(format as Format, { from: dayOf(p.get("from")), to: dayOf(p.get("to")) }));
  }],
];
