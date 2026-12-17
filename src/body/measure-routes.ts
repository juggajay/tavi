// The Measurements routes for the owner's apps, under /api/hq/body/measurements (body/routes.ts runs them with the same
// checks as the rest of Health: his own apps, never another website or Tavi's own browser).
import type { BodyRoutes } from "./routes.js";
import { logMeasurements, measureScreen, removeMeasurementsFor } from "./measure.js";
import { scanHeight, scanNoise } from "./scan/noise.js";

const only = (data: Record<string, unknown>, keys: string[]) => {
  if (Object.keys(data).some(k => !keys.includes(k))) throw new Error("That can't be changed here.");
  return data;
};
export const MEASURE_ROUTES: BodyRoutes = [
  [/^\/measurements$/, ["GET", "POST"], async (_m, c) => {
    if (c.method === "GET") { c.send(200, measureScreen(new Date(), scanNoise(), scanHeight())); return; }
    const data = only(await c.read(), ["items", "day", "from"]);
    c.send(200, { ...logMeasurements(data), screen: measureScreen(new Date(), scanNoise(), scanHeight()) });
  }],
  [/^\/measurements\/day\/(\d{4}-\d{2}-\d{2})$/, ["DELETE"], (m, c) => c.send(200, { ...removeMeasurementsFor(m[1]), screen: measureScreen(new Date(), scanNoise(), scanHeight()) })],
];
